import { execFile } from 'node:child_process'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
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
  '.github/workflows/ci.yml',
  'argocd/application.yaml',
  'k8s/deployment.yaml',
  'k8s/service.yaml',
]

export function parseGithubSource(source: string): { owner: string; repo: string } | null {
  const match =
    source.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/) ??
    source.match(/^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/)
  if (!match) return null
  return { owner: match[1], repo: match[2] }
}

function imageRefFor(a: StackAnalysis, source: string): string {
  const gh = parseGithubSource(source)
  return gh ? `ghcr.io/${gh.owner}/${gh.repo}` : a.serviceName
}

async function pathExists(p: string): Promise<boolean> {
  return stat(p).then(() => true).catch(() => false)
}

/** Generate a GitHub Actions CI workflow (test → build → Trivy scan → GHCR push on main). */
export async function generateCi(workspace: string, a: StackAnalysis, source: string) {
  const imageRef = imageRefFor(a, source)
  const steps: string[] = [
    '      - uses: actions/checkout@v4',
  ]

  if (a.runtime === 'node') {
    steps.push('      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n          cache: npm')
    let testCmd = ''
    try {
      const pkg = JSON.parse(await readFile(path.join(workspace, 'package.json'), 'utf8')) as {
        scripts?: Record<string, string>
      }
      if (pkg.scripts?.test) testCmd = 'npm test'
    } catch {
      // no package.json — build-only pipeline
    }
    steps.push(`      - run: |\n          if [ -f package-lock.json ]; then npm ci; else npm install; fi`)
    if (testCmd) steps.push(`      - run: ${testCmd}`)
  } else if (a.runtime === 'python') {
    steps.push('      - uses: actions/setup-python@v5\n        with:\n          python-version: "3.12"')
    steps.push('      - run: pip install -r requirements.txt')
    if ((await pathExists(path.join(workspace, 'tests'))) || (await pathExists(path.join(workspace, 'pyproject.toml')))) {
      steps.push('      - run: pytest')
    }
  } else if (a.runtime === 'go') {
    steps.push('      - uses: actions/setup-go@v5\n        with:\n          go-version: "1.22"')
    steps.push('      - run: go test ./...')
  } else if (a.runtime === 'java') {
    steps.push('      - uses: actions/setup-java@v4\n        with:\n          distribution: temurin\n          java-version: "21"\n          cache: maven')
    steps.push('      - run: mvn -B test')
  }

  steps.push(
    `      - name: Build image\n        run: docker build --pull -t ${imageRef}:\${{ github.sha }} .`,
    `      - name: Scan image (fail on critical/high)\n        run: docker run --rm aquasec/trivy:latest image --exit-code 1 --severity CRITICAL,HIGH ${imageRef}:\${{ github.sha }}`,
    `      - name: Push to GHCR (main only)\n        if: github.event_name == 'push' && github.ref == 'refs/heads/main'\n        run: |\n          echo "\${{ secrets.GITHUB_TOKEN }}" | docker login ghcr.io -u \${{ github.actor }} --password-stdin\n          docker push ${imageRef}:\${{ github.sha }}`,
  )

  const yaml = `name: CI

on:
  push:
  pull_request:

jobs:
  build:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
    steps:
${steps.join('\n')}
`
  const target = path.join(workspace, '.github', 'workflows', 'ci.yml')
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, yaml, 'utf8')
  return { files: [{ path: '.github/workflows/ci.yml', description: 'GitHub Actions CI: test → build → Trivy scan → GHCR push' }] }
}

/** Generate ArgoCD Application + plain K8s manifests for the productionized app. */
export async function generateArgoCd(workspace: string, a: StackAnalysis, source: string) {
  const gh = parseGithubSource(source)
  const image = `${imageRefFor(a, source)}:latest`
  const repoUrl = source.startsWith('http') || source.startsWith('git@')
    ? source
    : 'https://github.com/<owner>/<repo>.git'

  const deployment = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${a.serviceName}
  labels:
    app: ${a.serviceName}
    managed-by: openagentops
spec:
  replicas: 2
  selector:
    matchLabels:
      app: ${a.serviceName}
  template:
    metadata:
      labels:
        app: ${a.serviceName}
    spec:
      containers:
        - name: ${a.serviceName}
          image: ${image}
          ports:
            - containerPort: ${a.port}
          resources:
            requests:
              cpu: 100m
              memory: 128Mi
            limits:
              cpu: 500m
              memory: 512Mi
          readinessProbe:
            httpGet:
              path: /
              port: ${a.port}
            initialDelaySeconds: 5
            periodSeconds: 10
          livenessProbe:
            httpGet:
              path: /
              port: ${a.port}
            initialDelaySeconds: 20
            periodSeconds: 30
`

  const service = `apiVersion: v1
kind: Service
metadata:
  name: ${a.serviceName}
  labels:
    app: ${a.serviceName}
spec:
  type: ClusterIP
  selector:
    app: ${a.serviceName}
  ports:
    - port: 80
      targetPort: ${a.port}
`

  const application = `apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: ${a.serviceName}
  namespace: argocd
spec:
  project: default
  source:
    repoURL: ${repoUrl}
    targetRevision: HEAD
    path: k8s
  destination:
    server: https://kubernetes.default.svc
    namespace: production
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
`

  const k8sDir = path.join(workspace, 'k8s')
  const argoDir = path.join(workspace, 'argocd')
  await mkdir(k8sDir, { recursive: true })
  await mkdir(argoDir, { recursive: true })
  await writeFile(path.join(k8sDir, 'deployment.yaml'), deployment, 'utf8')
  await writeFile(path.join(k8sDir, 'service.yaml'), service, 'utf8')
  await writeFile(path.join(argoDir, 'application.yaml'), application, 'utf8')

  return {
    files: [
      { path: 'k8s/deployment.yaml', description: 'Deployment with resources + probes' },
      { path: 'k8s/service.yaml', description: 'ClusterIP service' },
      { path: 'argocd/application.yaml', description: `ArgoCD Application (${gh ? `${gh.owner}/${gh.repo}` : 'placeholder repo URL'})` },
    ],
  }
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
  description: 'Generate a GitHub Actions CI workflow (test, build, Trivy scan, GHCR push) into a workspace.',
  inputSchema: z.object({ workspace: z.string(), analysis: analysisInput, source: z.string() }),
  outputSchema: filesOutput,
  execute: async ({ workspace, analysis, source }) => generateCi(workspace, analysis, source),
})

export const generateArgoCdTool = createTool({
  id: 'generate-argocd',
  description: 'Generate ArgoCD Application + Kubernetes Deployment/Service manifests for a productionized app.',
  inputSchema: z.object({ workspace: z.string(), analysis: analysisInput, source: z.string() }),
  outputSchema: filesOutput,
  execute: async ({ workspace, analysis, source }) => generateArgoCd(workspace, analysis, source),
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
