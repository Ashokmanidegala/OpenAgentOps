import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { LibSQLVector } from '@mastra/libsql'
import { QdrantVector } from '@mastra/qdrant'
import { projectRoot } from '../mcp/client.ts'

export const RUNBOOK_INDEX = 'runbooks'

export type VectorStore = LibSQLVector | QdrantVector

/**
 * Vector store selection:
 * - QDRANT_URL set → Qdrant (docker compose profile `vector`)
 * - otherwise → LibSQLVector in the local .data DB (zero extra services/RAM)
 */
export function getVectorStore(): VectorStore {
  const qdrantUrl = process.env.QDRANT_URL
  if (qdrantUrl) {
    return new QdrantVector({ id: 'openagentops-qdrant', url: qdrantUrl })
  }
  const dbPath = path.join(projectRoot, '.data', 'openagentops.db')
  mkdirSync(path.dirname(dbPath), { recursive: true })
  return new LibSQLVector({
    id: 'openagentops-vectors',
    url: `file:${dbPath.replace(/\\/g, '/')}`,
  })
}
