import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { appendAudit } from '../audit.ts'
import { searchRunbooks } from '../knowledge/runbooks.ts'
import { checkPolicy } from '../policies/opa.ts'
import {
  buildImage,
  costReport,
  gitopsChange,
  querySlo,
  tofuPlan,
  trivyScan,
} from '../tools/devops-tools.ts'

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

const runbookSchema = z.object({ id: z.string(), title: z.string() })

const intakeSchema = z.object({
  request: z.string(),
  sessionId: z.string(),
  receivedAt: z.string(),
  service: z.string(),
  commit: z.string(),
})
const knowledgeSchema = intakeSchema.extend({ runbooks: z.array(runbookSchema) })
const planOutputSchema = knowledgeSchema.extend({ plan: planSchema })
const guardSchema = planOutputSchema.extend({
  allowed: z.boolean(),
  reasons: z.array(z.string()),
})
const approveSchema = guardSchema.extend({
  approved: z.boolean(),
  approvalNote: z.string(),
})
const buildSchema = approveSchema.extend({
  image: z.string(),
  vulnerabilities: z.number(),
  proposal: z.object({ branch: z.string(), file: z.string() }),
  planSummary: z.string(),
})
const verifySchema = buildSchema.extend({
  errorRate: z.number(),
  healthy: z.boolean(),
  cost: z.array(z.string()),
})

const intake = createStep({
  id: 'intake',
  description: 'Open a change session.',
  inputSchema: z.object({ request: z.string().min(1) }),
  outputSchema: intakeSchema,
  execute: async ({ inputData }) => ({
    request: inputData.request,
    sessionId: `chg-${Date.now().toString(36)}`,
    receivedAt: new Date().toISOString(),
    service: inputData.request.match(/\b([a-z][a-z0-9-]{2,})-?(api|service|worker)\b/i)?.[0] ?? 'payments-api',
    commit: 'local',
  }),
})

const knowledge = createStep({
  id: 'knowledge',
  description: 'Retrieve relevant runbooks.',
  inputSchema: intakeSchema,
  outputSchema: knowledgeSchema,
  execute: async ({ inputData }) => {
    const runbooks = await searchRunbooks(inputData.request)
    return {
      ...inputData,
      runbooks: runbooks.map((runbook) => ({ id: runbook.id, title: runbook.title })),
    }
  },
})

const plan = createStep({
  id: 'plan',
  description: 'Supervisor produces a bounded plan.',
  inputSchema: knowledgeSchema,
  outputSchema: planOutputSchema,
  execute: async ({ inputData, mastra }) => {
    const fallback: Plan = {
      summary: `Deterministic plan for: ${inputData.request}`,
      steps: [
        'inspect repository status',
        'produce a build and scan proposal',
        'write a GitOps proposal',
        'verify SLOs and cost',
      ],
      risk: 'low',
    }
    let proposed: Plan = fallback

    const agent = mastra?.getAgentById('supervisor')
    if (agent) {
      try {
        const context = inputData.runbooks.map((r) => r.title).join(', ')
        const response = await withTimeout(
          agent.generate(
            `Change request: ${inputData.request}\nRelevant runbooks: ${context}\nReturn a short read-only plan.`,
            { structuredOutput: { schema: planSchema } },
          ),
          45_000,
        )
        if (response.object) proposed = response.object
      } catch {
        // Local model unavailable — deterministic fallback already set.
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
  description: 'OPA policy gate with deterministic fallback.',
  inputSchema: planOutputSchema,
  outputSchema: guardSchema,
  execute: async ({ inputData }) => {
    const decision = await checkPolicy({
      request: inputData.request,
      agent: 'supervisor',
      action: 'write',
      risk: inputData.plan.risk,
    })
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'guard',
      status: decision.allowed ? 'allowed' : 'blocked',
      detail: decision.reasons.join(' '),
    })
    return { ...inputData, allowed: decision.allowed, reasons: decision.reasons }
  },
})

const approve = createStep({
  id: 'approve',
  description: 'Human approval gate via workflow suspension.',
  inputSchema: guardSchema,
  resumeSchema: z.object({ approved: z.boolean(), note: z.string().optional() }),
  suspendSchema: z.object({ reason: z.string(), summary: z.string(), risk: z.string() }),
  outputSchema: approveSchema,
  execute: async ({ inputData, resumeData, suspend }) => {
    if (!inputData.allowed) {
      return { ...inputData, approved: false, approvalNote: 'blocked by policy' }
    }
    if (resumeData?.approved === undefined) {
      return await suspend({
        reason: 'Human approval required before build and GitOps proposal',
        summary: inputData.plan.summary,
        risk: inputData.plan.risk,
      })
    }
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'approve',
      status: resumeData.approved ? 'approved' : 'rejected',
      detail: resumeData.note,
    })
    return {
      ...inputData,
      approved: resumeData.approved,
      approvalNote: resumeData.note ?? '',
    }
  },
})

const build = createStep({
  id: 'build',
  description: 'Release and Code/IaC actions: plan, build, scan, GitOps proposal.',
  inputSchema: approveSchema,
  outputSchema: buildSchema,
  execute: async ({ inputData }) => {
    const empty = {
      image: '',
      vulnerabilities: 0,
      proposal: { branch: '', file: '' },
      planSummary: '',
    }
    if (!inputData.approved) return { ...inputData, ...empty }

    const planned = await tofuPlan(inputData.request)
    const built = await buildImage(inputData.service, inputData.commit)
    const scanned = await trivyScan(built.image)
    const proposal = await gitopsChange(inputData.service, built.image)

    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'build',
      status: scanned.critical > 0 ? 'blocked' : 'success',
      detail: `${built.image} vulnerabilities=${scanned.vulnerabilities}`,
    })

    return {
      ...inputData,
      image: built.image,
      vulnerabilities: scanned.vulnerabilities,
      proposal: { branch: proposal.branch, file: proposal.file },
      planSummary: planned.summary,
    }
  },
})

const verify = createStep({
  id: 'verify',
  description: 'SRE and FinOps verification: SLOs and cost.',
  inputSchema: buildSchema,
  outputSchema: verifySchema,
  execute: async ({ inputData }) => {
    if (!inputData.approved) {
      return { ...inputData, errorRate: 0, healthy: false, cost: [] }
    }
    const slo = await querySlo()
    const cost = await costReport()
    const healthy = slo.errorRate < 0.02 && inputData.vulnerabilities === 0
    await appendAudit({
      sessionId: inputData.sessionId,
      stage: 'verify',
      status: healthy ? 'success' : 'failed',
      detail: `errorRate=${slo.errorRate} source=${slo.source}`,
    })
    return { ...inputData, errorRate: slo.errorRate, healthy, cost: cost.recommendations }
  },
})

const deliver = createStep({
  id: 'deliver',
  description: 'Compact result for UI or CLI.',
  inputSchema: verifySchema,
  outputSchema: z.object({
    sessionId: z.string(),
    status: z.string(),
    summary: z.string(),
    runbooks: z.array(z.string()),
    branch: z.string(),
    errorRate: z.number(),
    healthy: z.boolean(),
    result: z.string(),
  }),
  execute: async ({ inputData }) => ({
    sessionId: inputData.sessionId,
    status: !inputData.allowed ? 'blocked' : !inputData.approved ? 'rejected' : inputData.healthy ? 'completed' : 'degraded',
    summary: inputData.plan.summary,
    runbooks: inputData.runbooks.map((r) => r.title),
    branch: inputData.proposal.branch,
    errorRate: inputData.errorRate,
    healthy: inputData.healthy,
    result: inputData.approved
      ? `Image ${inputData.image} proposed on ${inputData.proposal.branch}. ${inputData.planSummary}`
      : 'No actions executed.',
  }),
})

export const changeWorkflow = createWorkflow({
  id: 'change-workflow',
  description: 'Full delivery pipeline: intake → knowledge → plan → guard → approve → build → verify → deliver.',
  inputSchema: z.object({ request: z.string().min(1) }),
  outputSchema: z.object({
    sessionId: z.string(),
    status: z.string(),
    summary: z.string(),
    runbooks: z.array(z.string()),
    branch: z.string(),
    errorRate: z.number(),
    healthy: z.boolean(),
    result: z.string(),
  }),
})
  .then(intake)
  .then(knowledge)
  .then(plan)
  .then(guard)
  .then(approve)
  .then(build)
  .then(verify)
  .then(deliver)
  .commit()
