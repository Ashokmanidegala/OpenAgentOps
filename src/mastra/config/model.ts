/**
 * Model resolution, Gemini-first.
 *
 * Priority for each agent: its own env var (e.g. SUPERVISOR_MODEL) →
 * MASTRA_MODEL → local Ollama endpoint. Model IDs use Mastra's router
 * format (`google/gemini-3.8-flash`); the provider key is read from the
 * matching env var (GOOGLE_GENERATIVE_AI_API_KEY). Pro-class models have
 * zero quota on Gemini's free tier, so Flash is the default everywhere;
 * point SUPERVISOR_MODEL etc. at a Pro model once billing is enabled.
 *
 * Routing intent:
 * - Supervisor / Code-IaC / Security → strong model (planning, judgement)
 * - Repository Analysis / Code Review / Testing & Quality / Security /
 *   Build & Package / Registry Publisher / Deploy → fast model (tool loops)
 *
 * Setting none of these falls back to local Ollama (OpenAI-compatible),
 * so the platform still runs fully offline.
 */
export const localModel = {
  providerId: 'ollama',
  modelId: process.env.OLLAMA_MODEL ?? 'qwen2.5-coder:3b',
  url: process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434/v1',
  apiKey: process.env.OLLAMA_API_KEY ?? 'ollama',
}

export const routerModel = process.env.MASTRA_MODEL

export function modelFor(envName?: string) {
  return (envName ? process.env[envName] : undefined) ?? routerModel ?? localModel
}
