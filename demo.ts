/**
 * End-to-end demo of both workflows, including suspended approval gates.
 * Run: npm run demo
 */
import { disconnectMcp, mastra } from './src/mastra/index.ts'

const request =
  process.env.REQUEST ?? process.argv.slice(2).join(' ') ?? 'Show me the repository status'

async function runChangeDemo() {
  const workflow = mastra.getWorkflow('changeWorkflow')
  const run = await workflow.createRun()
  const result = await run.start({ inputData: { request } })

  if (result.status === 'suspended') {
    console.log('\nChange approval required:', result.suspendPayload)
    return run.resume({
      step: result.suspended[0],
      resumeData: { approved: true, note: 'Approved from local demo' },
    })
  }
  return result
}

async function runIncidentDemo() {
  const workflow = mastra.getWorkflow('incidentWorkflow')
  const run = await workflow.createRun()
  const result = await run.start({
    inputData: { alert: 'HighErrorRate on payments-api', severity: 'low' },
  })

  if (result.status === 'suspended') {
    return run.resume({
      step: result.suspended[0],
      resumeData: { approved: true },
    })
  }
  return result
}

const changeResult = await runChangeDemo()
console.log('\n=== CHANGE WORKFLOW ===\n', JSON.stringify(changeResult.result ?? changeResult, null, 2))

const incidentResult = await runIncidentDemo()
console.log('\n=== INCIDENT WORKFLOW ===\n', JSON.stringify(incidentResult.result ?? incidentResult, null, 2))

await disconnectMcp()
