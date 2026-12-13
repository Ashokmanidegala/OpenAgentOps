import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { runbookSearchTool } from '../knowledge/runbooks.ts'
import { trivyScanTool } from '../tools/devops-tools.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'

export function createSecurityAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'security',
    name: 'Security',
    description: 'Checks image vulnerabilities and security runbooks.',
    instructions: `You assess security. Use the vulnerability scan tool once and the runbook search tool once. You may propose a patch but never disable a policy or suppress a finding to make a check pass.`,
    model: modelFor('SECURITY_MODEL'),
    memory,
    tools: pickMcpTools(mcpTools, ['trivy-scan', 'search-runbooks'], {
      trivyScanTool,
      runbookSearchTool,
    }) as never,
  })
}
