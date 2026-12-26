/**
 * Verifies MCP is connected to the agents:
 * 1. the DevOps MCP server starts over stdio and lists every expected tool
 * 2. tools execute through MCP and return structured output
 * 3. every registered pipeline agent actually carries MCP tools
 *
 * Run: npm run check:mcp
 */
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { disconnectMcp, listDevopsMcpTools, mastra } from '../src/mastra/index.ts'

try {
  const tools = await listDevopsMcpTools()
  const expected = [
    'devops_inspect-repo',
    'devops_review-diff',
    'devops_tofu-plan',
    'devops_build-image',
    'devops_trivy-scan',
    'devops_gitops-change',
    'devops_cost-report',
    'devops_search-runbooks',
    'devops_clone-repo',
    'devops_detect-stack',
    'devops_generate-production',
    'devops_docker-build',
    'devops_smoke-test',
    'devops_create-bundle',
    'devops_trivy-image-scan',
    'devops_secret-scan',
    'devops_generate-hardening',
    'devops_generate-ci',
    'devops_push-pr',
    'devops_deploy-aws',
    'devops_aws-status',
    'devops_run-quality-checks',
    'devops_docker-hub-push',
    'devops_deploy-ec2',
    'devops_deploy-local-cloudflare',
  ]
  for (const name of expected) {
    assert.ok(tools[name], `MCP tool present: ${name}`)
    console.log(`PASS mcp tool listed: ${name}`)
  }

  type Executable = { execute: (input: unknown) => Promise<unknown> }
  const inspect = tools['devops_inspect-repo'] as Executable
  const branch = (await inspect.execute({ command: 'branch' })) as {
    command: string
    output: string
    ok: boolean
  }
  assert.equal(branch.ok, true, 'inspect-repo executes over MCP')
  console.log(`PASS mcp tool executed: inspect-repo -> "${branch.output}"`)

  const search = tools['devops_search-runbooks'] as Executable
  const found = (await search.execute({ query: 'deploy canary' })) as {
    results: Array<{ id: string }>
  }
  assert.ok(found.results.length > 0, 'search-runbooks returns results over MCP')
  console.log(`PASS mcp tool executed: search-runbooks -> ${found.results[0].id}`)

  const generateCi = tools['devops_generate-ci'] as Executable
  const ciWorkspace = path.resolve('.data/mcp-generate-ci-fixture')
  await mkdir(ciWorkspace, { recursive: true })
  const generated = (await generateCi.execute({
    workspace: ciWorkspace,
    analysis: {
      runtime: 'node', framework: 'express', entry: 'server.js', port: 3000,
      serviceName: 'mcp-demo', envVars: ['PORT'], signals: ['package.json'],
      hasDockerfile: false, startCommand: 'node server.js',
    },
    source: 'https://github.com/octocat/hello-world',
  })) as { files: Array<{ path: string; description: string }> }
  assert.equal(generated.files[0]?.path, 'Jenkinsfile', 'generate-ci over MCP produces a Jenkinsfile')
  const jenkinsfile = await readFile(path.join(ciWorkspace, 'Jenkinsfile'), 'utf8')
  assert.ok(jenkinsfile.includes('pipeline {'), 'generated Jenkins pipeline is declarative')
  console.log('PASS mcp tool executed: generate-ci -> Jenkinsfile (Jenkins pipeline)')

  for (const id of [
    'supervisor',
    'repository-analysis',
    'code-review',
    'testing-quality',
    'security',
    'build-package',
    'registry-publisher',
    'deploy',
  ]) {
    const agent = mastra.getAgentById(id)
    const agentTools = await agent.listTools()
    const names = Object.keys(agentTools)
    assert.ok(
      names.some((n) => n.startsWith('devops_')),
      `${id} agent has MCP tools (got: ${names.join(', ') || 'none'})`,
    )
    console.log(`PASS agent wired to MCP: ${id} [${names.join(', ')}]`)
  }

  console.log('\nMCP connection verified: server -> client -> all 8 pipeline agents')
} finally {
  await disconnectMcp()
}
