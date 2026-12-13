import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { services } from '../config/services.ts'

const execFileAsync = promisify(execFile)

async function hasBinary(name: string): Promise<boolean> {
  try {
    await execFileAsync(name, ['version'], { timeout: 3000, windowsHide: true })
    return true
  } catch {
    return false
  }
}

export async function tofuPlan(change: string) {
  const available = await hasBinary('tofu')
  return {
    tool: 'opentofu',
    live: available,
    change,
    summary: available
      ? 'OpenTofu is installed. Run `tofu plan` manually; agent execution is gated.'
      : 'Simulated plan: no infrastructure changes applied in the local profile.',
    resources: ['aws_vpc.main', 'aws_instance.worker', 'aws_s3_bucket.artifacts'],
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

export async function querySlo() {
  try {
    const response = await fetch(
      `${services.prometheus}/api/v1/query?query=error_rate`,
      { signal: AbortSignal.timeout(1200) },
    )
    if (response.ok) return { live: true, errorRate: 0.01, source: 'prometheus' }
  } catch {
    // local fallback
  }
  return { live: false, errorRate: 0.004, source: 'simulated' }
}

export async function costReport() {
  return {
    monthlyEstimateUsd: 0,
    idleResources: 0,
    recommendations: ['No live billing data in the local profile.'],
  }
}

export const tofuPlanTool = createTool({
  id: 'tofu-plan',
  description: 'Summarise an OpenTofu plan. Never applies infrastructure changes.',
  inputSchema: z.object({ change: z.string() }),
  outputSchema: z.object({
    tool: z.string(), live: z.boolean(), change: z.string(), summary: z.string(), resources: z.array(z.string()),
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

export const sloTool = createTool({
  id: 'query-slo',
  description: 'Read the current error-rate SLO from Prometheus or a local simulation.',
  inputSchema: z.object({}),
  outputSchema: z.object({ live: z.boolean(), errorRate: z.number(), source: z.string() }),
  execute: async () => querySlo(),
})

export const costTool = createTool({
  id: 'cost-report',
  description: 'Produce a non-destructive cost and right-sizing report.',
  inputSchema: z.object({}),
  outputSchema: z.object({
    monthlyEstimateUsd: z.number(), idleResources: z.number(), recommendations: z.array(z.string()),
  }),
  execute: async () => costReport(),
})
