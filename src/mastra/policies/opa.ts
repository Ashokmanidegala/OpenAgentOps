import { allowProductionWrites, isOpaRequired, services } from '../config/services.ts'
import { evaluatePolicy, type PolicyDecision, type PolicyInput } from './rules.ts'

/**
 * Policy gate.
 *
 * Default mode: ask OPA; when it answers with a well-formed decision that
 * decision is used (source 'opa'), otherwise fall back to the identical
 * local TypeScript rules (source 'typescript-fallback').
 *
 * Authoritative mode (OPA_REQUIRED=true, or {requireOpa:true} per call):
 * OPA must decide. Unreachable/malformed/error responses fail closed —
 * the action is denied with source 'opa-required-unavailable' instead of
 * silently falling back. Run it with: npm run services:policy
 *
 * The query targets the package endpoint (data.openagentops) which returns
 * {allow, reasons} together; a bare boolean result (data.../allow shape)
 * is also accepted by the parser for custom OPA_URL configurations.
 */

/** Pure parser for OPA decision payloads. Returns null on malformed input. */
export function parseOpaDecision(payload: unknown, input: PolicyInput): PolicyDecision | null {
  const result = (payload as { result?: unknown })?.result
  if (typeof result === 'boolean') {
    return { allowed: result, reasons: [], risk: input.risk ?? 'low', source: 'opa' }
  }
  if (!result || typeof result !== 'object') return null
  const obj = result as { allow?: unknown; reasons?: unknown; risk?: unknown }
  if (typeof obj.allow !== 'boolean') return null
  return {
    allowed: obj.allow,
    reasons: Array.isArray(obj.reasons)
      ? obj.reasons.filter((r): r is string => typeof r === 'string')
      : [],
    risk: (obj.risk as PolicyDecision['risk']) ?? input.risk ?? 'low',
    source: 'opa',
  }
}

function denyUnavailable(why: string, input: PolicyInput): PolicyDecision {
  return {
    allowed: false,
    reasons: [
      `OPA authoritative gate required but OPA is unavailable (${why}); denying by default (fail closed). Start it with: npm run services:policy`,
    ],
    risk: input.risk ?? 'low',
    source: 'opa-required-unavailable',
  }
}

export async function checkPolicy(
  input: PolicyInput,
  options?: { requireOpa?: boolean },
): Promise<PolicyDecision> {
  const required = options?.requireOpa ?? isOpaRequired()
  let response: Response
  try {
    response = await fetch(services.opa, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // Rego reads input.allow_production_writes — include it for parity
      // with the TypeScript rules (previously always undefined in OPA).
      body: JSON.stringify({ input: { ...input, allow_production_writes: allowProductionWrites } }),
      signal: AbortSignal.timeout(1500),
    })
  } catch (error) {
    if (required) {
      return denyUnavailable(error instanceof Error ? error.message : String(error), input)
    }
    return evaluatePolicy(input)
  }
  if (!response.ok) {
    return required ? denyUnavailable(`HTTP ${response.status} from ${services.opa}`, input) : evaluatePolicy(input)
  }
  let payload: unknown
  try {
    payload = (await response.json()) as unknown
  } catch {
    return required ? denyUnavailable('non-JSON response', input) : evaluatePolicy(input)
  }
  const decision = parseOpaDecision(payload, input)
  if (!decision) {
    return required ? denyUnavailable('malformed decision payload', input) : evaluatePolicy(input)
  }
  return decision
}
