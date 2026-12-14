import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'

const execFileAsync = promisify(execFile)

export type DeployTarget = {
  host: string
  user: string
  keyPath: string
  remoteDir: string
}

/**
 * Deployment target from environment. All optional locally — when unset the
 * deploy tool reports exactly what's missing instead of failing obscurely.
 */
export function deployTargetFromEnv(serviceName: string): DeployTarget | { missing: string } {
  const host = process.env.AWS_DEPLOY_HOST
  if (!host) return { missing: 'AWS_DEPLOY_HOST is not set — provision infra (infra/aws) and set the instance public IP/hostname.' }
  const keyPath = process.env.AWS_SSH_KEY ?? ''
  if (!keyPath) return { missing: 'AWS_SSH_KEY is not set — point it at the EC2 key-pair private key (.pem).' }
  const safeService = serviceName.replace(/[^a-z0-9-_]/g, '-')
  const user = process.env.AWS_DEPLOY_USER ?? 'ec2-user'
  return {
    host,
    user,
    keyPath,
    // ec2-user owns its home dir; /opt needs sudo, so default under /home/<user>
    remoteDir: process.env.AWS_DEPLOY_DIR ?? `/home/${user}/${safeService}`,
  }
}

export type AwsDeployResult = {
  deployed: boolean
  host: string
  remoteDir: string
  httpStatus: number
  reason: string
}

/**
 * Deploy a production bundle tar.gz to an EC2 host over SSH and start it with
 * Docker Compose. All local commands use fixed argument lists; the remote
 * shell string is built only from strictly-sanitized values.
 */
export async function deployBundleAws(
  bundlePath: string,
  serviceName: string,
  appPort: number,
  sessionId: string,
): Promise<AwsDeployResult> {
  const target = deployTargetFromEnv(serviceName)
  if ('missing' in target) {
    return { deployed: false, host: '', remoteDir: '', httpStatus: 0, reason: target.missing }
  }

  const bundleInfo = await stat(bundlePath).catch(() => null)
  if (!bundleInfo) {
    return { deployed: false, host: target.host, remoteDir: target.remoteDir, httpStatus: 0, reason: `Bundle not found: ${bundlePath}` }
  }
  const keyInfo = await stat(target.keyPath).catch(() => null)
  if (!keyInfo) {
    return { deployed: false, host: target.host, remoteDir: target.remoteDir, httpStatus: 0, reason: `SSH key not found at ${target.keyPath}` }
  }

  const remoteBundle = `/tmp/${sessionId}-production.tar.gz`
  const sshBase = ['-i', target.keyPath, '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=15']
  const dest = `${target.user}@${target.host}`

  try {
    await execFileAsync('scp', [...sshBase, bundlePath, `${dest}:${remoteBundle}`], {
      timeout: 300_000,
      windowsHide: true,
    })

    const remoteCmd = [
      `mkdir -p ${target.remoteDir}`,
      `tar -xzf ${remoteBundle} -C ${target.remoteDir}`,
      `cd ${target.remoteDir}`,
      'docker compose -f docker-compose.prod.yml -f docker-compose.override.yml up -d --build',
      'sleep 3',
      `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:${appPort}/`,
    ].join(' && ')

    const { stdout } = await execFileAsync('ssh', [...sshBase, dest, remoteCmd], {
      timeout: 900_000,
      windowsHide: true,
      maxBuffer: 4_000_000,
    })
    const httpStatus = Number.parseInt(stdout.trim().slice(-3), 10) || 0
    return {
      deployed: httpStatus >= 200 && httpStatus < 500,
      host: target.host,
      remoteDir: target.remoteDir,
      httpStatus,
      reason: httpStatus > 0 ? `Remote health check returned HTTP ${httpStatus}` : 'Deploy commands ran but no HTTP response — check docker compose logs on the instance.',
    }
  } catch (error) {
    const e = error as { stderr?: string; message?: string }
    const detail = (e.stderr ?? '').replace(/\s+/g, ' ').slice(-240) || String(e.message ?? error).replace(/\s+/g, ' ').slice(0, 240)
    return {
      deployed: false,
      host: target.host,
      remoteDir: target.remoteDir,
      httpStatus: 0,
      reason: `Deploy failed: ${detail}`,
    }
  }
}

export type AwsStatus = {
  cliAvailable: boolean
  authenticated: boolean
  accountMasked: string
  region: string
}

/** Read-only AWS identity check via the local AWS CLI profile. */
export async function awsStatus(): Promise<AwsStatus> {
  const region = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'us-east-1'
  try {
    const { stdout } = await execFileAsync('aws', ['sts', 'get-caller-identity', '--output', 'json'], {
      timeout: 30_000,
      windowsHide: true,
    })
    const identity = JSON.parse(stdout) as { Account?: string }
    const account = identity.Account ?? ''
    return {
      cliAvailable: true,
      authenticated: Boolean(account),
      accountMasked: account ? `…${account.slice(-4)}` : '',
      region,
    }
  } catch {
    return { cliAvailable: false, authenticated: false, accountMasked: '', region }
  }
}

// --- MCP tool wrappers -----------------------------------------------------

export const deployAwsTool = createTool({
  id: 'deploy-aws',
  description: 'Deploy a production bundle tar.gz to EC2 over SSH and start it with Docker Compose. Requires AWS_DEPLOY_HOST and AWS_SSH_KEY env vars.',
  inputSchema: z.object({
    bundlePath: z.string(),
    serviceName: z.string(),
    appPort: z.number(),
    sessionId: z.string(),
  }),
  outputSchema: z.object({
    deployed: z.boolean(), host: z.string(), remoteDir: z.string(), httpStatus: z.number(), reason: z.string(),
  }),
  execute: async ({ bundlePath, serviceName, appPort, sessionId }) =>
    deployBundleAws(bundlePath, serviceName, appPort, sessionId),
})

export const awsStatusTool = createTool({
  id: 'aws-status',
  description: 'Check local AWS CLI presence and identity (account masked). Read-only.',
  inputSchema: z.object({}),
  outputSchema: z.object({
    cliAvailable: z.boolean(), authenticated: z.boolean(), accountMasked: z.string(), region: z.string(),
  }),
  execute: async () => awsStatus(),
})
