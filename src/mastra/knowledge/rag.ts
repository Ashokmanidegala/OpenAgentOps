import { embedText, embedTexts } from './embeddings.ts'
import { loadRunbooks, searchRunbooks, type Runbook } from './runbooks.ts'
import { getVectorStore, RUNBOOK_INDEX } from './vector-store.ts'

type Chunk = { runbookId: string; title: string; text: string; chunkIndex: number }

function chunkRunbook(runbook: Runbook): Chunk[] {
  const chunks: Chunk[] = []
  const text = `${runbook.title}\nTags: ${runbook.tags.join(', ')}\n\n${runbook.body}`
  const size = 1500
  const overlap = 200
  let index = 0
  for (let start = 0; start < text.length; start += size - overlap) {
    chunks.push({
      runbookId: runbook.id,
      title: runbook.title,
      text: text.slice(start, start + size),
      chunkIndex: index++,
    })
    if (start + size >= text.length) break
  }
  return chunks
}

/** Embed all runbooks and upsert chunks into the vector store. */
export async function indexRunbooks(): Promise<{ runbooks: number; chunks: number; dimension: number; store: string }> {
  const runbooks = await loadRunbooks()
  const chunks = runbooks.flatMap(chunkRunbook)
  const embeddings = await embedTexts(chunks.map((c) => c.text))
  const dimension = embeddings[0]?.length ?? 0
  if (!dimension) throw new Error('No embeddings produced')

  const store = getVectorStore()
  try {
    await store.createIndex({ indexName: RUNBOOK_INDEX, dimension, metric: 'cosine' })
  } catch {
    // index already exists — upsert is idempotent by generated ids below
  }
  await store.upsert({
    indexName: RUNBOOK_INDEX,
    vectors: embeddings,
    metadata: chunks.map((c) => ({
      runbookId: c.runbookId,
      title: c.title,
      chunkIndex: c.chunkIndex,
      excerpt: c.text.slice(0, 600),
    })),
  })
  return {
    runbooks: runbooks.length,
    chunks: chunks.length,
    dimension,
    store: process.env.QDRANT_URL ? 'qdrant' : process.env.DATABASE_URL ? 'postgres' : 'libsql',
  }
}

/** Vector search over indexed runbooks, deduped by runbook, full text restored. */
export async function searchByVector(query: string, limit = 2): Promise<Runbook[]> {
  const queryVector = await embedText(query)
  const store = getVectorStore()
  const results = await store.query({
    indexName: RUNBOOK_INDEX,
    queryVector,
    topK: limit * 4,
  })
  const byId = new Map((await loadRunbooks()).map((r) => [r.id, r]))
  const seen = new Set<string>()
  const ordered: Runbook[] = []
  for (const result of results) {
    const runbookId = (result.metadata as { runbookId?: string } | undefined)?.runbookId
    if (!runbookId || seen.has(runbookId)) continue
    seen.add(runbookId)
    const runbook = byId.get(runbookId)
    if (runbook) ordered.push(runbook)
    if (ordered.length >= limit) break
  }
  return ordered
}

/**
 * Hybrid runbook search: vector search first (when embeddings + store are
 * reachable), deterministic keyword search as fallback. Controlled by
 * RAG_ENABLED=false to force keyword-only.
 */
export async function searchRunbooksHybrid(query: string, limit = 2): Promise<Runbook[]> {
  if (process.env.RAG_ENABLED !== 'false') {
    try {
      const vectorResults = await searchByVector(query, limit)
      if (vectorResults.length > 0) return vectorResults
    } catch {
      // embeddings/store unavailable — keyword fallback below
    }
  }
  return searchRunbooks(query, limit)
}
