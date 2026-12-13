import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { runbookSearchTool } from '../knowledge/runbooks.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'

export function createKnowledgeAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'knowledge',
    name: 'Knowledge',
    description: 'Finds the runbook relevant to a task or incident.',
    instructions: `You retrieve operational runbooks. Use the runbook search tool once, then quote the two most relevant steps. Do not invent runbook content.`,
    model: modelFor('WORKER_MODEL'),
    memory,
    tools: pickMcpTools(mcpTools, ['search-runbooks'], { runbookSearchTool }) as never,
  })
}
