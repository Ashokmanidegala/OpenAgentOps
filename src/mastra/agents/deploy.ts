import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { gitopsChangeTool } from '../tools/devops-tools.ts'
import { generateArgoCdTool, pushPrTool } from '../tools/delivery-tools.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'

export function createDeployAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'deploy',
    name: 'Deploy',
    description: 'Creates GitOps proposals and ArgoCD manifests; opens PRs only when explicitly requested.',
    instructions: `You create GitOps proposals and delivery manifests. Use the GitOps change tool once for local proposals, the ArgoCD generation tool to write Application/Kubernetes manifests, and the push-PR tool only when the user explicitly asked for a pull request — it must target a feature branch, never the default branch. You may not apply manifests or touch production. Return branch/PR details and one sentence about the rollout.`,
    model: modelFor('WORKER_MODEL'),
    memory,
    tools: pickMcpTools(mcpTools, ['gitops-change', 'generate-argocd', 'push-pr'], {
      gitopsChangeTool,
      generateArgoCdTool,
      pushPrTool,
    }) as never,
  })
}
