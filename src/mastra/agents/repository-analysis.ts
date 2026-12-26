import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'
import { inspectRepoTool } from '../tools/inspect-repo.ts'
import { detectStackTool } from '../tools/production-tools.ts'

export function createRepositoryAnalysisAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'repository-analysis',
    name: 'Repository Analysis',
    description: 'Understands a project: git state plus runtime/stack detection. Read-only.',
    instructions: `You analyse repositories so other agents do not have to guess. Use the repository inspection tool at most twice (status, log, branch as needed) and the stack detection tool once when relevant. Summarise: runtime and framework, entry point, port, environment variables, and git branch/status. Read-only: never modify files, install dependencies, or run builds. If a tool fails or a signal is missing, say what is unknown instead of guessing.`,
    model: modelFor('WORKER_MODEL'),
    memory,
    tools: pickMcpTools(
      mcpTools,
      ['inspect-repo', 'detect-stack'],
      { inspectRepoTool, detectStackTool },
    ) as never,
  })
}
