/** Service endpoints. Config profiles are just environment variables. */

export const profile = process.env.OPENAGENTOPS_PROFILE ?? 'local'

export const services = {
  /** PostgreSQL connection string. Unset = local LibSQL file (zero setup). */
  database: process.env.DATABASE_URL?.trim() || undefined,
  ollama: process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434/v1',
  // Package endpoint (not /allow): returns {allow, reasons} together.
  opa: process.env.OPA_URL ?? 'http://localhost:8181/v1/data/openagentops',
  environment: process.env.TARGET_ENVIRONMENT ?? 'staging',
  repo: process.env.TARGET_REPO ?? process.cwd(),
}

/** Local profile blocks production writes; AWS profile requires explicit opt-in. */
export const allowProductionWrites = process.env.ALLOW_PRODUCTION_WRITES === 'true'

/**
 * Authoritative OPA mode: when true, policy checks must be decided by OPA
 * and fail closed (deny) if OPA is unreachable or returns garbage.
 * Read dynamically so deployments/tests can toggle via env.
 */
export function isOpaRequired(): boolean {
  return process.env.OPA_REQUIRED?.trim().toLowerCase() === 'true'
}

export const runbooksDir = new URL('../../../knowledge/runbooks/', import.meta.url)
