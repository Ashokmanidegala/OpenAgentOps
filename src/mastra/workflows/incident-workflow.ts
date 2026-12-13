import { createStep, createWorkflow } from '@mastra/core/workflows'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { appendAudit } from '../audit.ts'
import { searchRunbooks } from '../knowledge/runbooks.ts'
import { checkPolicy } from '../policies/opa.ts'
import { querySlo } from '../tools/devops-tools.ts'

const alertSchema = z.object({
  alert: z.string(),
  severity: z.enum(['low', 'medium', 'high']),
  incidentId: z.string(),
  receivedAt: z.string(),
})
const triageSchema = alertSchema.extend({
  errorRate: z.number(),
  metricSource: z.string(),
  hypothesis: z.string(),
  runbook: z.string(),
})
const guardSchema = triageSchema.extend({
  allowed: z.boolean(),
  reasons: z.array(z.string()),
})
const approveSchema = guardSchema.extend({ approved: z.boolean() })
const remediateSchema = approveSchema.extend({ action: z.string(), ticket: z.string() })

const alert = createStep({
  id: 'alert',
  description: 'Open an incident from an Alertmanager webhook.',
  inputSchema: z.object({
    alert: z.string().min(1),
    severity: z.enum(['low', 'medium', 'high']).default('medium'),
  }),
  outputSchema: alertSchema,
  execute: async ({ inputData }) => ({
    alert: inputData.alert,
    severity: inputData.severity,
    incidentId: `inc-${Date.now().toString(36)}`,
    receivedAt: new Date().toISOString(),
  }),
})

const triage = createStep({
  id: 'triage',
  description: 'Correlate SLOs with a runbook to rank a root cause.',
  inputSchema: alertSchema,
  outputSchema: triageSchema,
  execute: async ({ inputData }) => {
    const slo = await querySlo()
    const runbooks = await searchRunbooks(inputData.alert)
    const hypothesis = slo.errorRate > 0.02
      ? 'Recent rollout or dependency regression correlates with the SLO breach.'
      : 'No SLO breach confirmed; investigate dependency health before remediating.'

    await appendAudit({
      sessionId: inputData.incidentId,
      stage: 'triage',
      status: slo.errorRate > 0.02 ? 'breach' : 'no-breach',
      detail: `${inputData.alert} errorRate=${slo.errorRate}`,
    })

    return {
      ...inputData,
      errorRate: slo.errorRate,
      metricSource: slo.source,
      hypothesis,
      runbook: runbooks[0]?.title ?? 'no runbook found',
    }
  },
})

const guard = createStep({
  id: 'guard',
  description: 'Check whether automated remediation is permitted.',
  inputSchema: triageSchema,
  outputSchema: guardSchema,
  execute: async ({ inputData }) => {
    const decision = await checkPolicy({
      request: inputData.alert,
      agent: 'sre',
      action: 'deploy',
      risk: inputData.severity === 'high' ? 'high' : 'medium',
    })
    return { ...inputData, allowed: decision.allowed, reasons: decision.reasons }
  },
})

const approve = createStep({
  id: 'approve',
  description: 'Suspend high-severity remediation for human approval.',
  inputSchema: guardSchema,
  resumeSchema: z.object({ approved: z.boolean() }),
  suspendSchema: z.object({ reason: z.string(), hypothesis: z.string() }),
  outputSchema: approveSchema,
  execute: async ({ inputData, resumeData, suspend }) => {
    if (!inputData.allowed) return { ...inputData, approved: false }
    if (inputData.severity === 'high' && resumeData?.approved === undefined) {
      return await suspend({
        reason: 'High-severity remediation requires approval',
        hypothesis: inputData.hypothesis,
      })
    }
    return { ...inputData, approved: resumeData?.approved ?? inputData.severity !== 'high' }
  },
})

const remediate = createStep({
  id: 'remediate',
  description: 'Write a rollback/escalation ticket. Never mutates production.',
  inputSchema: approveSchema,
  outputSchema: remediateSchema,
  execute: async ({ inputData }) => {
    const dir = path.resolve('.mastra', 'incidents')
    await mkdir(dir, { recursive: true })
    const action = inputData.approved && inputData.errorRate > 0.02
      ? 'Propose rollback of the last deployment via GitOps.'
      : 'Escalate to a human; no automated action taken.'
    const ticket = path.join(dir, `${inputData.incidentId}.md`)
    await writeFile(
      ticket,
      `# ${inputData.incidentId}\n\n- Alert: ${inputData.alert}\n- Hypothesis: ${inputData.hypothesis}\n- Runbook: ${inputData.runbook}\n- Action: ${action}\n`,
      'utf8',
    )
    await appendAudit({
      sessionId: inputData.incidentId,
      stage: 'remediate',
      status: inputData.approved ? 'approved' : 'escalated',
      detail: action,
    })
    return { ...inputData, action, ticket }
  },
})

const deliver = createStep({
  id: 'deliver',
  description: 'Incident summary with a drafted postmortem.',
  inputSchema: remediateSchema,
  outputSchema: z.object({
    incidentId: z.string(),
    status: z.string(),
    hypothesis: z.string(),
    action: z.string(),
    ticket: z.string(),
    postmortem: z.string(),
  }),
  execute: async ({ inputData }) => ({
    incidentId: inputData.incidentId,
    status: inputData.approved ? 'remediation-proposed' : 'escalated',
    hypothesis: inputData.hypothesis,
    action: inputData.action,
    ticket: inputData.ticket,
    postmortem: `Draft: at ${inputData.receivedAt}, ${inputData.alert} fired. Error rate ${inputData.errorRate} from ${inputData.metricSource}. Most likely cause: ${inputData.hypothesis}. Runbook used: ${inputData.runbook}.`,
  }),
})

export const incidentWorkflow = createWorkflow({
  id: 'incident-workflow',
  description: 'Alert → triage → guard → approve → remediate → postmortem.',
  inputSchema: z.object({
    alert: z.string().min(1),
    severity: z.enum(['low', 'medium', 'high']).default('medium'),
  }),
  outputSchema: z.object({
    incidentId: z.string(),
    status: z.string(),
    hypothesis: z.string(),
    action: z.string(),
    ticket: z.string(),
    postmortem: z.string(),
  }),
})
  .then(alert)
  .then(triage)
  .then(guard)
  .then(approve)
  .then(remediate)
  .then(deliver)
  .commit()
