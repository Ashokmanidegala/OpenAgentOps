import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { gitopsChangeTool } from '../tools/devops-tools.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'

export function createDeployAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'deploy',
    name: 'Deploy',
    description: 'Creates a local GitOps proposal for a canary rollout.',
    instructions: `You create GitOps proposals. Use the GitOps change tool once. You may not push to a remote, apply manifests, or touch production. Return the branch name and one sentence about the rollout.`,
    model: modelFor('WORKER_MODEL'),
    memory,
    tools: pickMcpTools(mcpTools, ['gitops-change'], { gitopsChangeTool }) as never,
  })
}
