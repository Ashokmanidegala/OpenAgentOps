import type { Memory } from '@mastra/memory'
import type { McpTools } from '../mcp/client.ts'
import { createBuildPackageAgent } from './build-package.ts'
import { createCodeReviewAgent } from './code-review.ts'
import { createDeployAgent } from './deploy.ts'
import { createRegistryPublisherAgent } from './registry-publisher.ts'
import { createRepositoryAnalysisAgent } from './repository-analysis.ts'
import { createSecurityAgent } from './security.ts'
import { createSupervisorAgent } from './supervisor.ts'
import { createTestingQualityAgent } from './testing-quality.ts'

export { createSupervisorAgent } from './supervisor.ts'
export { createRepositoryAnalysisAgent } from './repository-analysis.ts'
export { createCodeReviewAgent } from './code-review.ts'
export { createTestingQualityAgent } from './testing-quality.ts'
export { createSecurityAgent } from './security.ts'
export { createBuildPackageAgent } from './build-package.ts'
export { createRegistryPublisherAgent } from './registry-publisher.ts'
export { createDeployAgent } from './deploy.ts'

/**
 * Build all 8 pipeline agents, wired to MCP tools and shared Memory:
 * GitHub → Repository Analysis → Code Review → Testing & Quality → Security →
 * Build & Package → Registry Publisher → Deploy (EC2 / local Cloudflare).
 * Supervisor plans/coordinates; Jenkinsfile owns execution.
 */
export function createAgents(mcpTools: McpTools = {}, memory?: Memory) {
  return {
    supervisor: createSupervisorAgent(mcpTools, memory),
    repositoryAnalysis: createRepositoryAnalysisAgent(mcpTools, memory),
    codeReview: createCodeReviewAgent(mcpTools, memory),
    testingQuality: createTestingQualityAgent(mcpTools, memory),
    security: createSecurityAgent(mcpTools, memory),
    buildPackage: createBuildPackageAgent(mcpTools, memory),
    registryPublisher: createRegistryPublisherAgent(mcpTools, memory),
    deploy: createDeployAgent(mcpTools, memory),
  }
}
