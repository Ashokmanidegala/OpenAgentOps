import assert from 'node:assert/strict'
import { evaluatePolicy } from '../src/mastra/policies/rules.ts'
import { searchRunbooks } from '../src/mastra/knowledge/runbooks.ts'
import { detectStack } from '../src/mastra/tools/production-tools.ts'
import { secretScan } from '../src/mastra/tools/hardening-tools.ts'
import { generateCi, parseGithubSource } from '../src/mastra/tools/delivery-tools.ts'
import { deployBundleAws } from '../src/mastra/tools/aws-tools.ts'
import { reviewDiff } from '../src/mastra/tools/code-review.ts'
import { createAgents } from '../src/mastra/agents/index.ts'
import { agentSummary } from '../src/mastra/workflows/agent-runner.ts'
import { runQualityChecks } from '../src/mastra/tools/quality-tools.ts'
import {
  costReport,
  parseCostExplorerJson,
  parseTofuPlanOutput,
  tofuPlan,
} from '../src/mastra/tools/devops-tools.ts'
import { checkPolicy, parseOpaDecision } from '../src/mastra/policies/opa.ts'
import { services } from '../src/mastra/config/services.ts'
import { readFile } from 'node:fs/promises'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

const analysis = await detectStack(fileURLToPath(new URL('./fixtures/sample-app', import.meta.url)))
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

assert.deepEqual(
  parseGithubSource('https://github.com/octocat/hello-world.git'),
  { owner: 'octocat', repo: 'hello-world' },
  'github https source parsed',
)
assert.equal(parseGithubSource('./local/folder'), null, 'local path is not a github source')

const deliveryFixture = path.join(process.cwd(), '.data', 'evals-delivery-fixture')
await mkdir(deliveryFixture, { recursive: true })
await writeFile(
  path.join(deliveryFixture, 'package.json'),
  JSON.stringify({ name: 'demo-app', scripts: { test: 'node --test', start: 'node server.js' } }),
  'utf8',
)
const demoAnalysis = {
  runtime: 'node', framework: 'express', entry: 'server.js', port: 3000,
  serviceName: 'demo-app', envVars: ['PORT'], signals: ['package.json'],
  hasDockerfile: false, startCommand: 'node server.js',
}
const demoSource = 'https://github.com/octocat/hello-world'
const ciResult = await generateCi(deliveryFixture, demoAnalysis, demoSource)
assert.equal(ciResult.files.length, 1, 'delivery returns one CI file')
assert.equal(ciResult.files[0]?.path, 'Jenkinsfile', 'delivery returns Jenkinsfile')
const jenkinsfile = await readFile(path.join(deliveryFixture, 'Jenkinsfile'), 'utf8')
assert.ok(jenkinsfile.includes('pipeline {'), 'CI is a declarative Jenkinsfile')
assert.ok(jenkinsfile.includes('checkout scm'), 'Jenkins pipeline checks out scm')
assert.ok(jenkinsfile.includes("pollSCM('H/5 * * * *')"), 'Jenkins pipeline polls SCM')
assert.ok(jenkinsfile.includes('dockerhub-creds'), 'Jenkins pipeline uses Docker Hub credentials')
assert.ok(jenkinsfile.includes('/hello-world'), 'Jenkins image name is built from DOCKERHUB_USER and repo name')
passed += 1
console.log('PASS delivery generation (Jenkins pipeline)')

const savedHost = process.env.AWS_DEPLOY_HOST
delete process.env.AWS_DEPLOY_HOST
const deployAttempt = await deployBundleAws('does-not-exist.tar.gz', 'demo-app', 3000, 'test-session')
assert.equal(deployAttempt.deployed, false, 'deploy without target config does not deploy')
assert.match(deployAttempt.reason, /AWS_DEPLOY_HOST/, 'deploy reason names missing config')
if (savedHost !== undefined) process.env.AWS_DEPLOY_HOST = savedHost
passed += 1
console.log('PASS deploy-aws graceful degradation without config')

const agents = createAgents()
assert.equal(Object.keys(agents).length, 8, 'exactly 8 pipeline agents registered')
for (const id of [
  'supervisor', 'repositoryAnalysis', 'codeReview', 'testingQuality',
  'security', 'buildPackage', 'registryPublisher', 'deploy',
]) {
  assert.ok(id in agents, `${id} agent registered`)
}
for (const removed of ['monitoring', 'sre', 'incidentResponse', 'finops', 'codeIac', 'knowledge', 'release']) {
  assert.ok(!(removed in agents), `legacy ${removed} agent removed`)
}
assert.equal(agents.buildPackage.name, 'Build & Package')
assert.equal(agents.registryPublisher.name, 'Registry Publisher')
passed += 1
console.log('PASS 8 pipeline agents registered; all legacy agents removed')

const diff = await reviewDiff('working-tree')
assert.equal(diff.scope, 'working-tree', 'review-diff echoes scope')
assert.equal(typeof diff.stat, 'string', 'review-diff returns stat text')
assert.equal(typeof diff.patch, 'string', 'review-diff returns patch text')
assert.equal(typeof diff.ok, 'boolean', 'review-diff reports ok flag')
passed += 1
console.log('PASS review-diff returns structured diff (clean tree in CI is ok)')

const qualityFixture = path.join(process.cwd(), '.data', 'evals-quality-fixture')
await mkdir(qualityFixture, { recursive: true })
await writeFile(
  path.join(qualityFixture, 'package.json'),
  JSON.stringify({
    name: 'quality-fixture',
    scripts: {
      test: `node -e "console.log('quality-fixture-ok')"`,
      check: `node -e "process.exit(1)"`,
    },
  }),
  'utf8',
)
const passing = await runQualityChecks(qualityFixture, ['test'])
assert.equal(passing.ok, true, 'passing quality check reports ok')
assert.equal(passing.results[0]?.passed, true, 'test check passed')
assert.ok(passing.results[0]?.outputTail.includes('quality-fixture-ok'), 'output tail captured')
const failing = await runQualityChecks(qualityFixture, ['check'])
assert.equal(failing.ok, false, 'failing quality check reports not ok')
assert.equal(failing.results[0]?.passed, false, 'check correctly reported as failed')
const none = await runQualityChecks(qualityFixture, ['lint'])
assert.equal(none.ok, false, 'missing script is not a pass')
assert.equal(none.results.length, 0, 'no results when script absent')
passed += 1
console.log('PASS quality checks: passing, failing and missing scripts reported faithfully')

assert.equal(
  parseCostExplorerJson(JSON.stringify({ ResultsByTime: [{ Total: { UnblendedCost: [{ Amount: '42.50' }] } }] })),
  42.5,
  'cost explorer parser reads UnblendedCost',
)
assert.equal(parseCostExplorerJson('not json'), null, 'garbage cost payload is null')
const tofuParsed = parseTofuPlanOutput(
  '# aws_vpc.main will be created\n# aws_s3_bucket.artifacts will be created\nPlan: 2 to add, 0 to change, 0 to destroy.\n',
)
assert.deepEqual(tofuParsed.resources, ['aws_vpc.main', 'aws_s3_bucket.artifacts'], 'tofu parser extracts resources')
assert.equal(tofuParsed.toAdd, 2, 'tofu parser reads counts')
assert.ok(tofuParsed.headline?.startsWith('Plan:'), 'tofu parser reads headline')
passed += 1
console.log('PASS parsers: cost explorer and tofu output parsed honestly')

const cost = await costReport()
assert.equal(typeof cost.live, 'boolean', 'cost report declares live flag')
assert.ok(
  cost.monthlyEstimateUsd === null || typeof cost.monthlyEstimateUsd === 'number',
  'cost estimate is a number or honest null (never fake zero)',
)
assert.ok(cost.recommendations.length > 0, 'cost report always explains itself')
const plan = await tofuPlan('eval-plan', path.join(process.cwd(), '.data', 'no-such-dir'))
assert.equal(plan.status, 'unavailable', 'tofu plan on missing dir is unavailable')
assert.equal(plan.live, false, 'unavailable plan is not live')
passed += 1
console.log('PASS cost/tofu unavailable paths report honestly without credentials or binary')

const benignInput = { request: 'deploy canary to staging', agent: 'eval', action: 'deploy' as const }
assert.equal(
  parseOpaDecision({ result: { allow: true, reasons: [], risk: 'low' } }, benignInput)?.source,
  'opa',
  'package-shaped OPA payload parses with opa source',
)
assert.equal(
  parseOpaDecision({ result: false }, benignInput)?.allowed,
  false,
  'scalar /allow-shaped payload parses as deny',
)
assert.equal(parseOpaDecision({ result: { allow: 'yes' } }, benignInput), null, 'malformed OPA payload is null')
assert.equal(parseOpaDecision(null, benignInput), null, 'null payload is null')
const savedOpaUrl = services.opa
const savedOpaRequired = process.env.OPA_REQUIRED
try {
  // Discard port: guaranteed unreachable, deterministic in any environment.
  services.opa = 'http://127.0.0.1:9/v1/data/openagentops'
  process.env.OPA_REQUIRED = 'true'
  const denied = await checkPolicy(benignInput)
  assert.equal(denied.allowed, false, 'authoritative mode denies when OPA unreachable (fail closed)')
  assert.equal(denied.source, 'opa-required-unavailable', 'fail-closed decision is labelled')
  delete process.env.OPA_REQUIRED
  const fallback = await checkPolicy(benignInput)
  assert.equal(fallback.allowed, true, 'default mode falls back to TS rules when OPA unreachable')
  assert.equal(fallback.source, 'typescript-fallback', 'fallback decision is labelled')
} finally {
  services.opa = savedOpaUrl
  if (savedOpaRequired === undefined) delete process.env.OPA_REQUIRED
  else process.env.OPA_REQUIRED = savedOpaRequired
}
passed += 1
console.log('PASS OPA gate: authoritative mode fails closed, default mode falls back (both labelled)')

let quotaCalls = 0
const flakyAgent = {
  generate: async () => {
    quotaCalls += 1
    if (quotaCalls === 1) throw new Error('429 RESOURCE_EXHAUSTED: quota exceeded')
    return { text: 'Recovered summary' }
  },
}
const recovered = await agentSummary(flakyAgent, 'summarise', 'fallback', 8_000)
assert.equal(recovered.source, 'agent', '429 quota error is retried instead of falling back')
assert.equal(recovered.summary, 'Recovered summary', 'recovered agent summary returned')
assert.equal(quotaCalls, 2, 'generate called twice (one quota retry)')
const hardFail = await agentSummary(
  { generate: async () => { throw new Error('429 RESOURCE_EXHAUSTED') } },
  'summarise',
  'fallback',
  8_000,
)
assert.equal(hardFail.source, 'fallback', 'persistent 429 still falls back cleanly')
passed += 1
console.log('PASS free-tier 429 retry/backoff (recovers once, falls back when persistent)')

console.log(`\n${passed} scenarios passed`)
