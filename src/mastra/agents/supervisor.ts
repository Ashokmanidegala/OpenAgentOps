import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'
import { inspectRepoTool } from '../tools/inspect-repo.ts'

/**
 * The only decision-making agent in the foundation.
 *
 * The model is a small CPU-only 3B model, so instructions deliberately narrow
 * its job: classify and summarise. It never invents workflow control flow —
 * that lives in the typed workflow graph.
 *
 * Tools come from the DevOps MCP server when connected, with the
 * directly-imported tool as fallback.
 */
export function createSupervisorAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'supervisor',
    name: 'Supervisor',
    description: 'Turns a DevOps request into a short, bounded, read-only plan.',
    instructions: `You are the supervisor of an agentic DevOps platform.
You turn a user's change request into a short plan.

Rules:
- Return at most 4 short steps. Each step must be a read-only or reversible action.
- Never propose destructive commands, production changes, or credential access.
- If the request is vague, say so in the summary rather than guessing.
- If you need repository context, use the repository inspection tool. Call it at most once.
- Keep every sentence short and literal.`,
    model: modelFor('SUPERVISOR_MODEL'),
    memory,
    tools: pickMcpTools(mcpTools, ['inspect-repo'], { inspectRepoTool }) as never,
  })
}
