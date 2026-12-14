/**
 * Demo of the repo → production workflow.
 * Usage: npm run demo:repo            (uses SOURCE from .env or default)
 *        npm run demo:repo -- https://github.com/user/repo
 *        npm run demo:repo -- ./path/to/project
 */
import { disconnectMcp, mastra } from './src/mastra/index.ts'

const source =
  process.argv.slice(2).join(' ') || process.env.SOURCE || './evals/fixtures/sample-app'

try {
  const workflow = mastra.getWorkflow('repoToProductionWorkflow')
  const run = await workflow.createRun()
  const result = await run.start({
    inputData: {
      source,
      openPr: process.env.OPEN_PR === 'true',
      deployAws: process.env.DEPLOY_AWS === 'true',
    },
  })

  if (result.status === 'suspended') {
    console.log('\nApproval required:', result.suspendPayload)
    const resumed = await run.resume({
      step: result.suspended[0],
      resumeData: { approved: true, note: 'Approved from demo-repo' },
    })
    console.log('\n=== REPO → PRODUCTION ===\n', JSON.stringify(resumed.result ?? resumed, null, 2))
  } else {
    console.log('\n=== REPO → PRODUCTION ===\n', JSON.stringify(result.result ?? result, null, 2))
  }
} finally {
  await disconnectMcp()
}
