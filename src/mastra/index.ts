import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { Mastra } from '@mastra/core'
import { LibSQLStore } from '@mastra/libsql'
import { Memory } from '@mastra/memory'
import { createAgents } from './agents/index.ts'
import { listDevopsMcpTools, projectRoot } from './mcp/client.ts'
import { devopsMcpServer } from './mcp/server.ts'
import { changeWorkflow } from './workflows/change-workflow.ts'
import { incidentWorkflow } from './workflows/incident-workflow.ts'
import { repoToProductionWorkflow } from './workflows/repo-to-production-workflow.ts'
import { uiApproveRoute, uiBundleRoute, uiPageRoute, uiRunRoute, uiStatusRoute } from './ui/routes.ts'

export { disconnectMcp, listDevopsMcpTools } from './mcp/client.ts'
export { devopsMcpServer } from './mcp/server.ts'

// Local SQLite-based persistence. Absolute path outside `.mastra/`
// (Mastra dev owns that folder for build output). Swap to Postgres in AWS.
const localDbPath = path.join(projectRoot, '.data', 'openagentops.db')
mkdirSync(path.dirname(localDbPath), { recursive: true })

const storage = new LibSQLStore({
  id: 'openagentops',
  url: `file:${localDbPath.replace(/\\/g, '/')}`,
})

// Shared Memory for all agents: thread history, working memory and
// thread branching (Studio) persist in the same LibSQL store.
const memory = new Memory({ storage })

// Connect agents to the DevOps MCP server (stdio). Falls back to the same
// tools imported directly when the MCP server cannot start — see client.ts.
const mcpTools = await listDevopsMcpTools()

export const mastra = new Mastra({
  agents: createAgents(mcpTools, memory),
  workflows: { changeWorkflow, incidentWorkflow, repoToProductionWorkflow },
  // Exposes the DevOps tools to external MCP clients at
  // /api/mcp/openagentops-devops/mcp when the Mastra server runs.
  mcpServers: { devops: devopsMcpServer },
  storage,
  memory: { default: memory },
  // Custom product UI at /ui (repo → production pipeline front-end)
  server: { apiRoutes: [uiPageRoute, uiRunRoute, uiStatusRoute, uiApproveRoute, uiBundleRoute] },
})

export { memory }
