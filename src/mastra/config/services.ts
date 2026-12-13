/** Service endpoints. Config profiles are just environment variables. */

export const profile = process.env.OPENAGENTOPS_PROFILE ?? 'local'

export const services = {
  ollama: process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434/v1',
  opa: process.env.OPA_URL ?? 'http://localhost:8181/v1/data/openagentops/allow',
  prometheus: process.env.PROMETHEUS_URL ?? 'http://localhost:9090',
  environment: process.env.TARGET_ENVIRONMENT ?? 'staging',
  repo: process.env.TARGET_REPO ?? process.cwd(),
}

/** Local profile blocks production writes; AWS profile requires explicit opt-in. */
export const allowProductionWrites = process.env.ALLOW_PRODUCTION_WRITES === 'true'

export const runbooksDir = new URL('../../../knowledge/runbooks/', import.meta.url)
