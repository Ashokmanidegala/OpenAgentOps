import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import type { StackAnalysis } from './production-tools.ts'

const execFileAsync = promisify(execFile)

export const GENERATED_PATHS = [
  'Dockerfile',
  'Dockerfile.openagentops',
  'docker-compose.prod.yml',
  'docker-compose.override.yml',
  '.dockerignore',
  '.env.production.example',
  'OBSERVABILITY.md',
  'SECURITY-FIXES.md',
  'PRODUCTION-READINESS.md',
  'Jenkinsfile',
]

export function parseGithubSource(source: string): { owner: string; repo: string } | null {
  const match =
    source.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/) ??
    source.match(/^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/)
  if (!match) return null
  return { owner: match[1], repo: match[2] }
}

function repoNameFor(a: StackAnalysis, source: string): string {
  const gh = parseGithubSource(source)
  const raw = gh?.repo ?? a.serviceName ?? 'app'
  return raw.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '') || 'app'
}

/** Generate a declarative Jenkinsfile (test → quality → package → Docker Hub push → deploy). */
export async function generateCi(workspace: string, a: StackAnalysis, source: string) {
  const repoName = repoNameFor(a, source)

  const testSteps = (() => {
    switch (a.runtime) {
      case 'node':
        return `                sh '''
                    if [ -f package-lock.json ]; then npm ci; else npm install; fi
                    if node -e "process.exit(require('./package.json').scripts?.evals ? 0 : 1)" 2>/dev/null; then
                        npm run evals
                    elif node -e "process.exit(require('./package.json').scripts?.test ? 0 : 1)" 2>/dev/null; then
                        npm test
                    else
                        echo 'No evals/test script detected; skipping unit tests'
                    fi
                '''`
      case 'python':
        return `                sh '''
                    if [ -f requirements.txt ]; then pip install -r requirements.txt; fi
                    if [ -d tests ] || [ -f pyproject.toml ]; then pytest; else echo 'No Python tests detected; skipping unit tests'; fi
                '''`
      case 'go':
        return `                sh 'go test ./...'`
      case 'java':
        return `                sh 'mvn -B test'`
      default:
        return `                sh 'echo "No unit test runner detected for this stack; skipping"'`
    }
  })()

  const qualitySteps = a.runtime === 'node'
    ? `                sh '''
                    if node -e "process.exit(require('./package.json').scripts?.check ? 0 : 1)" 2>/dev/null; then
                        npm run check
                    elif node -e "process.exit(require('./package.json').scripts?.lint ? 0 : 1)" 2>/dev/null; then
                        npm run lint
                    else
                        echo 'No check/lint script detected; skipping quality checks'
                    fi
                '''`
    : `                sh 'echo "No npm check/lint script for the ${a.runtime} stack; skipping quality checks"'`

  const jenkinsfile = `/*
 * Jenkins CI/CD for ${repoName}: test -> quality -> package -> Docker Hub -> deploy.
 * Credentials: dockerhub-creds (username + token), ec2-ssh-key (EC2 SSH private key).
 * Parameters: DOCKERHUB_USER, DEPLOY_TARGET (ec2|local-cloudflare|both|none), EC2_HOST, EC2_USER.
 */
pipeline {
    agent any

    parameters {
        choice(
            name: 'DEPLOY_TARGET',
            choices: ['ec2', 'local-cloudflare', 'both', 'none'],
            description: 'Where to deploy after the image is pushed to Docker Hub'
        )
        string(name: 'DOCKERHUB_USER', defaultValue: '', description: 'Docker Hub username / namespace')
        string(name: 'EC2_HOST', defaultValue: '', description: 'EC2 public IP or DNS (ec2 deploy only)')
        string(name: 'EC2_USER', defaultValue: 'ec2-user', description: 'EC2 SSH user')
    }

    triggers {
        pollSCM('H/5 * * * *')
    }

    options {
        timestamps()
        disableConcurrentBuilds()
    }

    environment {
        IMAGE_NAME = "\${params.DOCKERHUB_USER ?: env.DOCKERHUB_USER ?: '${repoName}'}/${repoName}"
    }

    stages {
        stage('Checkout') {
            steps {
                checkout scm
            }
        }

        stage('Unit tests') {
            steps {
${testSteps}
            }
        }

        stage('Quality checks') {
            steps {
${qualitySteps}
            }
        }

        stage('Package') {
            steps {
                sh "docker build -t \${IMAGE_NAME}:\${BUILD_NUMBER} ."
            }
        }

        stage('Push to Docker Hub') {
            steps {
                withCredentials([usernamePassword(
                    credentialsId: 'dockerhub-creds',
                    usernameVariable: 'DOCKERHUB_LOGIN',
                    passwordVariable: 'DOCKERHUB_TOKEN'
                )]) {
                    sh 'echo "$DOCKERHUB_TOKEN" | docker login -u $DOCKERHUB_LOGIN --password-stdin'
                    sh "docker push \${IMAGE_NAME}:\${BUILD_NUMBER}"
                    sh "docker push \${IMAGE_NAME}:latest"
                }
            }
        }

        stage('Deploy') {
            when {
                expression { params.DEPLOY_TARGET != 'none' }
            }
            steps {
                script {
                    if (params.DEPLOY_TARGET in ['ec2', 'both']) {
                        sshagent(['ec2-ssh-key']) {
                            sh """
                                if [ -f scripts/deploy-ec2.sh ]; then
                                    EC2_HOST='\${params.EC2_HOST ?: env.EC2_HOST}' EC2_USER='\${params.EC2_USER ?: env.EC2_USER ?: 'ec2-user'}' IMAGE_NAME='\${IMAGE_NAME}' IMAGE_TAG='\${BUILD_NUMBER}' bash scripts/deploy-ec2.sh
                                else
                                    echo 'scripts/deploy-ec2.sh not found; skipping EC2 deploy'
                                fi
                            """
                        }
                    }
                    if (params.DEPLOY_TARGET in ['local-cloudflare', 'both']) {
                        sh """
                            if [ -f scripts/deploy-local-cloudflare.sh ]; then
                                IMAGE_NAME='\${IMAGE_NAME}' IMAGE_TAG='\${BUILD_NUMBER}' bash scripts/deploy-local-cloudflare.sh
                            else
                                echo 'scripts/deploy-local-cloudflare.sh not found; skipping local deploy'
                            fi
                        """
                    }
                }
            }
        }
    }

    post {
        always {
            sh 'docker logout || true'
        }
    }
}
`
  const target = path.join(workspace, 'Jenkinsfile')
  await mkdir(workspace, { recursive: true })
  await writeFile(target, jenkinsfile, 'utf8')
  return { files: [{ path: 'Jenkinsfile', description: 'Jenkins pipeline: test → quality → package → Docker Hub push → deploy' }] }
}

export type PushPrResult = { pushed: boolean; prUrl: string; reason: string }

/**
 * Commit generated production files to a feature branch, push it, and open a
 * PR via the GitHub API. Degrades to bundle-only with a clear reason when
 * the source is not a GitHub URL, no token is set, or git ops fail.
 * Never pushes to the default branch.
 */
export async function pushPr(
  workspace: string,
  opts: { source: string; sessionId: string; title: string; body: string },
): Promise<PushPrResult> {
  const gh = parseGithubSource(opts.source)
  if (!gh) {
    return { pushed: false, prUrl: '', reason: 'Source is not a GitHub repo URL — PR delivery requires a GitHub source. Bundle-only delivery used.' }
  }
  const token = process.env.GITHUB_TOKEN
  if (!token) {
    return { pushed: false, prUrl: '', reason: 'GITHUB_TOKEN not set — bundle-only delivery. Add a token to .env to enable PRs.' }
  }
  try {
    await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: workspace, timeout: 15_000, windowsHide: true })
  } catch {
    return { pushed: false, prUrl: '', reason: 'Workspace has no .git directory (local copy intake) — cannot push a PR.' }
  }

  const branch = `openagentops/production-${opts.sessionId}`
  const git = (args: string[], timeout = 120_000) =>
    execFileAsync('git', args, { cwd: workspace, timeout, windowsHide: true, maxBuffer: 4_000_000 })

  try {
    await git(['checkout', '-B', branch])
    await git(['add', '--', ...GENERATED_PATHS])
    await git(['commit', '-m', opts.title])

    let base = 'main'
    try {
      const { stdout } = await execFileAsync('git', ['ls-remote', '--symref', 'origin', 'HEAD'], {
        cwd: workspace,
        timeout: 60_000,
        windowsHide: true,
      })
      const match = stdout.match(/ref:\s+refs\/heads\/(\S+)/)
      if (match) base = match[1]
    } catch {
      // fall back to main
    }

    await git(['-c', `http.extraHeader=Authorization: Bearer ${token}`, 'push', 'origin', branch])

    const response = await fetch(`https://api.github.com/repos/${gh.owner}/${gh.repo}/pulls`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ title: opts.title, head: branch, base, body: opts.body }),
      signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      return { pushed: true, prUrl: '', reason: `Branch ${branch} pushed, but PR creation failed: HTTP ${response.status} ${text.slice(0, 200)}` }
    }
    const created = (await response.json()) as { html_url?: string }
    return { pushed: true, prUrl: created.html_url ?? '', reason: `PR opened from ${branch} into ${base}` }
  } catch (error) {
    return { pushed: false, prUrl: '', reason: `Git push failed: ${String(error).replace(/\s+/g, ' ').slice(0, 200)}` }
  }
}

// --- MCP tool wrappers -----------------------------------------------------

const analysisInput = z.object({
  runtime: z.string(), framework: z.string(), entry: z.string(), port: z.number(),
  serviceName: z.string(), envVars: z.array(z.string()), signals: z.array(z.string()),
  hasDockerfile: z.boolean(), startCommand: z.string(),
})
const filesOutput = z.object({
  files: z.array(z.object({ path: z.string(), description: z.string() })),
})

export const generateCiTool = createTool({
  id: 'generate-ci',
  description: 'Generate a declarative Jenkins pipeline (test, quality, package, Docker Hub push, deploy) into a workspace.',
  inputSchema: z.object({ workspace: z.string(), analysis: analysisInput, source: z.string() }),
  outputSchema: filesOutput,
  execute: async ({ workspace, analysis, source }) => generateCi(workspace, analysis, source),
})

export const pushPrTool = createTool({
  id: 'push-pr',
  description: 'Commit generated production files to a feature branch, push it, and open a GitHub PR. Requires GITHUB_TOKEN. Never pushes to the default branch.',
  inputSchema: z.object({
    workspace: z.string(), source: z.string(), sessionId: z.string(), title: z.string(), body: z.string(),
  }),
  outputSchema: z.object({ pushed: z.boolean(), prUrl: z.string(), reason: z.string() }),
  execute: async ({ workspace, source, sessionId, title, body }) =>
    pushPr(workspace, { source, sessionId, title, body }),
})
