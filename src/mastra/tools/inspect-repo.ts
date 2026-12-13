import { createTool } from '@mastra/core/tools'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'

const execFileAsync = promisify(execFile)

export type Inspection = 'status' | 'log' | 'branch'

/**
 * Read-only repository inspection. Uses execFile with fixed argument lists —
 * there is no shell and the model cannot inject arbitrary commands.
 */
export async function inspectRepo(command: Inspection): Promise<{
  command: string
  output: string
  ok: boolean
}> {
  const cwd = process.env.TARGET_REPO ?? process.cwd()
  const args: Record<Inspection, string[]> = {
    status: ['status', '--short'],
    log: ['log', '-5', '--oneline'],
    branch: ['branch', '--show-current'],
  }

  try {
    const { stdout } = await execFileAsync('git', args[command], {
      cwd,
      timeout: 10_000,
      maxBuffer: 100_000,
      windowsHide: true,
    })
    return { command, output: stdout.trim() || '(empty)', ok: true }
  } catch (error) {
    return {
      command,
      output: error instanceof Error ? error.message : String(error),
      ok: false,
    }
  }
}

export const inspectRepoTool = createTool({
  id: 'inspect-repo',
  description:
    'Read-only git inspection of the target repository. Use for status, recent history, or current branch. Cannot modify files.',
  inputSchema: z.object({
    command: z.enum(['status', 'log', 'branch']).describe('Which read-only git inspection to run'),
  }),
  outputSchema: z.object({
    command: z.string(),
    output: z.string(),
    ok: z.boolean(),
  }),
  execute: async ({ command }) => inspectRepo(command),
})
