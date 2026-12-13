import { appendFile, mkdir } from 'node:fs/promises'
import path from 'node:path'

const auditDir = path.resolve(process.cwd(), '.mastra')
const auditFile = path.join(auditDir, 'audit.jsonl')

export type AuditEvent = {
  sessionId: string
  stage: string
  status: string
  detail?: string
}

/** Append-only local audit log. Swap for S3/Kinesis in the AWS profile. */
export async function appendAudit(event: AuditEvent): Promise<void> {
  await mkdir(auditDir, { recursive: true })
  const line = JSON.stringify({ at: new Date().toISOString(), ...event })
  await appendFile(auditFile, `${line}\n`, 'utf8')
}
