import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { runbooksDir } from '../config/services.ts'

export type Runbook = {
  id: string
  title: string
  tags: string[]
  body: string
}

/** Loads local markdown runbooks. Swap for Qdrant + embeddings in the AWS profile. */
export async function loadRunbooks(): Promise<Runbook[]> {
  const dir = fileURLToPath(runbooksDir)
  const files = await readdir(dir).catch(() => [])
  const runbooks: Runbook[] = []

  for (const file of files) {
    if (!file.endsWith('.md')) continue
    const text = await readFile(path.join(dir, file), 'utf8')
    const title = text.match(/^#\s+(.+)$/m)?.[1] ?? file
    const tags = text.match(/^Tags:\s*(.+)$/m)?.[1]?.split(',').map((t) => t.trim()) ?? []
    runbooks.push({ id: file.replace(/\.md$/, ''), title, tags, body: text })
  }
  return runbooks
}

/** Small deterministic retriever — no embedding model needed on 8 GB RAM. */
export async function searchRunbooks(query: string, limit = 2): Promise<Runbook[]> {
  const runbooks = await loadRunbooks()
  const normalized = query.replace(/([a-z])([A-Z])/g, '$1 $2')
  const terms = normalized.toLowerCase().split(/\W+/).filter((t) => t.length > 2)
  const scored = runbooks.map((runbook) => {
    const haystack = `${runbook.title} ${runbook.tags.join(' ')} ${runbook.body}`.toLowerCase()
    const score = terms.reduce((total, term) => total + (haystack.includes(term) ? 1 : 0), 0)
    return { runbook, score }
  })
  return scored
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.runbook)
}

export const runbookSearchTool = createTool({
  id: 'search-runbooks',
  description: 'Retrieve the most relevant operational runbooks for a task or incident.',
  inputSchema: z.object({ query: z.string() }),
  outputSchema: z.object({
    results: z.array(
      z.object({ id: z.string(), title: z.string(), excerpt: z.string() }),
    ),
  }),
  execute: async ({ query }) => {
    // Vector search first (LibSQL/Qdrant + Gemini embeddings), keyword fallback.
    // Dynamic import avoids a module cycle with rag.ts.
    const { searchRunbooksHybrid } = await import('./rag.ts')
    const results = await searchRunbooksHybrid(query)
    return {
      results: results.map((runbook) => ({
        id: runbook.id,
        title: runbook.title,
        excerpt: runbook.body.slice(0, 600),
      })),
    }
  },
})
