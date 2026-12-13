import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { runbookSearchTool } from '../knowledge/runbooks.ts'
import { trivyScanTool } from '../tools/devops-tools.ts'
import { secretScanTool, trivyImageScanTool } from '../tools/hardening-tools.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'

export function createSecurityAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'security',
    name: 'Security',
    description: 'Checks image vulnerabilities and security runbooks.',
    instructions: `You assess security. Use the vulnerability scan tool once, the secrets scan tool once, and the runbook search tool once. You may propose a patch but never disable a policy or suppress a finding to make a check pass. Never repeat a full secret value from a finding — previews are redacted on purpose.`,
    model: modelFor('SECURITY_MODEL'),
    memory,
    tools: pickMcpTools(
      mcpTools,
      ['trivy-scan', 'trivy-image-scan', 'secret-scan', 'search-runbooks'],
      { trivyScanTool, trivyImageScanTool, secretScanTool, runbookSearchTool },
    ) as never,
  })
}
