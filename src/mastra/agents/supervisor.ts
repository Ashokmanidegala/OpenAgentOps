import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'
import { inspectRepoTool } from '../tools/inspect-repo.ts'

/**
 * Coordinates the Jenkins CI/CD agent team by producing a short, bounded,
 * read-only plan for the pipeline stages:
 *   Repository Analysis → Code Review → Testing & Quality → Security →
 *   Build & Package → Registry Publisher → Deploy (EC2 / Cloudflare).
 *
 * Control flow itself lives in the typed workflow graphs and in Jenkinsfile;
 * every external action goes through a typed MCP tool.
 */
export function createSupervisorAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'supervisor',
    name: 'Supervisor',
    description: 'Coordinates the CI/CD agents by producing a short, bounded, read-only pipeline plan.',
    instructions: `You supervise the OpenAgentOps Jenkins CI/CD pipeline. Turn a user request into at most 5 short, read-only steps mapped to these stages: Repository Analysis, Code Review, Testing & Quality, Security, Build & Package, Registry Publisher, Deploy (EC2 or local Cloudflare Tunnel). Never propose destructive commands, direct production mutations, or credential access. If you need repository context, use the repository inspection tool at most once. Jenkinsfile and the workflow graphs own execution — you only plan and summarise. Keep every sentence short and literal.`,
    model: modelFor('SUPERVISOR_MODEL'),
    memory,
    tools: pickMcpTools(mcpTools, ['inspect-repo'], { inspectRepoTool }) as never,
  })
}
