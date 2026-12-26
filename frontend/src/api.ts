/**
 * Client for the Mastra server UI API.
 * All calls stay on the same origin (/ui/api/*); Vite dev proxies to :4111.
 */

export type DeployTarget = 'ec2' | 'local-cloudflare' | 'both' | 'none'

export type AuditEvent = {
  at?: string
  sessionId?: string
  stage?: string
  status?: string
  detail?: string
}

export type RunMeta = {
  source?: string
  deployTarget?: DeployTarget
  dockerHubUser?: string
}

export type StatusResponse = {
  runId?: string
  state?: 'running' | 'suspended' | 'done' | 'failed'
  suspendPayload?: unknown
  result?: unknown
  error?: string
  meta?: RunMeta
  events?: AuditEvent[]
}

async function jsonOrThrow<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as { error?: string }
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
  return body as T
}

export async function startRun(args: {
  source: string
  deployTarget: DeployTarget
  dockerHubUser: string
  openPr: boolean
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

export async function fetchJenkinsfile(runId: string): Promise<string | null> {
  const res = await fetch(`/ui/api/jenkinsfile?runId=${encodeURIComponent(runId)}`)
  if (!res.ok) return null
  const body = (await res.json()) as { jenkinsfile?: string }
  return body.jenkinsfile ?? null
}

export function bundleFileName(result: unknown): string | null {
  const bundle = (result as { bundle?: unknown } | null)?.bundle
  if (typeof bundle !== 'string' || !bundle) return null
  return bundle.split(/[\\/]/).pop() ?? null
}

export function bundleUrl(fileName: string): string {
  return `/ui/api/bundles/${encodeURIComponent(fileName)}`
}

/** Derive the Docker Hub image reference the generated Jenkinsfile will push. */
export function dockerImageRef(source: string, user: string): string {
  const namespace = user.trim() || '<DOCKERHUB_USER>'
  const match = source.trim().match(/\/([^/]+?)(?:\.git)?\/?$/)
  const repo = match?.[1]?.toLowerCase().replace(/[^a-z0-9._-]/g, '-') || '<repo>'
  return `${namespace}/${repo}:<BUILD_NUMBER>`
}
