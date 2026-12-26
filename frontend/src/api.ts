/**
 * Client for the Mastra server UI API (same contract the legacy page used):
 * POST /ui/api/run, GET /ui/api/status, POST /ui/api/approve,
 * GET /ui/api/bundles/:file. In Vite dev these are proxied to :4111.
 */

export type StatusResponse = {
  runId?: string
  state?: 'running' | 'suspended' | 'done' | 'failed'
  suspendPayload?: unknown
  result?: unknown
  error?: string
}

async function jsonOrThrow<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as { error?: string }
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
  return body as T
}

export async function startRun(args: {
  source: string
  openPr: boolean
  deployAws: boolean
}): Promise<{ runId: string }> {
  const res = await fetch('/ui/api/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(args),
  })
  return jsonOrThrow<{ runId: string }>(res)
}

export async function fetchStatus(runId: string): Promise<StatusResponse> {
  const res = await fetch(`/ui/api/status?runId=${encodeURIComponent(runId)}`)
  return jsonOrThrow<StatusResponse>(res)
}

export async function approveRun(runId: string, approved: boolean): Promise<void> {
  const res = await fetch('/ui/api/approve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ runId, approved }),
  })
  await jsonOrThrow<unknown>(res)
}

export function bundleUrl(fileName: string): string {
  return `/ui/api/bundles/${encodeURIComponent(fileName)}`
}

/** Workflow results carry the bundle as a filesystem path; take its basename. */
export function bundleFileName(result: unknown): string | null {
  const bundle = (result as { bundle?: unknown } | null)?.bundle
  if (typeof bundle !== 'string' || !bundle) return null
  return bundle.split(/[\\/]/).pop() ?? null
}
