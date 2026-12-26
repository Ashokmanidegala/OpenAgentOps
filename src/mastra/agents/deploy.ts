import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'
import { deployEc2Tool, deployLocalCloudflareTool } from '../tools/pipeline-tools.ts'

export function createDeployAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'deploy',
    name: 'Deploy',
    description: 'Deploys the Docker Hub image to EC2 or locally via Cloudflare Tunnel.',
    instructions: `You deploy the published image. Choose exactly one tool based on the target: deploy-ec2 for EC2 (requires EC2_HOST and an SSH key), or deploy-local-cloudflare for a local run exposed through a Cloudflare Tunnel (uses CLOUDFLARE_TUNNEL_TOKEN when present, otherwise a temporary quick tunnel). Report the tool's ok flag, target, and key output faithfully. Never claim a deployment succeeded without a passing tool result, and never push to Docker Hub or build images yourself.`,
    model: modelFor('WORKER_MODEL'),
    memory,
    tools: pickMcpTools(
      mcpTools,
      ['deploy-ec2', 'deploy-local-cloudflare'],
      { deployEc2Tool, deployLocalCloudflareTool },
    ) as never,
  })
}
