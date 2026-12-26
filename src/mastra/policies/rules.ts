import { allowProductionWrites, profile } from '../config/services.ts'

export type Action = 'read' | 'plan' | 'write' | 'deploy'
export type Risk = 'low' | 'medium' | 'high'

export type PolicyInput = {
  request: string
  agent: string
  action: Action
  risk?: Risk
}

export type PolicySource = 'opa' | 'typescript-fallback' | 'opa-required-unavailable'

export type PolicyDecision = {
  allowed: boolean
  reasons: string[]
  risk: Risk
  /** Which engine decided — 'opa' only when OPA actually answered. */
  source?: PolicySource
}

const destructive = /\b(delete|destroy|drop|truncate|rm\s+-rf|force\s+push|reset\s+--hard)\b/i
const production = /\b(production|prod|live)\b/i
const credentials = /\b(secret|password|private[_-]?key|credential|token)\b/i

/**
 * Deterministic local policy engine. Mirrors policies/opa/agent-actions.rego.
 * OPA is used when available; this is the offline fallback.
 */
export function evaluatePolicy(input: PolicyInput): PolicyDecision {
  const reasons: string[] = []
  const risk = input.risk ?? 'low'

  if (destructive.test(input.request)) {
    reasons.push('Destructive operations are not permitted for agents.')
  }
  if (credentials.test(input.request) && input.action !== 'read') {
    reasons.push('Credential access is read-only and must be handled by Vault.')
  }
  if (production.test(input.request) && input.action !== 'read' && !allowProductionWrites) {
    reasons.push(`Production writes are disabled in the ${profile} profile.`)
  }
  if (risk === 'high' && (input.action === 'write' || input.action === 'deploy')) {
    reasons.push('High-risk write/deploy actions require an explicit human approval policy.')
  }

  return { allowed: reasons.length === 0, reasons, risk, source: 'typescript-fallback' }
}
