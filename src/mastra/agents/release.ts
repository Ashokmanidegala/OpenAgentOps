import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { buildImageTool, trivyScanTool } from '../tools/devops-tools.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'

export function createReleaseAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'release',
    name: 'Release',
    description: 'Prepares a build and security scan for a service.',
    instructions: `You prepare releases. Use the build tool then the vulnerability scan tool. Report the image tag and vulnerability count. Never claim a scan passed if the tool did not run live.`,
    model: modelFor('WORKER_MODEL'),
    memory,
    tools: pickMcpTools(mcpTools, ['build-image', 'trivy-scan'], {
      buildImageTool,
      trivyScanTool,
    }) as never,
  })
}
