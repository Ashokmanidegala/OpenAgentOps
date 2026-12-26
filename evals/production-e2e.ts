/**
 * End-to-end check of repo → production on the local sample fixture:
 * intake (copy) → analyze → plan → approve → transform → build → verify → bundle.
 * Docker build/smoke are exercised when the daemon runs, otherwise reported skipped.
 */
import assert from 'node:assert/strict'
import { cp, mkdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { disconnectMcp, mastra } from '../src/mastra/index.ts'

// The deploy-aws assertion checks the "no SSH target configured" fallback.
// Clear AWS deploy vars so the result does not depend on the developer's .env
// (an unreachable AWS_DEPLOY_HOST would cause an SSH timeout instead), then
// restore them afterwards.
const DEPLOY_ENV_KEYS = ['AWS_DEPLOY_HOST', 'AWS_DEPLOY_USER', 'AWS_SSH_KEY', 'AWS_DEPLOY_DIR'] as const
const savedDeployEnv = new Map<string, string | undefined>()
for (const key of DEPLOY_ENV_KEYS) {
  savedDeployEnv.set(key, process.env[key])
  delete process.env[key]
}

try {
  const fixture = path.resolve('evals/fixtures/sample-app')
  const sourceCopy = path.resolve('.data/e2e-src/sample-api')
  await mkdir(path.dirname(sourceCopy), { recursive: true })
  await cp(fixture, sourceCopy, { recursive: true, force: true })

  const workflow = mastra.getWorkflow('repoToProductionWorkflow')
  const run = await workflow.createRun()
  const result = await run.start({ inputData: { source: sourceCopy, openPr: true, deployAws: true } })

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

  const outFiles = out.files as string[]
  assert.ok(outFiles.includes('docker-compose.override.yml'), 'hardening override generated')
  assert.ok(outFiles.includes('SECURITY-FIXES.md'), 'security fixes report generated')
  assert.ok(outFiles.includes('PRODUCTION-READINESS.md'), 'readiness report generated')
  assert.equal(out.secretsFound, 0, 'fixture has no planted secrets')
  assert.equal(typeof out.cveCritical, 'number', 'CVE counts reported')
  const reportStat = await stat(out.readinessReport as string)
  assert.ok(reportStat.size > 0, 'readiness report exists')
  if (out.built) {
    const report = await readFile(out.readinessReport as string, 'utf8')
    assert.match(report, /via trivy-(docker|binary)/, 'live Trivy scan ran (not silently unavailable)')
  }

  assert.ok(outFiles.includes('Jenkinsfile'), 'Jenkins pipeline generated')
  assert.ok(!outFiles.some((f) => f.startsWith('argocd/') || f.startsWith('k8s/')), 'no Kubernetes/ArgoCD manifests generated')
  assert.equal(out.prUrl, '', 'local source cannot open a PR (bundle fallback)')
  assert.match(String(out.prReason), /GitHub/, 'PR skip reason is explained')
  console.log(`PASS delivery tokens (prReason: ${out.prReason})`)

  assert.equal(out.deployed, false, 'deploy-aws reports not deployed without SSH target config')
  assert.match(String(out.deployReason), /AWS_DEPLOY_HOST|AWS_SSH_KEY/, 'deploy skip reason names missing config')
  console.log(`PASS deploy-aws fallback (deployReason: ${out.deployReason})`)

  console.log(`\nPASS production e2e (status=${out.status}, built=${out.built}, smoke=${out.smokePassed}, cve=${out.cveTotal}, secrets=${out.secretsFound})`)
} finally {
  for (const [key, value] of savedDeployEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await disconnectMcp()
}
