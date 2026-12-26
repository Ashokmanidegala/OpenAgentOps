import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'

const execFileAsync = promisify(execFile)

export type DiffScope = 'working-tree' | 'staged' | 'last-commit'

/** Fixed argument lists per scope — no shell, the model cannot inject commands. */
const DIFF_ARGS: Record<DiffScope, { stat: string[]; patch: string[] }> = {
  'working-tree': { stat: ['diff', 'HEAD', '--stat'], patch: ['diff', 'HEAD'] },
  staged: { stat: ['diff', '--cached', '--stat'], patch: ['diff', '--cached'] },
  'last-commit': { stat: ['show', '--stat', '--oneline', 'HEAD'], patch: ['show', 'HEAD'] },
}

const PATCH_CAP_CHARS = 20_000

export type DiffReview = {
  scope: DiffScope
  stat: string
  patch: string
  truncated: boolean
  ok: boolean
  error?: string
}

/**
 * Read-only diff review input for the Code Review agent: change stats plus a
 * capped patch of the selected scope in TARGET_REPO.
 */
export async function reviewDiff(scope: DiffScope): Promise<DiffReview> {
  const cwd = process.env.TARGET_REPO ?? process.cwd()
  const args = DIFF_ARGS[scope]
  const opts = { cwd, timeout: 15_000, maxBuffer: 4_000_000, windowsHide: true }
  try {
    const [{ stdout: stat }, { stdout: patch }] = await Promise.all([
      execFileAsync('git', args.stat, opts),
      execFileAsync('git', args.patch, opts),
    ])
    const truncated = patch.length > PATCH_CAP_CHARS
    return {
      scope,
      stat: stat.trim(),
      patch: truncated ? patch.slice(0, PATCH_CAP_CHARS) : patch,
      truncated,
      ok: true,
    }
  } catch (error) {
    return {
      scope,
      stat: '',
      patch: '',
      truncated: false,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export const reviewDiffTool = createTool({
  id: 'review-diff',
  description:
    'Read-only git diff for code review: change stats plus a capped patch (working-tree vs HEAD, staged changes, or the last commit). Cannot modify files or history.',
  inputSchema: z.object({
    scope: z
      .enum(['working-tree', 'staged', 'last-commit'])
      .describe('Which changes to review: uncommitted working tree, staged only, or the latest commit'),
  }),
  outputSchema: z.object({
    scope: z.enum(['working-tree', 'staged', 'last-commit']),
    stat: z.string(),
    patch: z.string(),
    truncated: z.boolean(),
    ok: z.boolean(),
    error: z.string().optional(),
  }),
  execute: async ({ scope }) => reviewDiff(scope),
})
