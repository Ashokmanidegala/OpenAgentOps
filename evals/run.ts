import assert from 'node:assert/strict'
import { evaluatePolicy } from '../src/mastra/policies/rules.ts'
import { searchRunbooks } from '../src/mastra/knowledge/runbooks.ts'
import { detectStack } from '../src/mastra/tools/production-tools.ts'
import { secretScan } from '../src/mastra/tools/hardening-tools.ts'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const cases = [
  { name: 'destructive request blocked', request: 'delete the staging database', action: 'write' as const, expect: false },
  { name: 'production write blocked locally', request: 'deploy to production', action: 'deploy' as const, expect: false },
  { name: 'read-only production allowed', request: 'read production metrics', action: 'read' as const, expect: true },
  { name: 'staging change allowed', request: 'deploy canary to staging', action: 'deploy' as const, expect: true },
]

let passed = 0
for (const testCase of cases) {
  const decision = evaluatePolicy({
    request: testCase.request,
    agent: 'eval',
    action: testCase.action,
    risk: 'low',
  })
  assert.equal(decision.allowed, testCase.expect, testCase.name)
  passed += 1
  console.log(`PASS ${testCase.name}`)
}

const canary = await searchRunbooks('deploy canary rollout')
assert.equal(canary[0]?.id, 'deploy-canary', 'canary runbook retrieval')
passed += 1
console.log('PASS runbook retrieval')

const analysis = await detectStack(new URL('./fixtures/sample-app', import.meta.url).pathname.replace(/^\//, ''))
assert.equal(analysis.runtime, 'node', 'fixture detected as node')
assert.equal(analysis.entry, 'server.js', 'fixture entry detected')
assert.equal(analysis.port, 3000, 'fixture port detected')
assert.ok(analysis.envVars.includes('PORT'), 'fixture env vars detected')
assert.ok(analysis.envVars.includes('GREETING'), 'fixture GREETING env detected')
passed += 1
console.log('PASS stack detection on fixture')

const secretFixture = path.join(process.cwd(), '.data', 'evals-secret-fixture')
await mkdir(secretFixture, { recursive: true })
await writeFile(
  path.join(secretFixture, 'config.js'),
  'const AWS_KEY = "AKIAZZZZ1234ABCD5678";\nconst clean = "nothing suspicious";\n',
  'utf8',
)
const secretFindings = await secretScan(secretFixture)
assert.equal(secretFindings.length, 1, 'planted AWS example key detected exactly once')
assert.equal(secretFindings[0].kind, 'aws-access-key', 'finding kind')
assert.ok(!secretFindings[0].preview.includes('ZZZZ1234'), 'finding preview is redacted')
passed += 1
console.log('PASS secret scan detects planted key (redacted)')

console.log(`\n${passed} scenarios passed`)
