import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'
import { inspectRepoTool } from '../tools/inspect-repo.ts'
import { tofuPlanTool } from '../tools/devops-tools.ts'

export function createCodeIacAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'code-iac',
    name: 'Code/IaC',
    description: 'Inspects the repo and summarises an infrastructure change proposal.',
    instructions: `You prepare infrastructure changes. Use the repository inspection tool at most once and the OpenTofu plan tool once. Never apply a plan. Return a short list of files and a risk word: low, medium or high.`,
    model: modelFor('CODE_IAC_MODEL'),
    memory,
    tools: pickMcpTools(mcpTools, ['inspect-repo', 'tofu-plan'], {
      inspectRepoTool,
      tofuPlanTool,
    }) as never,
  })
}
