import { services } from '../config/services.ts'
import { evaluatePolicy, type PolicyDecision, type PolicyInput } from './rules.ts'

/**
 * Ask OPA for a decision, falling back to the identical local rule engine
 * when OPA is not running (the common laptop case).
 */
export async function checkPolicy(input: PolicyInput): Promise<PolicyDecision> {
  try {
    const response = await fetch(services.opa, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input }),
      signal: AbortSignal.timeout(1500),
    })
    if (!response.ok) return evaluatePolicy(input)
    const body = (await response.json()) as {
      result?: { allow?: boolean; reasons?: string[]; risk?: PolicyDecision['risk'] }
    }
    if (!body.result || typeof body.result.allow !== 'boolean') return evaluatePolicy(input)
    return {
      allowed: body.result.allow,
      reasons: body.result.reasons ?? [],
      risk: body.result.risk ?? input.risk ?? 'low',
    }
  } catch {
    return evaluatePolicy(input)
  }
}
