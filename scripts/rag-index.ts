/**
 * Index runbooks into the vector store (LibSQL by default, Qdrant if
 * QDRANT_URL is set). Run: npm run rag:index
 */
import { indexRunbooks } from '../src/mastra/knowledge/rag.ts'

const result = await indexRunbooks()
console.log(`Indexed ${result.chunks} chunks from ${result.runbooks} runbooks (dim=${result.dimension}, store=${result.store})`)
