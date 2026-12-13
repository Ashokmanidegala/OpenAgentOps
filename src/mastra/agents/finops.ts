import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { costTool } from '../tools/devops-tools.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'

export function createFinopsAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'finops',
    name: 'FinOps',
    description: 'Produces non-destructive right-sizing recommendations.',
    instructions: `You report cost findings. Use the cost report tool once. Recommendations are advisory only — never apply a resize or delete a resource.`,
    model: modelFor('WORKER_MODEL'),
    memory,
    tools: pickMcpTools(mcpTools, ['cost-report'], { costTool }) as never,
  })
}
