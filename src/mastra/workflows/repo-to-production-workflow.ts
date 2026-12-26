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
import { reviewDiff } from '../tools/code-review.ts'
import { runQualityChecks } from '../tools/quality-tools.ts'
import { agentSummary, truncate, withTimeout } from './agent-runner.ts'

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
  execute: async ({ inputData, mastra }) => {
    // detectStack stays authoritative for the structured analysis; the
    // repository-analysis agent only adds an advisory stack summary.
    const analysis: StackAnalysis = await detectStack(inputData.workspace)
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'analyze',
      status: analysis.runtime,
      detail: `${analysis.framework} entry=${analysis.entry} port=${analysis.port} env=${analysis.envVars.length}`,
    })
    const repoSummary = await agentSummary(
      mastra?.getAgentById('repository-analysis'),
      `Analyse the repository at workspace "${inputData.workspace}" for ${inputData.repoName}. Workflow stack detection already found: runtime=${analysis.runtime}, framework=${analysis.framework}, entry=${analysis.entry}, port=${analysis.port}, env vars=${analysis.envVars.join(', ') || 'none'}, signals=${analysis.signals.join(', ') || 'none'}, start command=${analysis.startCommand}. You may call your detect-stack tool once with this workspace and your repository inspection tool at most once. Reply with a concise 2-3 sentence stack summary (runtime/framework, entry point, port, env vars, start command). Read-only: do not modify files, install dependencies, or build.`,
      `Repository Analysis: ${analysis.runtime}/${analysis.framework} entry=${analysis.entry} port=${analysis.port} env=${analysis.envVars.join(', ') || 'none'} start=${analysis.startCommand}`,
    )
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'repository-analysis',
      status: repoSummary.source === 'agent' ? 'summarised' : 'fallback',
      detail: truncate(repoSummary.summary),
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
  execute: async ({ inputData, mastra }) => {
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

    // Code review (advisory, non-blocking): the code-review agent reviews the
    // working-tree diff via its review-diff tool. The deterministic fallback
    // calls that same tool directly; an empty diff is reported, never fatal.
    const diff = await reviewDiff('working-tree')
    const reviewFallback = !diff.ok
      ? `code-review fallback: review-diff unavailable (${diff.error ?? 'unknown error'})`
      : diff.stat
        ? `code-review fallback (working-tree): ${diff.stat.split('\n').slice(0, 3).join('; ')}`
        : 'code-review fallback: no working-tree diff to review'
    const review = await agentSummary(
      mastra?.getAgentById('code-review'),
      `Review the working-tree changes for the productionized workspace of ${inputData.repoName} at "${inputData.workspace}" (runtime ${inputData.analysis.runtime}/${inputData.analysis.framework}; production files were just generated there: ${files.map((f) => f.path).join(', ')}). Call your diff review tool once with scope "working-tree". Reply in three short sections: Summary, Risks, Suggested checks. If the diff is empty, say there is nothing to review. Read-only: never edit files, commit, or claim tests pass.`,
      reviewFallback,
    )
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'code-review',
      status: review.source === 'agent' ? 'summarised' : 'fallback',
      detail: truncate(review.summary),
    })

    // Build & Package (advisory summary alongside the generation tools above;
    // the agent must not regenerate or build anything itself).
    const buildSummary = await agentSummary(
      mastra?.getAgentById('build-package'),
      `Production files were generated by workflow tools for ${inputData.repoName} (${inputData.analysis.runtime}/${inputData.analysis.framework}, service ${inputData.analysis.serviceName}, port ${inputData.analysis.port}): ${files.map((f) => f.path).join(', ')}. Dockerfile: ${result.dockerfileName}. Do not call any tools and do not generate, build, or push anything. Reply with a concise 1-2 sentence build & package summary of what will be built and how the service will run.`,
      `Build & Package: generated ${files.length} file(s) (${files.map((f) => f.path).join(', ')}) with ${result.dockerfileName}; Docker build follows in the build step.`,
    )
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'build-package',
      status: buildSummary.source === 'agent' ? 'summarised' : 'fallback',
      detail: truncate(buildSummary.summary),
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
  execute: async ({ inputData, mastra }) => {
    if (!inputData.approved) {
      return { ...inputData, smokePassed: false, smokeRan: false, httpStatus: 0 }
    }

    // Testing & Quality (advisory, non-blocking): the workflow runs the
    // allowlisted quality checks once on the generated workspace; the
    // testing-quality agent only summarises those results. No scripts found
    // is reported as a note, never a pipeline failure.
    const quality = await runQualityChecks(inputData.workspace)
    const qualityFallback = quality.results.length > 0
      ? `Testing & Quality: ${quality.results.map((r) => `${r.check}=${r.passed ? 'pass' : 'fail'} (exit ${r.exitCode ?? '?'})`).join(', ')}`
      : `Testing & Quality: no checks ran — ${quality.note ?? 'no allowlisted scripts found'}`
    const qualitySummary = await agentSummary(
      mastra?.getAgentById('testing-quality'),
      `Quality checks were run by the workflow on the generated workspace "${inputData.workspace}" (${inputData.analysis.runtime}/${inputData.analysis.framework}). Results: ${qualityFallback}. Do not call any tools, run no commands, and edit nothing. Reply with a concise Testing & Quality summary: what ran and the pass/fail per check, or explicitly that no allowlisted scripts were found. Never claim quality is verified without a passing result above.`,
      qualityFallback,
    )
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'testing-quality',
      status: qualitySummary.source === 'agent' ? 'summarised' : 'fallback',
      detail: truncate(qualitySummary.summary),
    })

    let smokePassed = false
    let smokeRan = false
    let httpStatus = 0
    if (inputData.built) {
      const result = await smokeTest(inputData.image, inputData.analysis.port, inputData.sessionId)
      smokePassed = result.passed
      smokeRan = result.ran
      httpStatus = result.httpStatus
      await appendAudit({
        sessionId: inputData.sessionId,
        stage: 'verify',
        status: result.passed ? 'success' : 'failed',
        detail: `http=${result.httpStatus}`,
      })
    }

    // Build & Package (advisory summary alongside dockerBuild/smokeTest,
    // whose deterministic results above stay authoritative).
    const buildSummary = await agentSummary(
      mastra?.getAgentById('build-package'),
      `Build and smoke-test outcome for ${inputData.repoName}: image=${inputData.image}, built=${inputData.built}, buildSkipped=${inputData.buildSkipped}, smokeRan=${smokeRan}, smokePassed=${smokePassed}, httpStatus=${httpStatus}. Do not call any tools and do not build, smoke-test, push, or deploy anything. Reply with a concise 1-2 sentence build & package summary of the image and verification outcome.`,
      `Build & Package: image=${inputData.image} built=${inputData.built} buildSkipped=${inputData.buildSkipped} smoke=${smokeRan ? (smokePassed ? 'passed' : 'failed') : 'not run'} http=${httpStatus}`,
    )
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'build-package',
      status: buildSummary.source === 'agent' ? 'summarised' : 'fallback',
      detail: truncate(buildSummary.summary),
    })

    return { ...inputData, smokePassed, smokeRan, httpStatus }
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
  execute: async ({ inputData, mastra }) => {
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

    // Security (advisory summary alongside the live Trivy + secrets scans
    // above, which stay authoritative; secret previews are never passed on).
    const secretKinds = [...new Set(secrets.map((s) => s.kind))].join(', ') || 'none'
    const secretLocations = secrets.slice(0, 10).map((s) => `${s.file}:${s.line} (${s.kind})`).join(', ') || 'none'
    const securitySummary = await agentSummary(
      mastra?.getAgentById('security'),
      `Security scan facts for ${inputData.repoName}: image=${scan.image} scanSource=${scan.source} CVE total=${scan.total} critical=${scan.critical} high=${scan.high}; secrets found=${secrets.length} (kinds: ${secretKinds}; locations: ${secretLocations}); hardening files generated: ${generated.map((f) => f.path).join(', ')}, SECURITY-FIXES.md. Do not call any tools and never repeat a secret value (none are provided). Reply with a concise 2-3 sentence security summary and the recommended fixes.`,
      `Security: CVE total=${scan.total} critical=${scan.critical} high=${scan.high} (source=${scan.source}); secrets=${secrets.length} (${secretKinds}); see SECURITY-FIXES.md`,
    )
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'security',
      status: securitySummary.source === 'agent' ? 'summarised' : 'fallback',
      detail: truncate(securitySummary.summary),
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
  execute: async ({ inputData, mastra }) => {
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

    // Registry Publisher (advisory only, reached only when openPr was
    // requested and the run was approved): summarises the publication; the
    // agent must not push any image or commit anything itself.
    const publisherSummary = await agentSummary(
      mastra?.getAgentById('registry-publisher'),
      `Delivery for ${inputData.serviceName} (${inputData.runtime}): Docker image ${inputData.image} (built=${inputData.built}, buildSkipped=${inputData.buildSkipped}); files delivered via PR: ${inputData.files.join(', ') || 'none'}; PR result: ${result.prUrl ? `opened at ${result.prUrl}` : `not opened (${result.reason})`}; tar.gz bundle at ${inputData.bundle}. Do not call any tools, push no image, and commit nothing. Reply with a concise publishing summary of what was delivered and where.`,
      `Registry Publisher: PR result=${result.reason} url=${result.prUrl || '(none)'} image=${inputData.image} bundle=${inputData.bundle}`,
    )
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'registry-publisher',
      status: publisherSummary.source === 'agent' ? 'summarised' : 'fallback',
      detail: truncate(publisherSummary.summary),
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
  execute: async ({ inputData, mastra }) => {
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

    // Deploy (advisory only, reached only when deployAws was requested, the
    // run was approved, and a bundle exists): summarises the outcome; the
    // agent must not deploy anything itself.
    const deploySummary = await agentSummary(
      mastra?.getAgentById('deploy'),
      `AWS deploy outcome for ${inputData.serviceName} on port ${inputData.port}: bundle=${inputData.bundle}, deployed=${result.deployed}, host=${result.host || '(none)'}, reason=${result.reason}. Do not call any tools and deploy nothing yourself. Reply with a concise deployment summary of the outcome and next step if it did not deploy.`,
      `Deploy: deployed=${result.deployed} host=${result.host || '(none)'} reason=${result.reason}`,
    )
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'deploy',
      status: deploySummary.source === 'agent' ? 'summarised' : 'fallback',
      detail: truncate(deploySummary.summary),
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
