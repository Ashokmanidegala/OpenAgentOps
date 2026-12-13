import { execFile } from 'node:child_process'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { projectRoot } from '../mcp/client.ts'
import type { StackAnalysis } from './production-tools.ts'

const execFileAsync = promisify(execFile)

export type CveFinding = {
  pkg: string
  id: string
  severity: string
  fixedVersion: string
  title: string
}

export type ImageScan = {
  available: boolean
  source: string
  image: string
  total: number
  critical: number
  high: number
  findings: CveFinding[]
}

type TrivyReport = {
  Results?: Array<{
    Vulnerabilities?: Array<{
      PkgName?: string
      VulnerabilityID?: string
      Severity?: string
      FixedVersion?: string
      Title?: string
    }>
  }>
}

function summarizeTrivy(report: TrivyReport, image: string, source: string): ImageScan {
  const findings: CveFinding[] = []
  let critical = 0
  let high = 0
  for (const result of report.Results ?? []) {
    for (const vuln of result.Vulnerabilities ?? []) {
      const severity = (vuln.Severity ?? 'UNKNOWN').toUpperCase()
      if (severity === 'CRITICAL') critical += 1
      if (severity === 'HIGH') high += 1
      findings.push({
        pkg: vuln.PkgName ?? 'unknown',
        id: vuln.VulnerabilityID ?? 'unknown',
        severity,
        fixedVersion: vuln.FixedVersion ?? '',
        title: vuln.Title ?? '',
      })
    }
  }
  findings.sort((a, b) => {
    const rank = (s: string) => (s === 'CRITICAL' ? 0 : s === 'HIGH' ? 1 : s === 'MEDIUM' ? 2 : 3)
    return rank(a.severity) - rank(b.severity)
  })
  return { available: true, source, image, total: findings.length, critical, high, findings: findings.slice(0, 50) }
}

/**
 * Live CVE scan of a built image. Tries a local `trivy` binary first, then
 * the official trivy Docker image against a `docker save` tarball.
 */
export async function trivyScanImage(image: string, sessionId: string): Promise<ImageScan> {
  try {
    const { stdout } = await execFileAsync(
      'trivy',
      ['image', '--format', 'json', '--exit-code', '0', '--timeout', '30m', image],
      {
        timeout: 1_800_000,
        maxBuffer: 16_000_000,
        windowsHide: true,
      },
    )
    return summarizeTrivy(JSON.parse(stdout) as TrivyReport, image, 'trivy-binary')
  } catch {
    // fall through to docker-based scan
  }

  try {
    const scanDir = path.join(projectRoot, '.data', 'trivy', sessionId)
    const cacheDir = path.join(projectRoot, '.data', 'trivy-cache')
    await mkdir(scanDir, { recursive: true })
    await mkdir(cacheDir, { recursive: true })
    const tarPath = path.join(scanDir, 'image.tar')
    await execFileAsync('docker', ['save', '-o', tarPath, image], { timeout: 300_000, windowsHide: true })
    const toMountPath = (p: string) => p.replace(/\\/g, '/')
    const { stdout } = await execFileAsync(
      'docker',
      [
        'run', '--rm',
        '-v', `${toMountPath(tarPath)}:/scan/image.tar:ro`,
        // Persistent cache: the ~150 MiB vuln DB downloads once, then reuses.
        '-v', `${toMountPath(cacheDir)}:/root/.cache/trivy`,
        'aquasec/trivy:latest', 'image', '--format', 'json',
        '--timeout', '30m',
        '--db-repository', 'ghcr.io/aquasecurity/trivy-db:2',
        '--input', '/scan/image.tar',
      ],
      { timeout: 1_800_000, maxBuffer: 16_000_000, windowsHide: true },
    )
    const jsonStart = stdout.indexOf('{')
    return summarizeTrivy(JSON.parse(stdout.slice(jsonStart)) as TrivyReport, image, 'trivy-docker')
  } catch (error) {
    return {
      available: false,
      source: `unavailable (${String(error).replace(/\s+/g, ' ').slice(0, 160)})`,
      image,
      total: 0,
      critical: 0,
      high: 0,
      findings: [],
    }
  }
}

export type SecretFinding = {
  file: string
  line: number
  kind: string
  preview: string
}

const SECRET_PATTERNS: Array<{ kind: string; regex: RegExp; group?: number }> = [
  { kind: 'aws-access-key', regex: /AKIA[0-9A-Z]{16}/ },
  { kind: 'github-token', regex: /(?:ghp_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { kind: 'openai-api-key', regex: /sk-(?:proj-)?[A-Za-z0-9_-]{20,}/ },
  { kind: 'google-api-key', regex: /AIza[0-9A-Za-z\-_]{35}/ },
  { kind: 'private-key-block', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  {
    kind: 'generic-secret-assignment',
    regex: /(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\s*[:=]\s*['"]([^'"]{8,})['"]/i,
    group: 1,
  },
]

const PLACEHOLDERS = ['example', 'changeme', 'your-', 'placeholder', 'xxxx', '<', '${', 'process.env', 'redacted']

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'vendor', '.venv', '__pycache__', 'target'])
const SKIP_EXT = /\.(png|jpe?g|gif|ico|woff2?|ttf|eot|pdf|zip|tar|gz|jar|war|lock|sum)$/i

async function walkFiles(root: string, depth = 0, out: string[] = []): Promise<string[]> {
  if (depth > 4 || out.length > 500) return out
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const full = path.join(root, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await walkFiles(full, depth + 1, out)
    } else if (!SKIP_EXT.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

/**
 * Built-in pattern-based secrets scan. Findings are redacted (4-char preview)
 * — full secret values never leave this function.
 */
export async function secretScan(root: string): Promise<SecretFinding[]> {
  const findings: SecretFinding[] = []
  for (const file of await walkFiles(root)) {
    const info = await stat(file).catch(() => null)
    if (!info || info.size > 256_000) continue
    const text = await readFile(file, 'utf8').catch(() => '')
    if (!text || text.includes('\u0000')) continue
    const lines = text.split(/\r?\n/)
    lines.forEach((line, index) => {
      for (const { kind, regex, group } of SECRET_PATTERNS) {
        const match = line.match(regex)
        if (!match) continue
        const value = group ? match[group] : match[0]
        const lower = value.toLowerCase()
        if (PLACEHOLDERS.some((p) => lower.includes(p))) continue
        findings.push({
          file: path.relative(root, file).replace(/\\/g, '/'),
          line: index + 1,
          kind,
          preview: kind === 'private-key-block' ? '-----BEGIN…' : `${value.slice(0, 4)}… (${value.length} chars)`,
        })
      }
    })
  }
  return findings.slice(0, 100)
}

function healthcheckTest(a: StackAnalysis): string | null {
  const url = `http://127.0.0.1:${a.port}/`
  switch (a.runtime) {
    case 'node':
    case 'go':
    case 'java':
      return `["CMD-SHELL", "wget -qO- ${url} || exit 1"]`
    case 'python':
      return `["CMD", "python", "-c", "import urllib.request; urllib.request.urlopen('${url}')"]`
    case 'rust':
    case 'dotnet':
      return `["CMD-SHELL", "bash -c 'exec 3<>/dev/tcp/127.0.0.1/${a.port}'"]`
    default:
      return null
  }
}

function metricsGuidance(a: StackAnalysis): string {
  const snippets: Record<string, string> = {
    express: 'Add `prom-client`: expose `GET /metrics` with `collectDefaultMetrics()` and a request counter.',
    fastapi: 'Add `prometheus-fastapi-instrumentator`: `Instrumentator().instrument(app).expose(app)`.',
    flask: 'Add `prometheus-flask-exporter`: `PrometheusMetrics(app)` exposes `/metrics`.',
    nextjs: 'Add `prom-client` in an API route (`/api/metrics`) with default metrics.',
    django: 'Add `django-prometheus`: insert its middleware and visit `/django-prometheus/metrics/`.',
  }
  const specific = snippets[a.framework] ??
    'Generic: expose `GET /metrics` in Prometheus text format (or OpenTelemetry) and scrape it from Prometheus.'
  return `# Observability guidance (${a.framework})

## Health
- The generated \`docker-compose.override.yml\` adds a container healthcheck probing \`http://127.0.0.1:${a.port}/\`.
- Prefer a dedicated \`/health\` route that checks real dependencies (DB, cache) over the root path.

## Metrics
${specific}

## Logs
- Log to stdout/stderr (12-factor). The override caps json-file logs at 10m × 3 files to protect disk.
- Ship logs to your platform collector (e.g. Loki) in AWS; never log secrets or tokens.
`
}

/** Generate the hardening compose override + observability guidance. */
export async function generateHardeningFiles(workspace: string, a: StackAnalysis) {
  const files: Array<{ path: string; description: string }> = []
  const health = healthcheckTest(a)

  const override = `services:
  ${a.serviceName}:
${health ? `    healthcheck:
      test: ${health}
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 20s
` : ''}    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
`
  await writeFile(path.join(workspace, 'docker-compose.override.yml'), override, 'utf8')
  files.push({ path: 'docker-compose.override.yml', description: health ? 'Healthcheck + log rotation override' : 'Log rotation override (no healthcheck for unknown runtime)' })

  await writeFile(path.join(workspace, 'OBSERVABILITY.md'), metricsGuidance(a), 'utf8')
  files.push({ path: 'OBSERVABILITY.md', description: 'Health/metrics/logging guidance for this stack' })

  return files
}

/** Write SECURITY-FIXES.md with CVE upgrade paths and secret remediation steps. */
export async function writeSecurityFixes(workspace: string, scan: ImageScan, secrets: SecretFinding[]) {
  const lines: string[] = ['# Security fixes', '']
  if (!scan.available) {
    lines.push('> Image vulnerability scan unavailable (Trivy not reachable). Rebuild and rescan with Trivy before production.')
    lines.push('')
  } else if (scan.total === 0) {
    lines.push(`Image \`${scan.image}\` scanned with Trivy: **no known vulnerabilities**.`)
    lines.push('')
  } else {
    lines.push(`Image \`${scan.image}\` — **${scan.total} findings** (${scan.critical} critical, ${scan.high} high).`)
    lines.push('')
    lines.push('| Severity | Package | ID | Fixed in |')
    lines.push('|---|---|---|---|')
    for (const f of scan.findings.filter((x) => x.severity === 'CRITICAL' || x.severity === 'HIGH')) {
      lines.push(`| ${f.severity} | ${f.pkg} | ${f.id} | ${f.fixedVersion || '—' } |`)
    }
    lines.push('')
    lines.push('## Remediation')
    lines.push('')
    lines.push('1. Upgrade the listed packages to the fixed versions (or newer).')
    lines.push('2. Rebuild the base image (`docker compose -f docker-compose.prod.yml build --pull`).')
    lines.push('3. Rescan: `trivy image <image>` and repeat until critical/high findings are gone.')
    lines.push('')
  }

  lines.push('## Secrets scan (built-in pattern scanner)', '')
  if (secrets.length === 0) {
    lines.push('No credential patterns detected in tracked source files.')
  } else {
    lines.push(`${secrets.length} potential secret(s) found — **rotate/revoke each one immediately**, then remove from code:`, '')
    lines.push('| File | Line | Kind | Preview |')
    lines.push('|---|---|---|---|')
    for (const s of secrets) lines.push(`| ${s.file} | ${s.line} | ${s.kind} | ${s.preview} |`)
    lines.push('')
    lines.push('Move secrets to environment variables / AWS Secrets Manager, add `.env` to `.gitignore`, and scrub git history if ever committed.')
  }
  lines.push('')

  const target = path.join(workspace, 'SECURITY-FIXES.md')
  await writeFile(target, lines.join('\n'), 'utf8')
  return target
}

export type ReadinessInput = {
  workspace: string
  source: string
  origin: string
  analysis: StackAnalysis
  image: string
  built: boolean
  buildSkipped: boolean
  smokePassed: boolean
  smokeRan: boolean
  httpStatus: number
  scan: ImageScan
  secrets: SecretFinding[]
  files: string[]
}

/** Write PRODUCTION-READINESS.md summarizing the whole conversion. */
export async function writeReadinessReport(input: ReadinessInput): Promise<string> {
  const a = input.analysis
  const lines = [
    '# Production readiness report',
    '',
    `Generated by OpenAgentOps for \`${input.source}\` (${input.origin}).`,
    '',
    '## Stack',
    '',
    `- Runtime: **${a.runtime}** (${a.framework})`,
    `- Entrypoint: \`${a.entry}\``,
    `- App port: **${a.port}**`,
    `- Detected env vars: ${a.envVars.length ? a.envVars.map((v) => `\`${v}\``).join(', ') : 'none'}`,
    `- Signals: ${a.signals.join(', ') || '—'}`,
    '',
    '## Build & verify',
    '',
    `- Image: \`${input.image}\``,
    `- Build: ${input.buildSkipped ? 'skipped (Docker daemon unavailable)' : input.built ? 'succeeded' : 'FAILED — see build output in audit log'}`,
    `- Smoke test: ${input.smokeRan ? (input.smokePassed ? `passed (HTTP ${input.httpStatus})` : 'failed — no HTTP response') : 'not run'}`,
    '',
    '## Security',
    '',
    `- CVE scan: ${input.scan.available ? `${input.scan.total} findings (${input.scan.critical} critical, ${input.scan.high} high) via ${input.scan.source}` : 'unavailable — run Trivy before production'}`,
    `- Secrets scan: ${input.secrets.length} potential secret(s) (see SECURITY-FIXES.md)`,
    '',
    '## Generated files',
    '',
    ...input.files.map((f) => `- \`${f}\``),
    '',
    '## Run in production',
    '',
    '```bash',
    'docker compose -f docker-compose.prod.yml -f docker-compose.override.yml up --build -d',
    '```',
    '',
    '## Before go-live checklist',
    '',
    '- [ ] Set real values for every variable in `.env.production.example` (use a secrets manager)',
    '- [ ] Rotate any secrets flagged in SECURITY-FIXES.md',
    '- [ ] Rescan the image until zero critical/high CVEs',
    '- [ ] Put the app behind TLS (reverse proxy / ALB) — compose does not terminate TLS',
    '- [ ] Configure backups for any stateful volumes/databases',
    '- [ ] Wire Prometheus scraping + alerting (see OBSERVABILITY.md)',
    '',
  ]
  const target = path.join(input.workspace, 'PRODUCTION-READINESS.md')
  await writeFile(target, lines.join('\n'), 'utf8')
  return target
}

// --- MCP tool wrappers -----------------------------------------------------

const analysisInput = z.object({
  runtime: z.string(), framework: z.string(), entry: z.string(), port: z.number(),
  serviceName: z.string(), envVars: z.array(z.string()), signals: z.array(z.string()),
  hasDockerfile: z.boolean(), startCommand: z.string(),
})

export const trivyImageScanTool = createTool({
  id: 'trivy-image-scan',
  description: 'Live CVE scan of a built Docker image (Trivy binary or Docker image). Returns severity counts and fix versions.',
  inputSchema: z.object({ image: z.string(), sessionId: z.string() }),
  outputSchema: z.object({
    available: z.boolean(), source: z.string(), image: z.string(), total: z.number(),
    critical: z.number(), high: z.number(),
    findings: z.array(z.object({
      pkg: z.string(), id: z.string(), severity: z.string(), fixedVersion: z.string(), title: z.string(),
    })),
  }),
  execute: async ({ image, sessionId }) => trivyScanImage(image, sessionId),
})

export const secretScanTool = createTool({
  id: 'secret-scan',
  description: 'Scan project files for credential patterns (AWS/GitHub/OpenAI/Google keys, private keys, secret assignments). Findings are redacted.',
  inputSchema: z.object({ workspace: z.string() }),
  outputSchema: z.object({
    findings: z.array(z.object({
      file: z.string(), line: z.number(), kind: z.string(), preview: z.string(),
    })),
  }),
  execute: async ({ workspace }) => ({ findings: await secretScan(workspace) }),
})

export const generateHardeningTool = createTool({
  id: 'generate-hardening',
  description: 'Generate the hardening compose override (healthcheck + log rotation) and observability guidance.',
  inputSchema: z.object({ workspace: z.string(), analysis: analysisInput }),
  outputSchema: z.object({
    files: z.array(z.object({ path: z.string(), description: z.string() })),
  }),
  execute: async ({ workspace, analysis }) => ({ files: await generateHardeningFiles(workspace, analysis) }),
})
