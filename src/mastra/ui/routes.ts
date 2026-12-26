import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { registerApiRoute } from '@mastra/core/server'
import { projectRoot } from '../mcp/client.ts'

const execFileAsync = promisify(execFile)

type AnyRun = {
  runId: string
  resume: (args: { step: unknown; resumeData: unknown }) => Promise<unknown>
}

type Job = {
  run: AnyRun
  state: 'running' | 'suspended' | 'done' | 'failed'
  step?: unknown
  suspendPayload?: unknown
  result?: unknown
  error?: string
  startedAt: string
  source: string
  deployTarget: string
  dockerHubUser: string
}

const jobs = new Map<string, Job>()

type AuditLine = { at?: string; sessionId?: string; stage?: string; status?: string; detail?: string }

/** Recent audit events since the run started — powers the live agent stepper. */
async function auditEventsSince(startedAt: string): Promise<AuditLine[]> {
  const file = path.resolve('.mastra', 'audit.jsonl')
  const text = await readFile(file, 'utf8').catch(() => '')
  const events: AuditLine[] = []
  for (const line of text.trim().split('\n').slice(-300)) {
    try {
      const parsed = JSON.parse(line) as AuditLine
      if (parsed.at && parsed.at >= startedAt) events.push(parsed)
    } catch {
      // ignore malformed lines
    }
  }
  return events
}

function bundleNameFromResult(result: unknown): string | null {
  const bundle = (result as { bundle?: unknown } | null)?.bundle
  if (typeof bundle !== 'string' || !bundle) return null
  return bundle.split(/[\\/]/).pop() ?? null
}

function track(run: AnyRun, promise: Promise<unknown>, job: Job): void {
  promise
    .then((result) => {
      const r = result as {
        status: string
        result?: unknown
        suspendPayload?: unknown
        suspended?: unknown[]
        error?: { message?: string }
      }
      if (r.status === 'suspended') {
        job.state = 'suspended'
        job.step = Array.isArray(r.suspended) ? r.suspended[0] : undefined
        job.suspendPayload = r.suspendPayload
      } else if (r.status === 'failed') {
        job.state = 'failed'
        job.error = String(r.error?.message ?? 'workflow failed').slice(0, 400)
      } else {
        job.state = 'done'
        job.result = r.result ?? null
      }
    })
    .catch((error: unknown) => {
      job.state = 'failed'
      job.error = String(error).replace(/\s+/g, ' ').slice(0, 400)
    })
  void run
}

/**
 * Built React frontend (frontend/ -> frontend/dist via `npm run build:frontend`,
 * chained into `npm run build` and the Dockerfile).
 */
const frontendDist = path.join(projectRoot, 'frontend', 'dist')

const ASSET_TYPES: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
}

export const uiAssetRoute = registerApiRoute('/ui/assets/:file', {
  method: 'GET',
  handler: async (c) => {
    const file = c.req.param('file')
    // Single path segment only — no traversal outside dist/assets.
    if (!/^[a-zA-Z0-9._-]+$/.test(file)) return c.json({ error: 'invalid asset name' }, 400)
    const assetPath = path.join(frontendDist, 'assets', file)
    const info = await stat(assetPath).catch(() => null)
    if (!info?.isFile()) return c.json({ error: 'asset not found' }, 404)
    c.header('content-type', ASSET_TYPES[path.extname(file)] ?? 'application/octet-stream')
    // Vite asset filenames are content-hashed — safe to cache forever.
    c.header('cache-control', 'public, max-age=31536000, immutable')
    return c.body(await readFile(assetPath))
  },
})

export const uiPageRoute = registerApiRoute('/ui', {
  method: 'GET',
  handler: async (c) => {
    const indexPath = path.join(frontendDist, 'index.html')
    const info = await stat(indexPath).catch(() => null)
    if (info?.isFile()) return c.html(await readFile(indexPath, 'utf8'))
    return c.text('React UI not built yet — run `npm run build:frontend` (or `npm run build`).', 404)
  },
})

export const uiRunRoute = registerApiRoute('/ui/api/run', {
  method: 'POST',
  handler: async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      source?: string
      openPr?: boolean
      deployAws?: boolean
      deployTarget?: 'ec2' | 'local-cloudflare' | 'both' | 'none'
      dockerHubUser?: string
    }
    if (!body.source) return c.json({ error: 'source is required' }, 400)

    const mastra = c.get('mastra')
    const workflow = mastra.getWorkflow('repoToProductionWorkflow')
    const run = await workflow.createRun()
    const deployTarget = body.deployTarget ?? (body.deployAws ? 'ec2' : 'none')
    const job: Job = {
      run: run as unknown as AnyRun,
      state: 'running',
      startedAt: new Date().toISOString(),
      source: body.source,
      deployTarget,
      dockerHubUser: (body.dockerHubUser ?? '').trim(),
    }
    jobs.set(run.runId, job)
    track(job.run, run.start({
      inputData: {
        source: body.source,
        openPr: !!body.openPr,
        deployAws: deployTarget === 'ec2' || deployTarget === 'both',
      },
    }), job)

    return c.json({ status: 'running', runId: run.runId }, 202)
  },
})

export const uiStatusRoute = registerApiRoute('/ui/api/status', {
  method: 'GET',
  handler: async (c) => {
    const runId = c.req.query('runId')
    const job = runId ? jobs.get(runId) : undefined
    if (!job) return c.json({ error: 'run not found' }, 404)
    return c.json({
      runId,
      state: job.state,
      suspendPayload: job.state === 'suspended' ? job.suspendPayload : undefined,
      result: job.state === 'done' ? job.result : undefined,
      error: job.state === 'failed' ? job.error : undefined,
      meta: {
        source: job.source,
        deployTarget: job.deployTarget,
        dockerHubUser: job.dockerHubUser,
      },
      events: await auditEventsSince(job.startedAt),
    })
  },
})

export const uiApproveRoute = registerApiRoute('/ui/api/approve', {
  method: 'POST',
  handler: async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { runId?: string; approved?: boolean }
    const job = body.runId ? jobs.get(body.runId) : undefined
    if (!job || job.state !== 'suspended') {
      return c.json({ error: 'run is not awaiting approval' }, 409)
    }

    job.state = 'running'
    track(
      job.run,
      job.run.resume({
        step: job.step,
        resumeData: { approved: !!body.approved, note: 'Approved from OpenAgentOps UI' },
      }),
      job,
    )
    return c.json({ status: 'running', runId: body.runId }, 202)
  },
})

/** Preview the Jenkinsfile generated inside the run's production bundle. */
export const uiJenkinsfileRoute = registerApiRoute('/ui/api/jenkinsfile', {
  method: 'GET',
  handler: async (c) => {
    const runId = c.req.query('runId')
    const job = runId ? jobs.get(runId) : undefined
    if (!job) return c.json({ error: 'run not found' }, 404)
    const file = bundleNameFromResult(job.result)
    if (!file || !/^[a-z0-9-]+\.tar\.gz$/i.test(file)) {
      return c.json({ error: 'bundle not available yet' }, 404)
    }
    try {
      const { stdout } = await execFileAsync(
        'tar',
        ['-xOzf', path.join(projectRoot, '.data', 'bundles', file), './Jenkinsfile'],
        { timeout: 30_000, maxBuffer: 2_000_000, windowsHide: true },
      )
      return c.json({ file, jenkinsfile: stdout })
    } catch {
      return c.json({ error: 'Jenkinsfile not found in bundle' }, 404)
    }
  },
})

export const uiBundleRoute = registerApiRoute('/ui/api/bundles/:file', {
  method: 'GET',
  handler: async (c) => {
    const file = c.req.param('file')
    if (!/^[a-z0-9-]+\.tar\.gz$/i.test(file)) return c.json({ error: 'invalid bundle name' }, 400)
    const bundlePath = path.join(projectRoot, '.data', 'bundles', file)
    const info = await stat(bundlePath).catch(() => null)
    if (!info) return c.json({ error: 'bundle not found' }, 404)
    const data = await readFile(bundlePath)
    c.header('content-type', 'application/gzip')
    c.header('content-disposition', `attachment; filename="${file}"`)
    return c.body(data)
  },
})
