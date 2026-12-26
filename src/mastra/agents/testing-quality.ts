import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'
import { detectStackTool } from '../tools/production-tools.ts'
import { runQualityChecksTool } from '../tools/quality-tools.ts'

export function createTestingQualityAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'testing-quality',
    name: 'Testing & Quality',
    description: 'Validates application quality by running allowlisted test/lint/typecheck scripts.',
    instructions: `You validate application quality. If the workspace runtime is unknown, use the stack detection tool at most once. Then call the quality checks tool once with the workspace path (optionally naming specific checks). Report per-check results faithfully: check name, pass/fail, exit code, and the key lines of the output tail. If no checks were found or the tool reports ok=false, say validation did not pass — never claim quality is verified without a passing tool result. You may suggest likely fixes, but never edit code, install dependencies, or run commands outside the quality checks tool.`,
    model: modelFor('WORKER_MODEL'),
    memory,
    tools: pickMcpTools(
      mcpTools,
      ['run-quality-checks', 'detect-stack'],
      { runQualityChecksTool, detectStackTool },
    ) as never,
  })
}
