import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'

const execFileAsync = promisify(execFile)

export const QUALITY_CHECKS = ['test', 'lint', 'typecheck', 'check'] as const
export type QualityCheckName = (typeof QUALITY_CHECKS)[number]

export type QualityResult = {
  check: QualityCheckName
  command: string
  passed: boolean
  exitCode: number | null
  outputTail: string
  durationMs: number
}

export type QualityReport = {
  workspace: string
  ok: boolean
  note?: string
  results: QualityResult[]
}

const OUTPUT_TAIL_CHARS = 4_000
const CHECK_TIMEOUT_MS = 120_000

/** Strip secrets from the environment handed to target-repo test commands. */
function sanitizedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (/(_API_KEY|_TOKEN|_SECRET|DATABASE_URL|^AWS_|^GOOGLE_)/.test(key)) continue
    env[key] = value
  }
  return env
}

function tail(text: string): string {
  return text.length > OUTPUT_TAIL_CHARS ? `…${text.slice(-OUTPUT_TAIL_CHARS)}` : text
}

/**
 * Runs allowlisted quality scripts (test/lint/typecheck/check) from the
 * workspace package.json via `npm run`. The model can only choose among the
 * allowlist — script names are never taken from free-form input. Node
 * workspaces only (v1); other runtimes report no checks found.
 */
export async function runQualityChecks(
  workspace: string,
  checks?: QualityCheckName[],
): Promise<QualityReport> {
  let scripts: Record<string, unknown> = {}
  try {
    const pkg = JSON.parse(await readFile(path.join(workspace, 'package.json'), 'utf8')) as {
      scripts?: Record<string, unknown>
    }
    scripts = pkg.scripts ?? {}
  } catch {
    return {
      workspace,
      ok: false,
      note: 'No package.json found — quality checks currently support Node workspaces only.',
      results: [],
    }
  }

  const requested = checks && checks.length > 0 ? checks : [...QUALITY_CHECKS]
  const selected = requested.filter((name) => typeof scripts[name] === 'string')
  if (selected.length === 0) {
    return {
      workspace,
      ok: false,
      note: `No allowlisted quality scripts (${QUALITY_CHECKS.join('/')}) in package.json scripts: ${Object.keys(scripts).join(', ') || '(none)'}`,
      results: [],
    }
  }

  const env = sanitizedEnv()
  const results: QualityResult[] = []
  for (const check of selected) {
    const started = Date.now()
    const command = `npm run ${check}`
    const opts = {
      cwd: workspace,
      timeout: CHECK_TIMEOUT_MS,
      maxBuffer: 2_000_000,
      windowsHide: true,
      env,
      // npm is a .cmd shim on Windows, which Node can only spawn via a shell.
      // Safe here: the command is built solely from the allowlist above.
      shell: process.platform === 'win32',
    }
    try {
      // Windows: single fixed command string via shell (no args array, avoids
      // Node's unescaped-args deprecation). Unix: direct npm spawn.
      const { stdout, stderr } =
        process.platform === 'win32'
          ? await execFileAsync(`npm run ${check}`, [], opts)
          : await execFileAsync('npm', ['run', check], opts)
      results.push({
        check,
        command,
        passed: true,
        exitCode: 0,
        outputTail: tail(`${stdout}\n${stderr}`),
        durationMs: Date.now() - started,
      })
    } catch (error) {
      const err = error as { stdout?: string; stderr?: string; code?: unknown; message?: string }
      results.push({
        check,
        command,
        passed: false,
        exitCode: typeof err.code === 'number' ? err.code : null,
        outputTail: tail(`${err.stdout ?? ''}\n${err.stderr ?? ''}\n${err.message ?? ''}`),
        durationMs: Date.now() - started,
      })
    }
  }

  return { workspace, ok: results.every((r) => r.passed), results }
}

const qualityCheckEnum = z.enum(QUALITY_CHECKS)

export const runQualityChecksTool = createTool({
  id: 'run-quality-checks',
  description:
    'Run allowlisted quality scripts (test, lint, typecheck, check) from a Node workspace package.json via npm run, with secrets stripped from the environment. Returns per-check pass/fail, exit code, and output tail. Read-only reporting: never edits code.',
  inputSchema: z.object({
    workspace: z.string().describe('Workspace/project directory containing package.json'),
    checks: z
      .array(qualityCheckEnum)
      .optional()
      .describe('Subset of test/lint/typecheck/check to run; defaults to all present in package.json'),
  }),
  outputSchema: z.object({
    workspace: z.string(),
    ok: z.boolean(),
    note: z.string().optional(),
    results: z.array(
      z.object({
        check: qualityCheckEnum,
        command: z.string(),
        passed: z.boolean(),
        exitCode: z.number().nullable(),
        outputTail: z.string(),
        durationMs: z.number(),
      }),
    ),
  }),
  execute: async ({ workspace, checks }) => runQualityChecks(workspace, checks),
})
