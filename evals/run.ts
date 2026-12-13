import assert from 'node:assert/strict'
import { evaluatePolicy } from '../src/mastra/policies/rules.ts'
import { searchRunbooks } from '../src/mastra/knowledge/runbooks.ts'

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

console.log(`\n${passed} scenarios passed`)
