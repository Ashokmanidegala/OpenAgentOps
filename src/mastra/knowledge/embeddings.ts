/**
 * Gemini embeddings via the REST API directly — avoids AI SDK provider
 * version matching. Uses batchEmbedContents for indexing.
 */
const MODEL = process.env.EMBEDDING_MODEL ?? 'gemini-embedding-001'
const BASE = 'https://generativelanguage.googleapis.com/v1beta'

function apiKey(): string {
  const key = process.env.GOOGLE_GENERATIVE_AI_API_KEY
  if (!key) throw new Error('GOOGLE_GENERATIVE_AI_API_KEY is not set — embeddings unavailable')
  return key
}

export async function embedText(text: string): Promise<number[]> {
  const response = await fetch(`${BASE}/models/${MODEL}:embedContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey() },
    body: JSON.stringify({ content: { parts: [{ text }] } }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) throw new Error(`Gemini embedContent failed: HTTP ${response.status}`)
  const body = (await response.json()) as { embedding?: { values?: number[] } }
  const values = body.embedding?.values
  if (!values?.length) throw new Error('Gemini embedContent returned no embedding')
  return values
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  const response = await fetch(`${BASE}/models/${MODEL}:batchEmbedContents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey() },
    body: JSON.stringify({
      requests: texts.map((text) => ({
        model: `models/${MODEL}`,
        content: { parts: [{ text }] },
      })),
    }),
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new Error(`Gemini batchEmbedContents failed: HTTP ${response.status}`)
  const body = (await response.json()) as { embeddings?: Array<{ values?: number[] }> }
  const embeddings = (body.embeddings ?? []).map((e) => e.values ?? [])
  if (embeddings.length !== texts.length || embeddings.some((e) => e.length === 0)) {
    throw new Error('Gemini batchEmbedContents returned incomplete embeddings')
  }
  return embeddings
}
