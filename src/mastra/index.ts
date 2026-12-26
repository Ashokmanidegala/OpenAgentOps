import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { Mastra } from '@mastra/core'
import { LibSQLStore } from '@mastra/libsql'
import { PostgresStore } from '@mastra/pg'
import { Memory } from '@mastra/memory'
import { services } from './config/services.ts'
import { createAgents } from './agents/index.ts'
import { listDevopsMcpTools, projectRoot } from './mcp/client.ts'
import { devopsMcpServer } from './mcp/server.ts'
import { changeWorkflow } from './workflows/change-workflow.ts'
import { incidentWorkflow } from './workflows/incident-workflow.ts'
import { repoToProductionWorkflow } from './workflows/repo-to-production-workflow.ts'
import {
  uiApproveRoute,
  uiAssetRoute,
  uiBundleRoute,
  uiJenkinsfileRoute,
  uiPageRoute,
  uiRunRoute,
  uiStatusRoute,
} from './ui/routes.ts'

export { disconnectMcp, listDevopsMcpTools } from './mcp/client.ts'
export { devopsMcpServer } from './mcp/server.ts'

// Persistence selection:
// - DATABASE_URL set → PostgreSQL via @mastra/pg (storage + memory + vectors)
// - DATABASE_URL unset → local LibSQL file in .data/ (zero setup, default)
// The LibSQL path is absolute and outside `.mastra/` (Mastra dev owns that
// folder for build output).
const storage = services.database
  ? new PostgresStore({
      id: 'openagentops',
      connectionString: services.database,
      pipeline: true,
    })
  : (() => {
      const localDbPath = path.join(projectRoot, '.data', 'openagentops.db')
      mkdirSync(path.dirname(localDbPath), { recursive: true })
      return new LibSQLStore({
        id: 'openagentops',
        url: `file:${localDbPath.replace(/\\/g, '/')}`,
      })
    })()

// Shared Memory for all agents: thread history, working memory and
// thread branching (Studio) persist in the same store (Postgres or LibSQL).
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
  // React product UI at /ui (repo → production pipeline front-end),
  // built assets served from frontend/dist when present.
  server: {
    apiRoutes: [
      uiPageRoute, uiAssetRoute, uiRunRoute, uiStatusRoute,
      uiApproveRoute, uiBundleRoute, uiJenkinsfileRoute,
    ],
  },
})

export { memory }
