/**
 * Shared helpers for invoking the registered pipeline agents from workflow
 * steps. Steps look the agent up with `mastra?.getAgentById(id)` and pass it
 * here; every call is time-bounded and resolves to the caller's deterministic
 * fallback text (built from the underlying tool results) when the agent or
 * model is unavailable, so offline evals/demos still complete.
 */

/** Bound LLM calls so a hung provider falls back instead of stalling the run. */
export async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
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

export type AgentSummary = {
  summary: string
  source: 'agent' | 'fallback'
}

/**
 * Ask an agent for a short advisory summary via `agent.generate(prompt)`.
 * Advisory only: callers pass the already-computed tool facts and a
 * deterministic `fallback` string. Any failure — agent missing, model
 * unreachable, timeout, or empty reply — resolves to the fallback instead
 * of throwing, so a model outage never breaks the deterministic pipeline.
 */
export async function agentSummary(
  agent: unknown,
  prompt: string,
  fallback: string,
  timeoutMs = 30_000,
): Promise<AgentSummary> {
  const candidate = agent as
    | { generate?: (prompt: string) => Promise<{ text?: unknown }> }
    | null
    | undefined
  if (!candidate || typeof candidate.generate !== 'function') {
    return { summary: fallback, source: 'fallback' }
  }
  try {
    const response = await withTimeout(candidate.generate(prompt), timeoutMs)
    const text = typeof response?.text === 'string' ? response.text.trim() : ''
    return text
      ? { summary: text, source: 'agent' }
      : { summary: fallback, source: 'fallback' }
  } catch {
    return { summary: fallback, source: 'fallback' }
  }
}

/** Flatten whitespace and cap length for single-line audit details. */
export function truncate(text: string, max = 240): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}
