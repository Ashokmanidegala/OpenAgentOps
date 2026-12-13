import type { Memory } from '@mastra/memory'
import type { McpTools } from '../mcp/client.ts'
import { createCodeIacAgent } from './code-iac.ts'
import { createDeployAgent } from './deploy.ts'
import { createFinopsAgent } from './finops.ts'
import { createKnowledgeAgent } from './knowledge.ts'
import { createReleaseAgent } from './release.ts'
import { createSecurityAgent } from './security.ts'
import { createSreAgent } from './sre.ts'
import { createSupervisorAgent } from './supervisor.ts'

export { createSupervisorAgent } from './supervisor.ts'
export { createKnowledgeAgent } from './knowledge.ts'
export { createCodeIacAgent } from './code-iac.ts'
export { createReleaseAgent } from './release.ts'
export { createDeployAgent } from './deploy.ts'
export { createSreAgent } from './sre.ts'
export { createSecurityAgent } from './security.ts'
export { createFinopsAgent } from './finops.ts'

/** Build all 8 agents, wired to MCP tools and shared Memory when provided. */
export function createAgents(mcpTools: McpTools = {}, memory?: Memory) {
  return {
    supervisor: createSupervisorAgent(mcpTools, memory),
    knowledge: createKnowledgeAgent(mcpTools, memory),
    codeIac: createCodeIacAgent(mcpTools, memory),
    release: createReleaseAgent(mcpTools, memory),
    deploy: createDeployAgent(mcpTools, memory),
    sre: createSreAgent(mcpTools, memory),
    security: createSecurityAgent(mcpTools, memory),
    finops: createFinopsAgent(mcpTools, memory),
  }
}
