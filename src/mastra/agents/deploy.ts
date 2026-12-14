import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { gitopsChangeTool } from '../tools/devops-tools.ts'
import { generateArgoCdTool, pushPrTool } from '../tools/delivery-tools.ts'
import { awsStatusTool, deployAwsTool } from '../tools/aws-tools.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'

export function createDeployAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'deploy',
    name: 'Deploy',
    description: 'Creates GitOps proposals and ArgoCD manifests; opens PRs only when explicitly requested.',
    instructions: `You create GitOps proposals and delivery manifests. Use the GitOps change tool once for local proposals, the ArgoCD generation tool to write Application/Kubernetes manifests, the push-PR tool only when the user explicitly asked for a pull request — it must target a feature branch, never the default branch — and the AWS deploy tool only when the user explicitly asked to deploy to EC2 (check AWS status first). You may not apply manifests directly or touch production outside an approved deploy. Return branch/PR/deploy details and one sentence about the rollout.`,
    model: modelFor('WORKER_MODEL'),
    memory,
    tools: pickMcpTools(
      mcpTools,
      ['gitops-change', 'generate-argocd', 'push-pr', 'deploy-aws', 'aws-status'],
      { gitopsChangeTool, generateArgoCdTool, pushPrTool, deployAwsTool, awsStatusTool },
    ) as never,
  })
}
