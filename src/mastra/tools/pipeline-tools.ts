import { execFile, spawn } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { projectRoot } from '../mcp/client.ts'

const execFileAsync = promisify(execFile)

const IMAGE_RE = /^[a-z0-9][a-z0-9._/-]*:[a-zA-Z0-9._-]+$/i

export type PipelineResult = {
  ok: boolean
  action: string
  output: string
  note?: string
}

function tail(text: string, chars = 2_000): string {
  return text.length > chars ? `…${text.slice(-chars)}` : text
}

/** Push a validated image reference to Docker Hub (login if env creds exist). */
export async function dockerHubPush(image: string): Promise<PipelineResult> {
  if (!IMAGE_RE.test(image)) {
    return {
      ok: false,
      action: 'docker-hub-push',
      output: '',
      note: 'Invalid image reference — expected registry/namespace/name:tag.',
    }
  }
  const user = process.env.DOCKERHUB_USER
  const token = process.env.DOCKERHUB_TOKEN
  if (user && token) {
    await new Promise<void>((resolve, reject) => {
      const child = spawn('docker', ['login', '-u', user, '--password-stdin'], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let err = ''
      child.stderr?.on('data', (d: Buffer) => {
        err += d.toString()
      })
      child.on('error', reject)
      child.on('close', (code) =>
        code === 0 ? resolve() : reject(new Error(tail(err || `docker login exited ${code}`))),
      )
      child.stdin?.end(token)
    })
  }
  try {
    const { stdout, stderr } = await execFileAsync('docker', ['push', image], {
      timeout: 600_000,
      maxBuffer: 4_000_000,
      windowsHide: true,
    })
    return { ok: true, action: 'docker-hub-push', output: tail(`${stdout}\n${stderr}`) }
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message?: string }
    return {
      ok: false,
      action: 'docker-hub-push',
      output: tail(`${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`),
      note: 'Check Docker Hub credentials (DOCKERHUB_USER / DOCKERHUB_TOKEN or `docker login`) and that the image exists locally.',
    }
  }
}

async function runDeployScript(script: string, env: Record<string, string | undefined>): Promise<PipelineResult> {
  const scriptPath = path.join(projectRoot, 'scripts', script)
  const childEnv: NodeJS.ProcessEnv = { ...process.env }
  for (const [key, value] of Object.entries(env)) {
    if (value) childEnv[key] = value
  }
  try {
    const { stdout, stderr } = await execFileAsync('bash', [scriptPath], {
      timeout: 600_000,
      maxBuffer: 4_000_000,
      windowsHide: true,
      env: childEnv,
    })
    return { ok: true, action: script, output: tail(`${stdout}\n${stderr}`) }
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message?: string }
    return {
      ok: false,
      action: script,
      output: tail(`${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`),
      note: 'Requires bash, Docker, and the script env vars (EC2_HOST / EC2_USER / IMAGE_NAME / IMAGE_TAG or CLOUDFLARE_TUNNEL_TOKEN).',
    }
  }
}

/** Deploy the pushed image onto EC2 over SSH using scripts/deploy-ec2.sh. */
export async function deployEc2(args: {
  imageName: string
  imageTag?: string
  host?: string
  user?: string
}): Promise<PipelineResult> {
  return runDeployScript('deploy-ec2.sh', {
    IMAGE_NAME: args.imageName,
    IMAGE_TAG: args.imageTag ?? 'latest',
    EC2_HOST: args.host ?? process.env.EC2_HOST,
    EC2_USER: args.user ?? process.env.EC2_USER ?? 'ec2-user',
    DOCKERHUB_LOGIN: process.env.DOCKERHUB_USER,
    DOCKERHUB_TOKEN: process.env.DOCKERHUB_TOKEN,
  })
}

/** Run the image locally and expose it with Cloudflare Tunnel. */
export async function deployLocalCloudflare(args: {
  imageName: string
  imageTag?: string
  tunnelToken?: string
}): Promise<PipelineResult> {
  return runDeployScript('deploy-local-cloudflare.sh', {
    IMAGE_NAME: args.imageName,
    IMAGE_TAG: args.imageTag ?? 'latest',
    CLOUDFLARE_TUNNEL_TOKEN: args.tunnelToken ?? process.env.CLOUDFLARE_TUNNEL_TOKEN,
  })
}

export const dockerHubPushTool = createTool({
  id: 'docker-hub-push',
  description: 'Push a built Docker image to Docker Hub. Uses DOCKERHUB_USER/DOCKERHUB_TOKEN when set; no arbitrary commands.',
  inputSchema: z.object({ image: z.string().describe('registry/namespace/name:tag') }),
  outputSchema: z.object({ ok: z.boolean(), action: z.string(), output: z.string(), note: z.string().optional() }),
  execute: async ({ image }) => dockerHubPush(image),
})

export const deployEc2Tool = createTool({
  id: 'deploy-ec2',
  description: 'Deploy the Docker Hub image onto EC2 over SSH via scripts/deploy-ec2.sh.',
  inputSchema: z.object({
    imageName: z.string(),
    imageTag: z.string().optional(),
    host: z.string().optional(),
    user: z.string().optional(),
  }),
  outputSchema: z.object({ ok: z.boolean(), action: z.string(), output: z.string(), note: z.string().optional() }),
  execute: async (args) => deployEc2(args),
})

export const deployLocalCloudflareTool = createTool({
  id: 'deploy-local-cloudflare',
  description: 'Run the Docker Hub image locally and expose it via Cloudflare Tunnel (scripts/deploy-local-cloudflare.sh).',
  inputSchema: z.object({
    imageName: z.string(),
    imageTag: z.string().optional(),
    tunnelToken: z.string().optional(),
  }),
  outputSchema: z.object({ ok: z.boolean(), action: z.string(), output: z.string(), note: z.string().optional() }),
  execute: async (args) => deployLocalCloudflare(args),
})
