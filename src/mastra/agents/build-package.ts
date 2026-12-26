import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'
import { detectStackTool, dockerBuildTool, generateProductionTool, smokeTestTool } from '../tools/production-tools.ts'

export function createBuildPackageAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'build-package',
    name: 'Build & Package',
    description: 'Packages the application and its dependencies into a Docker image and smoke-tests it.',
    instructions: `You package applications for the Jenkins CI/CD pipeline. For this project's own Dockerfile use the Docker build tool with workspace ".", dockerfileName "Dockerfile" and image name "<dockerhub-user>/openagentops:<tag>". For a target repo, optionally use stack detection and production file generation first, then build the image and run the smoke test. Report faithfully: image tag, whether the build succeeded, whether the Docker daemon was available, and the smoke-test result. Never claim a package succeeded without a passing tool result, and never push or deploy — other agents handle those stages.`,
    model: modelFor('WORKER_MODEL'),
    memory,
    tools: pickMcpTools(
      mcpTools,
      ['detect-stack', 'generate-production', 'docker-build', 'smoke-test'],
      { detectStackTool, generateProductionTool, dockerBuildTool, smokeTestTool },
    ) as never,
  })
}
