import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MCPClient } from '@mastra/mcp'

/**
 * Client that loads the local DevOps MCP server (stdio) and returns its
 * tools so they can be passed to agents as static tools.
 *
 * Tool keys come back prefixed with the server name, e.g.
 * `devops_inspect-repo`. If the server cannot start (laptop/CI), callers
 * fall back to the directly-imported tools — same implementations.
 */
/**
 * Find the project root by walking up from cwd and from this module until a
 * directory containing src/mastra/mcp/stdio.ts is found. `mastra dev` bundles
 * this file into `.mastra/output/` and runs it with that as cwd, so neither
 * cwd nor import.meta.url points at the source tree directly.
 */
export function findProjectRoot(): string {
  const starts = [process.cwd(), path.dirname(fileURLToPath(import.meta.url))]
  for (const start of starts) {
    let dir = start
    for (let depth = 0; depth < 8; depth++) {
      if (existsSync(path.join(dir, 'src', 'mastra', 'mcp', 'stdio.ts'))) return dir
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  return process.cwd()
}

export const projectRoot = findProjectRoot()

function resolveStdioPath(): string {
  return path.join(projectRoot, 'src', 'mastra', 'mcp', 'stdio.ts')
}

export const mcpClient = new MCPClient({
  id: 'openagentops-client',
  servers: {
    devops: {
      command: process.execPath,
      args: [resolveStdioPath()],
    },
  },
})

export type McpTools = Record<string, unknown>

export async function listDevopsMcpTools(): Promise<McpTools> {
  try {
    const tools = await mcpClient.listTools()
    return tools as McpTools
  } catch (error) {
    console.warn('[mcp] DevOps MCP server unavailable, using direct tools:', String(error))
    return {}
  }
}

/** Pick MCP tools by bare name (`inspect-repo`), preferring MCP when present. */
export function pickMcpTools(
  mcpTools: McpTools,
  names: string[],
  fallback: Record<string, unknown>,
): Record<string, unknown> {
  const picked: Record<string, unknown> = {}
  for (const name of names) {
    const key = `devops_${name}`
    if (mcpTools[key]) picked[key] = mcpTools[key]
  }
  return Object.keys(picked).length > 0 ? picked : fallback
}

export async function disconnectMcp(): Promise<void> {
  try {
    await mcpClient.disconnect()
  } catch {
    // best effort — process is exiting anyway
  }
}
