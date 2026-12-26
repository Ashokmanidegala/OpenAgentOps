import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'
import { dockerHubPushTool } from '../tools/pipeline-tools.ts'

export function createRegistryPublisherAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'registry-publisher',
    name: 'Registry Publisher',
    description: 'Pushes the packaged Docker image to Docker Hub.',
    instructions: `You publish packaged images to Docker Hub. Call the Docker Hub push tool once with the exact image reference "<namespace>/<name>:<tag>" produced by the Build & Package agent. If it reports ok=false, explain the failure using its output and note — never claim an image was pushed. You never build, test, or deploy; you only publish an existing image.`,
    model: modelFor('WORKER_MODEL'),
    memory,
    tools: pickMcpTools(mcpTools, ['docker-hub-push'], { dockerHubPushTool }) as never,
  })
}
