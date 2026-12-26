import { Agent } from '@mastra/core/agent'
import type { Memory } from '@mastra/memory'
import { modelFor } from '../config/model.ts'
import { pickMcpTools, type McpTools } from '../mcp/client.ts'
import { inspectRepoTool } from '../tools/inspect-repo.ts'
import { reviewDiffTool } from '../tools/code-review.ts'

export function createCodeReviewAgent(mcpTools: McpTools = {}, memory?: Memory) {
  return new Agent({
    id: 'code-review',
    name: 'Code Review',
    description: 'Reviews the current git diff for risks and suggests checks. Read-only.',
    instructions: `You review code changes. Call the diff review tool once, choosing the scope that matches the request (working-tree for uncommitted changes, staged, or last-commit). Optionally use the repository inspection tool once for recent-log context. Return three short sections: Summary (files changed, from the stat output), Risks (sensitive files such as .env or credentials, auth/config changes, very large diffs, behaviour changes with no visible tests), Suggested checks (commands a human or testing step should run). If the diff is empty, say there is nothing to review. Never edit files, commit, or claim tests pass — you did not run them.`,
    model: modelFor('WORKER_MODEL'),
    memory,
    tools: pickMcpTools(
      mcpTools,
      ['review-diff', 'inspect-repo'],
      { reviewDiffTool, inspectRepoTool },
    ) as never,
  })
}
