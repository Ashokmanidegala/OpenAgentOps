import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { appendAudit } from '../audit.ts'
import { checkPolicy } from '../policies/opa.ts'
import {
  createBundle,
  detectStack,
  dockerBuild,
  generateProductionFiles,
  intakeRepo,
  smokeTest,
  type StackAnalysis,
} from '../tools/production-tools.ts'
import {
  generateHardeningFiles,
  secretScan,
  trivyScanImage,
  writeReadinessReport,
  writeSecurityFixes,
  type ImageScan,
  type SecretFinding,
} from '../tools/hardening-tools.ts'
import { generateCi, pushPr } from '../tools/delivery-tools.ts'
import { deployBundleAws } from '../tools/aws-tools.ts'

/** Bound LLM calls so a hung provider falls back instead of stalling the run. */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`LLM call timed out after ${ms}ms`)), ms)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

const planSchema = z.object({
  summary: z.string(),
  steps: z.array(z.string()).max(5),
  risk: z.enum(['low', 'medium', 'high']),
})
type Plan = z.infer<typeof planSchema>

const analysisSchema = z.object({
  runtime: z.string(),
  framework: z.string(),
  entry: z.string(),
  port: z.number(),
  serviceName: z.string(),
  envVars: z.array(z.string()),
  signals: z.array(z.string()),
  hasDockerfile: z.boolean(),
  startCommand: z.string(),
})

const intakeOut = z.object({
  source: z.string(),
  sessionId: z.string(),
  workspace: z.string(),
  repoName: z.string(),
  origin: z.string(),
  openPr: z.boolean(),
  deployAws: z.boolean(),
})
const analyzeOut = intakeOut.extend({ analysis: analysisSchema })
const planOut = analyzeOut.extend({ plan: planSchema })
const guardOut = planOut.extend({ allowed: z.boolean(), reasons: z.array(z.string()) })
const approveOut = guardOut.extend({ approved: z.boolean(), approvalNote: z.string() })
const transformOut = approveOut.extend({
  files: z.array(z.object({ path: z.string(), description: z.string() })),
  dockerfileName: z.string(),
})
const buildOut = transformOut.extend({
  image: z.string(),
  built: z.boolean(),
  buildSkipped: z.boolean(),
})
const verifyOut = buildOut.extend({
  smokePassed: z.boolean(),
  smokeRan: z.boolean(),
  httpStatus: z.number(),
})

const scanSchema = z.object({
  available: z.boolean(),
  source: z.string(),
  image: z.string(),
  total: z.number(),
  critical: z.number(),
  high: z.number(),
  findings: z.array(
    z.object({
      pkg: z.string(), id: z.string(), severity: z.string(), fixedVersion: z.string(), title: z.string(),
    }),
  ),
})
const secretFindingSchema = z.object({
  file: z.string(), line: z.number(), kind: z.string(), preview: z.string(),
})
const hardenOut = verifyOut.extend({
  scan: scanSchema,
  secrets: z.array(secretFindingSchema),
  hardeningFiles: z.array(z.string()),
})
const deliverOut = transformOut.extend({
  image: z.string(),
  built: z.boolean(),
  buildSkipped: z.boolean(),
  smokePassed: z.boolean(),
  smokeRan: z.boolean(),
  bundle: z.string(),
  bundleBytes: z.number(),
})

const intake = createStep({
  id: 'intake',
  description: 'Clone a GitHub repo or copy a local folder into an isolated workspace.',
  inputSchema: z.object({ source: z.string().min(1), openPr: z.boolean().optional(), deployAws: z.boolean().optional() }),
  outputSchema: intakeOut,
  execute: async ({ inputData }) => {
    const sessionId = `rpo-${Date.now().toString(36)}`
    const { workspace, repoName, origin } = await intakeRepo(inputData.source, sessionId)
    await appendAudit({
      sessionId,
      stage: 'intake',
      status: origin,
      detail: `${inputData.source} -> ${repoName}`,
    })
    return {
      source: inputData.source,
      sessionId,
      workspace,
      repoName,
      origin,
      openPr: inputData.openPr ?? false,
      deployAws: inputData.deployAws ?? false,
    }
  },
})

const analyze = createStep({
  id: 'analyze',
  description: 'Detect runtime, framework, entrypoint, port and env vars.',
  inputSchema: intakeOut,
  outputSchema: analyzeOut,
  execute: async ({ inputData }) => {
    const analysis: StackAnalysis = await detectStack(inputData.workspace)
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'analyze',
      status: analysis.runtime,
      detail: `${analysis.framework} entry=${analysis.entry} port=${analysis.port} env=${analysis.envVars.length}`,
    })
    return { ...inputData, analysis }
  },
})

const plan = createStep({
  id: 'plan',
  description: 'Supervisor produces a bounded productionization plan.',
  inputSchema: analyzeOut,
  outputSchema: planOut,
  execute: async ({ inputData, mastra }) => {
    const a = inputData.analysis
    const fallback: Plan = {
      summary: `Productionize ${inputData.repoName} (${a.runtime}/${a.framework}) on port ${a.port}`,
      steps: [
        'generate Dockerfile and production compose',
        'build the image',
        'smoke-test the running container',
        'bundle the production-ready project',
      ],
      risk: a.runtime === 'unknown' ? 'high' : 'low',
    }
    let proposed: Plan = fallback

    const agent = mastra?.getAgentById('supervisor')
    if (agent) {
      try {
        const response = await withTimeout(
          agent.generate(
            `Productionize this project. Runtime: ${a.runtime}, framework: ${a.framework}, entry: ${a.entry}, port: ${a.port}, env vars: ${a.envVars.join(', ') || 'none'}. Return a short plan.`,
            { structuredOutput: { schema: planSchema } },
          ),
          45_000,
        )
        if (response.object) proposed = response.object
      } catch {
        // Model unreachable — deterministic fallback already set.
      }
    }

    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'plan',
      status: proposed === fallback ? 'fallback' : 'planned',
      detail: proposed.summary,
    })
    return { ...inputData, plan: proposed }
  },
})

const guard = createStep({
  id: 'guard',
  description:
    'OPA policy gate before any files are generated. Authoritative and fail-closed when OPA_REQUIRED=true; labelled TypeScript fallback otherwise.',
  inputSchema: planOut,
  outputSchema: guardOut,
  execute: async ({ inputData }) => {
    const decision = await checkPolicy({
      request: `productionize ${inputData.source}`,
      agent: 'code-iac',
      action: 'write',
      risk: inputData.plan.risk,
    })
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'guard',
      status: decision.allowed ? 'allowed' : 'blocked',
      detail: `[${decision.source ?? 'typescript-fallback'}] ${decision.reasons.join(' ')}`,
    })
    return { ...inputData, allowed: decision.allowed, reasons: decision.reasons }
  },
})

const approve = createStep({
  id: 'approve',
  description: 'Suspend for human approval of the productionization plan.',
  inputSchema: guardOut,
  resumeSchema: z.object({ approved: z.boolean(), note: z.string().optional() }),
  suspendSchema: z.object({ reason: z.string(), summary: z.string(), runtime: z.string() }),
  outputSchema: approveOut,
  execute: async ({ inputData, resumeData, suspend }) => {
    if (!inputData.allowed) {
      return { ...inputData, approved: false, approvalNote: 'blocked by policy' }
    }
    if (resumeData?.approved === undefined) {
      return await suspend({
        reason: 'Approve generating production files and building an image',
        summary: inputData.plan.summary,
        runtime: `${inputData.analysis.runtime}/${inputData.analysis.framework}`,
      })
    }
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'approve',
      status: resumeData.approved ? 'approved' : 'rejected',
      detail: resumeData.note,
    })
    return { ...inputData, approved: resumeData.approved, approvalNote: resumeData.note ?? '' }
  },
})

const emptyTransform = { files: [], dockerfileName: '' }

const transform = createStep({
  id: 'transform',
  description: 'Generate Dockerfile, compose, .dockerignore and env example into the workspace.',
  inputSchema: approveOut,
  outputSchema: transformOut,
  execute: async ({ inputData }) => {
    if (!inputData.approved) return { ...inputData, ...emptyTransform }
    const result = await generateProductionFiles(inputData.workspace, inputData.analysis)
    const ci = await generateCi(inputData.workspace, inputData.analysis, inputData.source)
    const files = [...result.files, ...ci.files]
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'transform',
      status: 'generated',
      detail: files.map((f) => f.path).join(', '),
    })
    return { ...inputData, files, dockerfileName: result.dockerfileName }
  },
})

const build = createStep({
  id: 'build',
  description: 'Build the production image with Docker (skipped when daemon is down).',
  inputSchema: transformOut,
  outputSchema: buildOut,
  execute: async ({ inputData }) => {
    const image = `openagentops/${inputData.analysis.serviceName}:${inputData.sessionId.slice(4)}`
    if (!inputData.approved || !inputData.dockerfileName) {
      return { ...inputData, image, built: false, buildSkipped: true }
    }
    const result = await dockerBuild(inputData.workspace, inputData.dockerfileName, image)
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'build',
      status: result.skipped ? 'skipped-no-daemon' : result.built ? 'success' : 'failed',
      detail: image,
    })
    return { ...inputData, image, built: result.built, buildSkipped: result.skipped }
  },
})

const verify = createStep({
  id: 'verify',
  description: 'Smoke-test the built image over HTTP.',
  inputSchema: buildOut,
  outputSchema: verifyOut,
  execute: async ({ inputData }) => {
    if (!inputData.approved || !inputData.built) {
      return { ...inputData, smokePassed: false, smokeRan: false, httpStatus: 0 }
    }
    const result = await smokeTest(inputData.image, inputData.analysis.port, inputData.sessionId)
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'verify',
      status: result.passed ? 'success' : 'failed',
      detail: `http=${result.httpStatus}`,
    })
    return { ...inputData, smokePassed: result.passed, smokeRan: result.ran, httpStatus: result.httpStatus }
  },
})

const emptyScan: ImageScan = {
  available: false, source: 'not-run', image: '', total: 0, critical: 0, high: 0, findings: [],
}

const harden = createStep({
  id: 'harden',
  description: 'CVE scan (Trivy), secrets scan, hardening override + observability guidance, security fix proposals.',
  inputSchema: verifyOut,
  outputSchema: hardenOut,
  execute: async ({ inputData }) => {
    if (!inputData.approved) {
      return { ...inputData, scan: { ...emptyScan, image: inputData.image }, secrets: [] as SecretFinding[], hardeningFiles: [] }
    }

    const scan: ImageScan = inputData.built
      ? await trivyScanImage(inputData.image, inputData.sessionId)
      : { ...emptyScan, source: 'no-image-built', image: inputData.image }
    const secrets: SecretFinding[] = await secretScan(inputData.workspace)
    const generated = await generateHardeningFiles(inputData.workspace, inputData.analysis)
    await writeSecurityFixes(inputData.workspace, scan, secrets)

    const findings = scan.critical > 0 || secrets.length > 0
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'harden',
      status: findings ? 'findings' : 'clean',
      detail: `cve=${scan.total} (crit=${scan.critical}) secrets=${secrets.length} scan=${scan.source}`,
    })

    return {
      ...inputData,
      scan,
      secrets,
      hardeningFiles: [...generated.map((f) => f.path), 'SECURITY-FIXES.md'],
    }
  },
})

const deliver = createStep({
  id: 'deliver',
  description: 'Write the readiness report and package the production-ready workspace as a tar.gz bundle.',
  inputSchema: hardenOut,
  outputSchema: z.object({
    source: z.string(),
    openPr: z.boolean(),
    deployAws: z.boolean(),
    serviceName: z.string(),
    port: z.number(),
    sessionId: z.string(),
    status: z.string(),
    summary: z.string(),
    runtime: z.string(),
    bundle: z.string(),
    bundleBytes: z.number(),
    workspace: z.string(),
    image: z.string(),
    built: z.boolean(),
    buildSkipped: z.boolean(),
    smokePassed: z.boolean(),
    files: z.array(z.string()),
    cveTotal: z.number(),
    cveCritical: z.number(),
    cveHigh: z.number(),
    secretsFound: z.number(),
    readinessReport: z.string(),
    result: z.string(),
  }),
  execute: async ({ inputData }) => {
    if (!inputData.approved) {
      return {
        source: inputData.source,
        openPr: inputData.openPr,
        deployAws: inputData.deployAws,
        serviceName: inputData.analysis.serviceName,
        port: inputData.analysis.port,
        sessionId: inputData.sessionId,
        status: !inputData.allowed ? 'blocked' : 'rejected',
        summary: inputData.plan.summary,
        runtime: `${inputData.analysis.runtime}/${inputData.analysis.framework}`,
        bundle: '',
        bundleBytes: 0,
        workspace: inputData.workspace,
        image: inputData.image,
        built: false,
        buildSkipped: true,
        smokePassed: false,
        files: [],
        cveTotal: 0,
        cveCritical: 0,
        cveHigh: 0,
        secretsFound: 0,
        readinessReport: '',
        result: 'No actions executed.',
      }
    }

    const readinessReport = await writeReadinessReport({
      workspace: inputData.workspace,
      source: inputData.source,
      origin: inputData.origin,
      analysis: inputData.analysis,
      image: inputData.image,
      built: inputData.built,
      buildSkipped: inputData.buildSkipped,
      smokePassed: inputData.smokePassed,
      smokeRan: inputData.smokeRan,
      httpStatus: inputData.httpStatus,
      scan: inputData.scan,
      secrets: inputData.secrets,
      files: [
        ...inputData.files.map((f) => f.path),
        ...inputData.hardeningFiles,
        'PRODUCTION-READINESS.md',
      ],
    })

    const { bundle, sizeBytes } = await createBundle(inputData.workspace, inputData.sessionId)
    const status = inputData.smokePassed
      ? inputData.scan.critical > 0
        ? 'completed-with-critical-findings'
        : 'completed'
      : inputData.built
        ? 'degraded-build-not-verified'
        : inputData.buildSkipped
          ? 'completed-build-skipped'
          : 'degraded-build-failed'

    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'deliver',
      status,
      detail: bundle,
    })

    return {
      source: inputData.source,
      openPr: inputData.openPr,
      deployAws: inputData.deployAws,
      serviceName: inputData.analysis.serviceName,
      port: inputData.analysis.port,
      sessionId: inputData.sessionId,
      status,
      summary: inputData.plan.summary,
      runtime: `${inputData.analysis.runtime}/${inputData.analysis.framework}`,
      bundle,
      bundleBytes: sizeBytes,
      workspace: inputData.workspace,
      image: inputData.image,
      built: inputData.built,
      buildSkipped: inputData.buildSkipped,
      smokePassed: inputData.smokePassed,
      files: [
        ...inputData.files.map((f) => f.path),
        ...inputData.hardeningFiles,
        'PRODUCTION-READINESS.md',
      ],
      cveTotal: inputData.scan.total,
      cveCritical: inputData.scan.critical,
      cveHigh: inputData.scan.high,
      secretsFound: inputData.secrets.length,
      readinessReport,
      result: inputData.buildSkipped
        ? `Bundle ready at ${bundle} (build + CVE scan skipped — Docker daemon unavailable). Secrets scan found ${inputData.secrets.length} potential secret(s) — see SECURITY-FIXES.md. Start Docker Desktop, then: docker compose -f docker-compose.prod.yml up --build`
        : `Bundle ready at ${bundle}. Image: ${inputData.image}. Smoke test: ${inputData.smokePassed ? 'passed' : 'failed — check workspace logs'}. CVEs: ${inputData.scan.critical} critical / ${inputData.scan.high} high. Secrets: ${inputData.secrets.length}. See PRODUCTION-READINESS.md.`,
    }
  },
})

const deliverOutSchema = z.object({
  source: z.string(),
  openPr: z.boolean(),
  deployAws: z.boolean(),
  serviceName: z.string(),
  port: z.number(),
  sessionId: z.string(),
  status: z.string(),
  summary: z.string(),
  runtime: z.string(),
  bundle: z.string(),
  bundleBytes: z.number(),
  workspace: z.string(),
  image: z.string(),
  built: z.boolean(),
  buildSkipped: z.boolean(),
  smokePassed: z.boolean(),
  files: z.array(z.string()),
  cveTotal: z.number(),
  cveCritical: z.number(),
  cveHigh: z.number(),
  secretsFound: z.number(),
  readinessReport: z.string(),
  result: z.string(),
})

const finalOutSchema = deliverOutSchema.extend({
  prUrl: z.string(),
  prReason: z.string(),
})

const deliverPr = createStep({
  id: 'deliver-pr',
  description: 'Optionally commit generated files to a feature branch and open a GitHub PR. Bundle delivery remains the fallback.',
  inputSchema: deliverOutSchema,
  outputSchema: finalOutSchema,
  execute: async ({ inputData }) => {
    const skip = (prReason: string) => ({ ...inputData, prUrl: '', prReason })
    if (inputData.status === 'blocked' || inputData.status === 'rejected') return skip('not-approved')
    if (!inputData.openPr) return skip('not-requested')

    const title = `OpenAgentOps: productionize (${inputData.runtime})`
    const body = [
      'Generated by OpenAgentOps repo → production pipeline.',
      '',
      `**Summary:** ${inputData.summary}`,
      `**Status:** ${inputData.status} (image \`${inputData.image}\`, smoke: ${inputData.smokePassed ? 'passed' : 'not passed'})`,
      `**Security:** ${inputData.cveCritical} critical / ${inputData.cveHigh} high CVEs, ${inputData.secretsFound} secret(s) — see SECURITY-FIXES.md`,
      '',
      'Generated files:',
      ...inputData.files.map((f) => `- \`${f}\``),
      '',
      'Full details in PRODUCTION-READINESS.md (included in this PR). The tar.gz bundle remains available from the OpenAgentOps run.',
    ].join('\n')

    const result = await pushPr(inputData.workspace, {
      source: inputData.source,
      sessionId: inputData.sessionId,
      title,
      body,
    })

    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'deliver-pr',
      status: result.prUrl ? 'pr-opened' : 'skipped',
      detail: result.reason,
    })

    return { ...inputData, prUrl: result.prUrl, prReason: result.reason }
  },
})

const deployAwsStep = createStep({
  id: 'deploy-aws',
  description: 'Optionally deploy the bundle to EC2 over SSH and start it with Docker Compose. Requires AWS_DEPLOY_HOST + AWS_SSH_KEY.',
  inputSchema: finalOutSchema,
  outputSchema: finalOutSchema.extend({
    deployed: z.boolean(),
    deployHost: z.string(),
    deployReason: z.string(),
  }),
  execute: async ({ inputData }) => {
    const skip = (deployReason: string, deployHost = '') => ({
      ...inputData,
      deployed: false,
      deployHost,
      deployReason,
    })
    if (inputData.status === 'blocked' || inputData.status === 'rejected') return skip('not-approved')
    if (!inputData.deployAws) return skip('not-requested')
    if (!inputData.bundle) return skip('no-bundle')

    const result = await deployBundleAws(
      inputData.bundle,
      inputData.serviceName,
      inputData.port,
      inputData.sessionId,
    )

    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'deploy-aws',
      status: result.deployed ? 'deployed' : 'skipped-or-failed',
      detail: result.reason,
    })

    return { ...inputData, deployed: result.deployed, deployHost: result.host, deployReason: result.reason }
  },
})

export const repoToProductionWorkflow = createWorkflow({
  id: 'repo-to-production-workflow',
  description: 'Intake a GitHub repo or local folder, detect its stack, generate production files + CI, build + smoke-test, harden (CVE/secrets scan, healthcheck, fix proposals), deliver a bundle with a readiness report, and optionally open a GitHub PR (openPr).',
  inputSchema: z.object({ source: z.string().min(1), openPr: z.boolean().optional(), deployAws: z.boolean().optional() }),
  outputSchema: z.object({
    source: z.string(),
    openPr: z.boolean(),
    deployAws: z.boolean(),
    serviceName: z.string(),
    port: z.number(),
    prUrl: z.string(),
    prReason: z.string(),
    deployed: z.boolean(),
    deployHost: z.string(),
    deployReason: z.string(),
    sessionId: z.string(),
    status: z.string(),
    summary: z.string(),
    runtime: z.string(),
    bundle: z.string(),
    bundleBytes: z.number(),
    workspace: z.string(),
    image: z.string(),
    built: z.boolean(),
    buildSkipped: z.boolean(),
    smokePassed: z.boolean(),
    files: z.array(z.string()),
    cveTotal: z.number(),
    cveCritical: z.number(),
    cveHigh: z.number(),
    secretsFound: z.number(),
    readinessReport: z.string(),
    result: z.string(),
  }),
})
  .then(intake)
  .then(analyze)
  .then(plan)
  .then(guard)
  .then(approve)
  .then(transform)
  .then(build)
  .then(verify)
  .then(harden)
  .then(deliver)
  .then(deliverPr)
  .then(deployAwsStep)
  .commit()
