import type { AuditEvent, DeployTarget } from '../api'

export type AgentStage = {
  id: string
  agent: string
  label: string
  hint: string
}

export const AGENT_STAGES: AgentStage[] = [
  { id: 'repository-analysis', agent: 'Repository Analysis', label: 'Understand repository', hint: 'git state + stack detection' },
  { id: 'code-review', agent: 'Code Review', label: 'Review changes', hint: 'read-only diff review' },
  { id: 'testing-quality', agent: 'Testing & Quality', label: 'Run quality checks', hint: 'tests / lint / typecheck' },
  { id: 'security', agent: 'Security', label: 'Scan & harden', hint: 'Trivy CVE + secrets' },
  { id: 'build-package', agent: 'Build & Package', label: 'Build Docker image', hint: 'Dockerfile + compose + smoke' },
  { id: 'registry-publisher', agent: 'Registry Publisher', label: 'Publish target pipeline', hint: 'Jenkinsfile + Docker Hub' },
  { id: 'deploy', agent: 'Deploy', label: 'Deliver & deploy', hint: 'EC2 / Cloudflare / bundle' },
  { id: 'supervisor', agent: 'Supervisor', label: 'Plan & coordinate', hint: 'bounded pipeline plan' },
]

/** Map workflow audit stages to the closest agent stage. */
const AUDIT_TO_STAGE: Record<string, string> = {
  intake: 'repository-analysis',
  analyze: 'repository-analysis',
  plan: 'supervisor',
  guard: 'supervisor',
  approve: 'supervisor',
  transform: 'build-package',
  build: 'build-package',
  smoke: 'build-package',
  verify: 'testing-quality',
  harden: 'security',
  'deliver-pr': 'registry-publisher',
  'deploy-aws': 'deploy',
  deliver: 'deploy',
}

type StageState = 'idle' | 'active' | 'done' | 'blocked'

function stageState(
  stage: AgentStage,
  events: AuditEvent[],
  runState?: string,
  deployTarget?: DeployTarget,
): StageState {
  const forStage = (e: AuditEvent) => (e.stage ? AUDIT_TO_STAGE[e.stage] : undefined) === stage.id
  const matching = events.filter(forStage)
  if (matching.some((e) => e.status === 'blocked' || e.status === 'failed')) return 'blocked'
  if (matching.length > 0) return 'done'
  if (stage.id === 'deploy' && deployTarget === 'none') return 'idle'
  if (runState === 'running' || runState === 'suspended') return 'active'
  return 'idle'
}

export function PipelineStepper({
  events,
  runState,
  deployTarget,
}: {
  events: AuditEvent[]
  runState?: string
  deployTarget?: DeployTarget
}) {
  // Show the pipeline in execution order, with Supervisor as the coordinator first.
  const supervisor = AGENT_STAGES.find((s) => s.id === 'supervisor')
  const ordered = supervisor
    ? [supervisor, ...AGENT_STAGES.filter((s) => s.id !== 'supervisor')]
    : AGENT_STAGES
  return (
    <ol className="stepper">
      {ordered.map((stage, index) => {
        const state = stageState(stage, events, runState, deployTarget)
        const lastEvent = [...events]
          .reverse()
          .find((e) => (e.stage ? AUDIT_TO_STAGE[e.stage] : undefined) === stage.id)
        return (
          <li key={stage.id} className={`step step-${state}`}>
            <div className="step-marker" aria-hidden="true">
              {state === 'done' ? '✓' : state === 'blocked' ? '!' : index + 1}
            </div>
            <div className="step-body">
              <div className="step-head">
                <span className="step-agent">{stage.agent}</span>
                <span className="step-status">{state}</span>
              </div>
              <div className="step-label">{stage.label}</div>
              <div className="step-hint">{lastEvent?.detail?.slice(0, 110) || stage.hint}</div>
            </div>
          </li>
        )
      })}
    </ol>
  )
}
