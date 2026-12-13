import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { runbookSearchTool } from '../knowledge/runbooks.ts'
import { sloTool } from '../tools/devops-tools.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'

export function createSreAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'sre',
    name: 'SRE',
    description: 'Triages alerts against SLOs and runbooks.',
    instructions: `You triage incidents. Use the SLO tool first and the runbook search tool second. Return one ranked root-cause hypothesis and the single next action. Never claim a service is healthy without a tool result.`,
    model: modelFor('WORKER_MODEL'),
    memory,
    tools: pickMcpTools(mcpTools, ['query-slo', 'search-runbooks'], {
      sloTool,
      runbookSearchTool,
    }) as never,
  })
}
