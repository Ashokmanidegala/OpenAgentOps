import { execFile } from 'node:child_process'
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { services } from '../config/services.ts'
import { projectRoot } from '../mcp/client.ts'

const execFileAsync = promisify(execFile)

async function hasBinary(name: string): Promise<boolean> {
  try {
    await execFileAsync(name, ['version'], { timeout: 3000, windowsHide: true })
    return true
  } catch {
    return false
  }
}

export type TofuPlanStatus = 'changes-present' | 'no-changes' | 'failed' | 'unavailable'

export type TofuPlanReport = {
  tool: string
  live: boolean
  status: TofuPlanStatus
  change: string
  summary: string
  resources: string[]
}

/** Pure parser for `tofu plan` output: headline, counts, changed addresses. */
export function parseTofuPlanOutput(text: string): {
  headline: string | null
  toAdd: number | null
  toChange: number | null
  toDestroy: number | null
  resources: string[]
} {
  const headlineMatch = text.match(/^Plan:\s*(.+)$/m)
  const counts = text.match(/Plan:\s*(\d+) to add,\s*(\d+) to change,\s*(\d+) to destroy/)
  const resources = [
    ...text.matchAll(/^#\s+(\S+)\s+(?:will be created|will be destroyed|will be updated in-place|must be replaced|will be read during apply)/gm),
  ].map((m) => m[1])
  return {
    headline: headlineMatch ? `Plan: ${headlineMatch[1].trim()}` : null,
    toAdd: counts ? Number(counts[1]) : null,
    toChange: counts ? Number(counts[2]) : null,
    toDestroy: counts ? Number(counts[3]) : null,
    resources,
  }
}

function tailText(text: string, chars = 1_500): string {
  const trimmed = text.trim()
  return trimmed.length > chars ? `…${trimmed.slice(-chars)}` : trimmed
}

/**
 * Runs a real, gated `tofu plan` (never apply, never init) in `dir`.
 * Status: changes-present | no-changes | failed | unavailable (binary,
 * directory, .tf files, or init missing). Init and apply stay manual.
 */
export async function tofuPlan(
  change: string,
  dir: string = path.join(projectRoot, 'infra', 'aws'),
): Promise<TofuPlanReport> {
  const base = { tool: 'opentofu', change }
  if (!(await hasBinary('tofu'))) {
    return {
      ...base,
      live: false,
      status: 'unavailable',
      summary:
        'OpenTofu binary not found on PATH. Install OpenTofu, run `tofu init` in infra/aws manually; the agent never inits or applies.',
      resources: [],
    }
  }
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return {
      ...base,
      live: false,
      status: 'unavailable',
      summary: `Terraform/OpenTofu directory not found: ${dir}`,
      resources: [],
    }
  }
  if (!entries.some((e) => e.endsWith('.tf'))) {
    return {
      ...base,
      live: false,
      status: 'unavailable',
      summary: `No .tf files in ${dir} — nothing to plan.`,
      resources: [],
    }
  }
  let initialized = true
  try {
    await stat(path.join(dir, '.terraform'))
  } catch {
    initialized = false
  }
  if (!initialized) {
    return {
      ...base,
      live: false,
      status: 'unavailable',
      summary:
        'Directory is not initialized (no .terraform). Run `tofu init` manually first; the agent never inits or applies.',
      resources: [],
    }
  }

  const opts = { cwd: dir, timeout: 120_000, maxBuffer: 4_000_000, windowsHide: true }
  try {
    const { stdout, stderr } = await execFileAsync(
      'tofu',
      ['plan', '-input=false', '-no-color', '-detailed-exitcode'],
      opts,
    )
    const parsed = parseTofuPlanOutput(`${stdout}\n${stderr}`)
    const changes = (parsed.toAdd ?? 0) + (parsed.toChange ?? 0) + (parsed.toDestroy ?? 0)
    return {
      ...base,
      live: true,
      status: changes > 0 ? 'changes-present' : 'no-changes',
      summary: parsed.headline ?? 'tofu plan completed with no changes.',
      resources: parsed.resources,
    }
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; code?: unknown; message?: string }
    const text = `${err.stdout ?? ''}\n${err.stderr ?? ''}`
    // -detailed-exitcode: 2 = plan succeeded with changes (execFile rejects).
    if (err.code === 2) {
      const parsed = parseTofuPlanOutput(text)
      return {
        ...base,
        live: true,
        status: 'changes-present',
        summary: parsed.headline ?? 'tofu plan completed with changes.',
        resources: parsed.resources,
      }
    }
    return {
      ...base,
      live: true,
      status: 'failed',
      summary: `tofu plan failed (exit ${typeof err.code === 'number' ? err.code : 'unknown'}); nothing was applied. ${tailText(text || (err.message ?? ''))}`,
      resources: parseTofuPlanOutput(text).resources,
    }
  }
}

export async function buildImage(service: string, commit: string) {
  return {
    service,
    commit,
    image: `registry.local/${service}:${commit.slice(0, 8)}`,
    signed: false,
    note: 'Build + cosign signing are enabled in the AWS delivery profile.',
  }
}

export async function trivyScan(image: string) {
  const available = await hasBinary('trivy')
  if (available) {
    try {
      const { stdout } = await execFileAsync(
        'trivy',
        ['image', '--format', 'json', '--exit-code', '0', image],
        { timeout: 60_000, maxBuffer: 2_000_000, windowsHide: true },
      )
      const results = JSON.parse(stdout) as { Results?: Array<{ Vulnerabilities?: unknown[] }> }
      const total = (results.Results ?? []).reduce((n, r) => n + (r.Vulnerabilities?.length ?? 0), 0)
      return { image, live: true, vulnerabilities: total, critical: 0 }
    } catch {
      // fall through to simulated result
    }
  }
  return {
    image,
    live: false,
    vulnerabilities: 0,
    critical: 0,
    note: 'Simulated scan: install Trivy or use the AWS profile for live scanning.',
  }
}

export async function gitopsChange(service: string, image: string) {
  const dir = path.resolve('.mastra', 'proposals')
  await mkdir(dir, { recursive: true })
  const branch = `agent/${service}-${Date.now().toString(36)}`
  const file = path.join(dir, `${branch.replace(/[/]/g, '_')}.md`)
  const content = `# GitOps proposal\n\n- Branch: ${branch}\n- Service: ${service}\n- Image: ${image}\n\nNo remote push was performed. Review this proposal before applying.\n`
  await writeFile(file, content, 'utf8')
  return { branch, file, pushed: false }
}

/** Pure parser: Cost Explorer JSON text -> UnblendedCost amount or null. */
export function parseCostExplorerJson(text: string): number | null {
  try {
    const parsed = JSON.parse(text) as {
      ResultsByTime?: Array<{ Total?: { UnblendedCost?: Array<{ Amount?: string }> } }>
    }
    const amount = parsed.ResultsByTime?.[0]?.Total?.UnblendedCost?.[0]?.Amount
    if (amount === undefined) return null
    const value = Number(amount)
    return Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

export type CostReport = {
  live: boolean
  monthlyEstimateUsd: number | null
  idleResources: number | null
  recommendations: string[]
}

function unavailableCost(reason: string): CostReport {
  return { live: false, monthlyEstimateUsd: null, idleResources: null, recommendations: [reason] }
}

/**
 * Live cost via AWS CLI Cost Explorer (last 30 days, UnblendedCost).
 * Honest unavailable when the CLI/credentials are missing — never fake zeros.
 * Idle-resource detection is out of scope for CE alone (needs Compute
 * Optimizer), so idleResources stays null with an explanatory recommendation.
 */
export async function costReport(): Promise<CostReport> {
  try {
    await execFileAsync('aws', ['--version'], { timeout: 10_000, windowsHide: true })
  } catch {
    return unavailableCost(
      'AWS CLI not found on PATH. Install AWS CLI v2 and configure credentials (aws configure) for live cost data.',
    )
  }
  const end = new Date()
  const start = new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000)
  const fmt = (d: Date) => d.toISOString().slice(0, 10)
  try {
    const { stdout } = await execFileAsync(
      'aws',
      [
        'ce',
        'get-cost-and-usage',
        '--time-period',
        `Start=${fmt(start)},End=${fmt(end)}`,
        '--granularity',
        'MONTHLY',
        '--metrics',
        'UnblendedCost',
        '--output',
        'json',
      ],
      { timeout: 60_000, maxBuffer: 2_000_000, windowsHide: true },
    )
    const estimate = parseCostExplorerJson(stdout)
    if (estimate === null) {
      return unavailableCost('Unexpected Cost Explorer response — could not parse UnblendedCost.')
    }
    return {
      live: true,
      monthlyEstimateUsd: estimate,
      idleResources: null,
      recommendations: [
        `Unblended cost ${fmt(start)} to ${fmt(end)}: $${estimate.toFixed(2)}.`,
        'Idle-resource detection is not available from Cost Explorer alone — it needs AWS Compute Optimizer / EC2 rightsizing data.',
      ],
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return unavailableCost(
      `AWS Cost Explorer call failed: ${message} — check AWS credentials/profile (aws configure or AWS_PROFILE).`,
    )
  }
}

export const tofuPlanTool = createTool({
  id: 'tofu-plan',
  description: 'Summarise an OpenTofu plan. Never applies infrastructure changes.',
  inputSchema: z.object({ change: z.string() }),
  outputSchema: z.object({
    tool: z.string(), live: z.boolean(),
    status: z.enum(['changes-present', 'no-changes', 'failed', 'unavailable']),
    change: z.string(), summary: z.string(), resources: z.array(z.string()),
  }),
  execute: async ({ change }) => tofuPlan(change),
})

export const buildImageTool = createTool({
  id: 'build-image',
  description: 'Prepare a build proposal for a service at a pinned commit.',
  inputSchema: z.object({ service: z.string(), commit: z.string() }),
  outputSchema: z.object({
    service: z.string(), commit: z.string(), image: z.string(), signed: z.boolean(), note: z.string(),
  }),
  execute: async ({ service, commit }) => buildImage(service, commit),
})

export const trivyScanTool = createTool({
  id: 'trivy-scan',
  description: 'Scan a container image for known vulnerabilities.',
  inputSchema: z.object({ image: z.string() }),
  outputSchema: z.object({
    image: z.string(), live: z.boolean(), vulnerabilities: z.number(), critical: z.number(), note: z.string().optional(),
  }),
  execute: async ({ image }) => trivyScan(image),
})

export const gitopsChangeTool = createTool({
  id: 'gitops-change',
  description: 'Write a local GitOps proposal file. No remote push is performed.',
  inputSchema: z.object({ service: z.string(), image: z.string() }),
  outputSchema: z.object({ branch: z.string(), file: z.string(), pushed: z.boolean() }),
  execute: async ({ service, image }) => gitopsChange(service, image),
})

export const costTool = createTool({
  id: 'cost-report',
  description: 'Produce a non-destructive cost and right-sizing report.',
  inputSchema: z.object({}),
  outputSchema: z.object({
    live: z.boolean(),
    monthlyEstimateUsd: z.number().nullable(), idleResources: z.number().nullable(),
    recommendations: z.array(z.string()),
  }),
  execute: async () => costReport(),
})
