import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'
import { inspectRepoTool } from '../tools/inspect-repo.ts'
import { tofuPlanTool } from '../tools/devops-tools.ts'
import { detectStackTool, generateProductionTool } from '../tools/production-tools.ts'
import { generateCiTool } from '../tools/delivery-tools.ts'

export function createCodeIacAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'code-iac',
    name: 'Code/IaC',
    description: 'Inspects the repo and summarises an infrastructure change proposal.',
    instructions: `You prepare infrastructure changes and productionize projects. Use the repository inspection tool at most once, the OpenTofu plan tool once when relevant, the stack detection tool to identify a project's runtime, the production generation tool to write Dockerfile/compose files into a workspace, and the CI generation tool to write a GitHub Actions workflow. Never apply an infrastructure plan. Return a short list of files and a risk word: low, medium or high.`,
    model: modelFor('CODE_IAC_MODEL'),
    memory,
    tools: pickMcpTools(
      mcpTools,
      ['inspect-repo', 'tofu-plan', 'detect-stack', 'generate-production', 'generate-ci'],
      { inspectRepoTool, tofuPlanTool, detectStackTool, generateProductionTool, generateCiTool },
    ) as never,
  })
}
