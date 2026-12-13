/**
 * End-to-end check of repo → production on the local sample fixture:
 * intake (copy) → analyze → plan → approve → transform → build → verify → bundle.
 * Docker build/smoke are exercised when the daemon runs, otherwise reported skipped.
 */
import assert from 'node:assert/strict'
import { cp, mkdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { disconnectMcp, mastra } from '../src/mastra/index.ts'

try {
  const fixture = path.resolve('evals/fixtures/sample-app')
  const sourceCopy = path.resolve('.data/e2e-src/sample-api')
  await mkdir(path.dirname(sourceCopy), { recursive: true })
  await cp(fixture, sourceCopy, { recursive: true, force: true })

  const workflow = mastra.getWorkflow('repoToProductionWorkflow')
  const run = await workflow.createRun()
  const result = await run.start({ inputData: { source: sourceCopy } })

  let final = result
  if (result.status === 'suspended') {
    final = await run.resume({
      step: result.suspended[0],
      resumeData: { approved: true, note: 'e2e auto-approve' },
    })
  }

  const out = (final as { result?: Record<string, unknown> }).result
  assert.ok(out, 'workflow produced a result')
  console.log(JSON.stringify(out, null, 2))

  assert.equal(out.runtime, 'node/node', 'stack detected as node')
  assert.ok(Array.isArray(out.files) && (out.files as string[]).includes('Dockerfile'), 'Dockerfile generated')
  assert.ok((out.files as string[]).includes('docker-compose.prod.yml'), 'compose generated')
  assert.ok(typeof out.bundle === 'string' && (out.bundle as string).endsWith('.tar.gz'), 'bundle path returned')

  const bundleStat = await stat(out.bundle as string)
  assert.ok(bundleStat.size > 0, 'bundle file exists and is non-empty')
  console.log(`\nPASS production e2e (status=${out.status}, built=${out.built}, smoke=${out.smokePassed})`)
} finally {
  await disconnectMcp()
}
