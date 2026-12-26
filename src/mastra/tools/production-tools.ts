import { execFile } from 'node:child_process'
import { cp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { projectRoot } from '../mcp/client.ts'

const execFileAsync = promisify(execFile)

const IGNORED_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', 'vendor', '.venv', '__pycache__', 'target', '.next',
])

function sanitizeName(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned || 'app'
}

/**
 * Intake a project: clone a git URL (shallow) or copy a local directory.
 * Fixed argument lists only — no shell, URL validated before use.
 */
export async function intakeRepo(source: string, sessionId: string) {
  const workspace = path.join(projectRoot, '.data', 'workspaces', sessionId, 'repo')
  await mkdir(path.dirname(workspace), { recursive: true })

  const isUrl = /^(https:\/\/|http:\/\/|git@)/.test(source)
  // Bundled servers run with cwd=.mastra/output — resolve relative paths
  // against the project root as a fallback.
  const localCandidates = [source, path.join(projectRoot, source)]
  let resolvedLocal: string | null = null
  if (!isUrl) {
    for (const candidate of localCandidates) {
      const isDir = await stat(candidate).then((s) => s.isDirectory()).catch(() => false)
      if (isDir) {
        resolvedLocal = path.resolve(candidate)
        break
      }
    }
  }

  if (resolvedLocal) {
    await cp(resolvedLocal, workspace, {
      recursive: true,
      filter: (src) => !IGNORED_DIRS.has(path.basename(src)),
    })
    return { workspace, repoName: sanitizeName(path.basename(resolvedLocal)), origin: 'local-copy' }
  }

  if (!isUrl) {
    throw new Error(`Source is neither a git URL nor a local directory: ${source}`)
  }

  // Support private GitHub repos when GITHUB_TOKEN is configured in the app
  // environment. Use -c http.extraHeader so the token is never embedded in
  // the clone URL, and redact it from any thrown error.
  const token = process.env.GITHUB_TOKEN?.trim()
  const args: string[] = []
  if (token && /github\.com/i.test(source)) {
    // GitHub's git HTTP endpoint expects Basic auth with x-access-token.
    const basic = Buffer.from(`x-access-token:${token}`).toString('base64')
    args.push('-c', `http.extraHeader=Authorization: Basic ${basic}`)
  }
  args.push('clone', '--depth', '1', source, workspace)
  try {
    await execFileAsync('git', args, { timeout: 180_000, windowsHide: true })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    throw new Error(token ? msg.replaceAll(token, '[redacted]') : msg)
  }
  const repoName = sanitizeName(source.replace(/\.git$/, '').split(/[/:]/).filter(Boolean).pop() ?? 'repo')
  return { workspace, repoName, origin: 'git-clone' }
}

export type StackAnalysis = {
  runtime: string
  framework: string
  entry: string
  port: number
  serviceName: string
  envVars: string[]
  signals: string[]
  hasDockerfile: boolean
  startCommand: string
}

async function listProjectFiles(root: string, depth = 0, out: string[] = []): Promise<string[]> {
  if (depth > 3 || out.length > 400) return out
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) await listProjectFiles(path.join(root, entry.name), depth + 1, out)
    } else {
      out.push(path.join(root, entry.name))
    }
  }
  return out
}

const ENV_PATTERNS = [
  /process\.env\.([A-Z_][A-Z0-9_]*)/g,
  /os\.(?:getenv|environ\.get)\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
  /environ\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]/g,
  /System\.getenv\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/g,
  /env::var\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/g,
  /getenv\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/g,
]

/** Deterministic stack detection from project files. No LLM involved. */
export async function detectStack(root: string): Promise<StackAnalysis> {
  const files = await listProjectFiles(root)
  const rel = files.map((f) => path.relative(root, f).replace(/\\/g, '/'))
  const has = (name: string) => rel.includes(name)
  const signals: string[] = []
  const readIf = async (name: string) =>
    has(name) ? readFile(path.join(root, name), 'utf8').catch(() => '') : ''

  let runtime = 'unknown'
  let framework = 'unknown'
  let entry = ''
  let port = 8080
  let startCommand = ''
  let serviceName = sanitizeName(path.basename(root))

  if (has('package.json')) {
    runtime = 'node'
    signals.push('package.json')
    try {
      const pkg = JSON.parse(await readIf('package.json')) as {
        name?: string
        scripts?: Record<string, string>
        dependencies?: Record<string, string>
      }
      if (pkg.name) serviceName = sanitizeName(pkg.name)
      const deps = pkg.dependencies ?? {}
      framework = deps.next ? 'nextjs' : deps.express ? 'express' : deps.fastify ? 'fastify' : deps.vite ? 'vite' : 'node'
      if (deps.express || deps.next || deps.fastify || deps.vite) signals.push(`dependency:${framework}`)
      startCommand = pkg.scripts?.start ?? ''
      entry = ['server.js', 'index.js', 'app.js', 'src/index.js', 'src/server.js'].find(has) ?? 'index.js'
      port = 3000
    } catch {
      entry = 'index.js'
      port = 3000
    }
  } else if (has('requirements.txt') || has('pyproject.toml') || has('setup.py')) {
    runtime = 'python'
    signals.push('requirements.txt')
    const reqs = (await readIf('requirements.txt')).toLowerCase()
    framework = reqs.includes('fastapi') ? 'fastapi' : reqs.includes('django') ? 'django' : reqs.includes('flask') ? 'flask' : 'python'
    entry = ['main.py', 'app.py', 'server.py', 'run.py'].find(has) ?? 'main.py'
    port = framework === 'flask' ? 5000 : 8000
  } else if (has('go.mod')) {
    runtime = 'go'
    signals.push('go.mod')
    entry = has('main.go') ? 'main.go' : 'cmd/server/main.go'
    port = 8080
  } else if (has('pom.xml') || has('build.gradle') || has('build.gradle.kts')) {
    runtime = 'java'
    signals.push(has('pom.xml') ? 'pom.xml' : 'build.gradle')
    entry = 'app.jar'
    port = 8080
  } else if (has('Cargo.toml')) {
    runtime = 'rust'
    signals.push('Cargo.toml')
    entry = 'src/main.rs'
    port = 8080
  } else if (has('Gemfile')) {
    runtime = 'ruby'
    signals.push('Gemfile')
    entry = has('config.ru') ? 'config.ru' : 'app.rb'
    port = 3000
  } else if (rel.some((f) => f.endsWith('.csproj') || f.endsWith('.sln'))) {
    runtime = 'dotnet'
    signals.push('*.csproj')
    entry = 'app.dll'
    port = 8080
  }

  // Port hints from code (PORT env default / listen calls), capped scan.
  const envVars = new Set<string>()
  let portHint: number | undefined
  for (const file of files.slice(0, 200)) {
    if (!/\.(js|ts|mjs|cjs|py|go|java|rb|rs|cs)$/.test(file)) continue
    const text = await readFile(file, 'utf8').catch(() => '')
    if (text.length > 256_000) continue
    for (const pattern of ENV_PATTERNS) {
      for (const match of text.matchAll(pattern)) envVars.add(match[1])
    }
    if (!portHint) {
      const m = text.match(/PORT[^0-9]{0,12}(\d{2,5})/) ?? text.match(/\.listen\(\s*(\d{2,5})/)
      if (m) portHint = Number(m[1])
    }
  }
  if (portHint && portHint > 0 && portHint < 65536) port = portHint
  if (envVars.has('PORT')) signals.push('uses:$PORT')

  return {
    runtime,
    framework,
    entry,
    port,
    serviceName,
    envVars: [...envVars].sort(),
    signals,
    hasDockerfile: has('Dockerfile'),
    startCommand,
  }
}

function dockerfileFor(a: StackAnalysis): string {
  const p = a.port
  switch (a.runtime) {
    case 'node': {
      const cmd = a.startCommand ? `CMD ["npm", "start"]` : `CMD ["node", "${a.entry.replace(/\\/g, '/')}"]`
      return `FROM node:22-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi && mkdir -p /app/node_modules

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY . .
EXPOSE ${p}
USER node
${cmd}
`
    }
    case 'python': {
      const cmd =
        a.framework === 'fastapi'
          ? `CMD ["uvicorn", "${a.entry.replace(/\.py$/, '')}:app", "--host", "0.0.0.0", "--port", "${p}"]`
          : `CMD ["python", "${a.entry}"]`
      return `FROM python:3.12-slim AS base
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY requirements*.txt ./
RUN if [ -f requirements.txt ]; then pip install --no-cache-dir -r requirements.txt; fi
COPY . .
EXPOSE ${p}
${cmd}
`
    }
    case 'go':
      return `FROM golang:1.22-alpine AS build
WORKDIR /src
COPY go.mod go.sum* ./
RUN go mod download || true
COPY . .
RUN CGO_ENABLED=0 go build -o /app/server ${a.entry.replace(/\\/g, '/').includes('/') ? './' + a.entry.replace(/\/main\.go$/, '') : '.'}

FROM alpine:3.20
COPY --from=build /app/server /app/server
EXPOSE ${p}
CMD ["/app/server"]
`
    case 'java':
      return `FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /src
COPY . .
RUN mvn -q -DskipTests package || ./mvnw -q -DskipTests package

FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
COPY --from=build /src/target/*.jar app.jar
EXPOSE ${p}
CMD ["java", "-jar", "app.jar"]
`
    case 'rust':
      return `FROM rust:1-slim AS build
WORKDIR /src
COPY . .
RUN cargo build --release

FROM debian:bookworm-slim
COPY --from=build /src/target/release/app /app/app
EXPOSE ${p}
CMD ["/app/app"]
`
    default:
      return `FROM alpine:3.20
WORKDIR /app
COPY . .
EXPOSE ${p}
# TODO(openagentops): unknown runtime "${a.runtime}" — set a real base image and CMD.
CMD ["sh", "-c", "echo TODO: configure start command"]
`
  }
}

function composeFor(a: StackAnalysis, dockerfileName: string): string {
  const envBlock = a.envVars.length
    ? `\n    environment:\n${a.envVars.map((v) => `      - ${v}=`).join('\n')}`
    : ''
  return `services:
  ${a.serviceName}:
    build:
      context: .
      dockerfile: ${dockerfileName}
    container_name: ${a.serviceName}
    ports:
      - "\${APP_PORT:-${a.port}}:${a.port}"
    restart: unless-stopped${envBlock}
    deploy:
      resources:
        limits:
          memory: 512M
        reservations:
          memory: 128M
`
}

/** Write production files into the workspace root (never overwrites existing ones). */
export async function generateProductionFiles(workspace: string, a: StackAnalysis) {
  const files: Array<{ path: string; description: string }> = []

  const dockerfileName = a.hasDockerfile ? 'Dockerfile.openagentops' : 'Dockerfile'
  const dockerfilePath = path.join(workspace, dockerfileName)
  await writeFile(dockerfilePath, dockerfileFor(a), 'utf8')
  files.push({ path: dockerfileName, description: `${a.runtime} multi-stage image (${a.framework})` })

  const composeName = 'docker-compose.prod.yml'
  if (!(await stat(path.join(workspace, composeName)).catch(() => null))) {
    await writeFile(path.join(workspace, composeName), composeFor(a, dockerfileName), 'utf8')
    files.push({ path: composeName, description: 'Production compose with limits + env placeholders' })
  }

  const ignorePath = path.join(workspace, '.dockerignore')
  if (!(await stat(ignorePath).catch(() => null))) {
    await writeFile(ignorePath, '.git\nnode_modules\n.data\n*.md\n.env\n', 'utf8')
    files.push({ path: '.dockerignore', description: 'Build-context exclusions' })
  }

  const envExamplePath = path.join(workspace, '.env.production.example')
  if (!(await stat(envExamplePath).catch(() => null))) {
    const body = a.envVars.length
      ? a.envVars.map((v) => `${v}=`).join('\n') + '\n'
      : '# No environment variables detected.\n'
    await writeFile(envExamplePath, body, 'utf8')
    files.push({ path: '.env.production.example', description: `${a.envVars.length} detected env vars (names only)` })
  }

  return { files, dockerfileName }
}

async function dockerAvailable(): Promise<boolean> {
  try {
    await execFileAsync('docker', ['info'], { timeout: 8000, windowsHide: true })
    return true
  } catch {
    return false
  }
}

export async function dockerBuild(workspace: string, dockerfileName: string, image: string) {
  if (!(await dockerAvailable())) {
    return { built: false, image, output: 'Docker daemon not running — start Docker Desktop to enable builds.', skipped: true }
  }
  try {
    const { stdout, stderr } = await execFileAsync(
      'docker',
      ['build', '--pull', '-f', dockerfileName, '-t', image, '.'],
      { cwd: workspace, timeout: 600_000, maxBuffer: 4_000_000, windowsHide: true },
    )
    return { built: true, image, output: `${stdout}\n${stderr}`.slice(-2000), skipped: false }
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message?: string }
    return { built: false, image, output: `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? error}`.slice(-2000), skipped: false }
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port'))))
    })
    server.on('error', reject)
  })
}

export async function smokeTest(image: string, appPort: number, sessionId: string) {
  if (!(await dockerAvailable())) {
    return { ran: false, passed: false, httpStatus: 0, output: 'Docker daemon not running — smoke test skipped.' }
  }
  const hostPort = await freePort()
  const name = `oao-${sessionId}`
  try {
    await execFileAsync('docker', ['run', '-d', '--name', name, '-p', `127.0.0.1:${hostPort}:${appPort}`, image], {
      timeout: 60_000,
      windowsHide: true,
    })
    for (let attempt = 0; attempt < 15; attempt++) {
      try {
        const res = await fetch(`http://127.0.0.1:${hostPort}/`, { signal: AbortSignal.timeout(3000) })
        const logs = await execFileAsync('docker', ['logs', '--tail', '20', name], { timeout: 10_000, windowsHide: true })
          .then((r) => r.stdout)
          .catch(() => '')
        return { ran: true, passed: true, httpStatus: res.status, output: `HTTP ${res.status} (any response = app up)\n${logs}`.slice(-1500) }
      } catch {
        await new Promise((r) => setTimeout(r, 2000))
      }
    }
    const logs = await execFileAsync('docker', ['logs', '--tail', '20', name], { timeout: 10_000, windowsHide: true })
      .then((r) => r.stdout + r.stderr)
      .catch(() => '')
    return { ran: true, passed: false, httpStatus: 0, output: `No HTTP response within 30s\n${logs}`.slice(-1500) }
  } finally {
    await execFileAsync('docker', ['rm', '-f', name], { timeout: 30_000, windowsHide: true }).catch(() => {})
  }
}

export async function createBundle(workspace: string, sessionId: string) {
  const bundlesDir = path.join(projectRoot, '.data', 'bundles')
  await mkdir(bundlesDir, { recursive: true })
  const bundle = path.join(bundlesDir, `${sessionId}-production.tar.gz`)
  await execFileAsync('tar', ['-czf', bundle, '--exclude=.git', '--exclude=node_modules', '-C', workspace, '.'], {
    timeout: 180_000,
    windowsHide: true,
  })
  const info = await stat(bundle)
  return { bundle, sizeBytes: info.size }
}

// --- MCP tool wrappers -----------------------------------------------------

export const cloneRepoTool = createTool({
  id: 'clone-repo',
  description: 'Clone a git URL (shallow) or copy a local project folder into an isolated workspace.',
  inputSchema: z.object({ source: z.string(), sessionId: z.string() }),
  outputSchema: z.object({ workspace: z.string(), repoName: z.string(), origin: z.string() }),
  execute: async ({ source, sessionId }) => intakeRepo(source, sessionId),
})

export const detectStackTool = createTool({
  id: 'detect-stack',
  description: 'Detect runtime, framework, entrypoint, port and env vars of a project folder.',
  inputSchema: z.object({ workspace: z.string() }),
  outputSchema: z.object({
    runtime: z.string(), framework: z.string(), entry: z.string(), port: z.number(),
    serviceName: z.string(), envVars: z.array(z.string()), signals: z.array(z.string()),
    hasDockerfile: z.boolean(), startCommand: z.string(),
  }),
  execute: async ({ workspace }) => detectStack(workspace),
})

export const generateProductionTool = createTool({
  id: 'generate-production',
  description: 'Generate production files (Dockerfile, compose, .dockerignore, env example) into a workspace.',
  inputSchema: z.object({
    workspace: z.string(),
    analysis: z.object({
      runtime: z.string(), framework: z.string(), entry: z.string(), port: z.number(),
      serviceName: z.string(), envVars: z.array(z.string()), signals: z.array(z.string()),
      hasDockerfile: z.boolean(), startCommand: z.string(),
    }),
  }),
  outputSchema: z.object({
    files: z.array(z.object({ path: z.string(), description: z.string() })),
    dockerfileName: z.string(),
  }),
  execute: async ({ workspace, analysis }) => generateProductionFiles(workspace, analysis),
})

export const dockerBuildTool = createTool({
  id: 'docker-build',
  description: 'Build a Docker image from a generated Dockerfile. Reports skipped when the daemon is down.',
  inputSchema: z.object({ workspace: z.string(), dockerfileName: z.string(), image: z.string() }),
  outputSchema: z.object({ built: z.boolean(), image: z.string(), output: z.string(), skipped: z.boolean() }),
  execute: async ({ workspace, dockerfileName, image }) => dockerBuild(workspace, dockerfileName, image),
})

export const smokeTestTool = createTool({
  id: 'smoke-test',
  description: 'Run a built image briefly and check it answers HTTP on its app port.',
  inputSchema: z.object({ image: z.string(), appPort: z.number(), sessionId: z.string() }),
  outputSchema: z.object({ ran: z.boolean(), passed: z.boolean(), httpStatus: z.number(), output: z.string() }),
  execute: async ({ image, appPort, sessionId }) => smokeTest(image, appPort, sessionId),
})

export const createBundleTool = createTool({
  id: 'create-bundle',
  description: 'Package the productionized workspace into a tar.gz bundle (excluding .git/node_modules).',
  inputSchema: z.object({ workspace: z.string(), sessionId: z.string() }),
  outputSchema: z.object({ bundle: z.string(), sizeBytes: z.number() }),
  execute: async ({ workspace, sessionId }) => createBundle(workspace, sessionId),
})
