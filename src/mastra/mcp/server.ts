import { MCPServer } from '@mastra/mcp'
import {
  buildImageTool,
  costTool,
  gitopsChangeTool,
  tofuPlanTool,
  trivyScanTool,
} from '../tools/devops-tools.ts'
import { inspectRepoTool } from '../tools/inspect-repo.ts'
import { reviewDiffTool } from '../tools/code-review.ts'
import {
  cloneRepoTool,
  createBundleTool,
  detectStackTool,
  dockerBuildTool,
  generateProductionTool,
  smokeTestTool,
} from '../tools/production-tools.ts'
import { runbookSearchTool } from '../knowledge/runbooks.ts'
import {
  generateHardeningTool,
  secretScanTool,
  trivyImageScanTool,
} from '../tools/hardening-tools.ts'
import { generateCiTool, pushPrTool } from '../tools/delivery-tools.ts'
import { awsStatusTool, deployAwsTool } from '../tools/aws-tools.ts'
import { runQualityChecksTool } from '../tools/quality-tools.ts'
import {
  deployEc2Tool,
  deployLocalCloudflareTool,
  dockerHubPushTool,
} from '../tools/pipeline-tools.ts'

/**
 * The OpenAgentOps DevOps toolbox, exposed over MCP.
 *
 * Registered on the Mastra instance (served at /api/mcp/devops/mcp when the
 * server runs) and also runnable over stdio via ./stdio.ts so the MCPClient
 * in ./client.ts can load these very tools back into the agents.
 */
export const devopsMcpServer = new MCPServer({
  id: 'openagentops-devops',
  name: 'OpenAgentOps DevOps',
  version: '0.1.0',
  tools: {
    'inspect-repo': inspectRepoTool,
    'review-diff': reviewDiffTool,
    'tofu-plan': tofuPlanTool,
    'build-image': buildImageTool,
    'trivy-scan': trivyScanTool,
    'gitops-change': gitopsChangeTool,
    'cost-report': costTool,
    'search-runbooks': runbookSearchTool,
    'clone-repo': cloneRepoTool,
    'detect-stack': detectStackTool,
    'generate-production': generateProductionTool,
    'docker-build': dockerBuildTool,
    'smoke-test': smokeTestTool,
    'create-bundle': createBundleTool,
    'trivy-image-scan': trivyImageScanTool,
    'secret-scan': secretScanTool,
    'generate-hardening': generateHardeningTool,
    'generate-ci': generateCiTool,
    'push-pr': pushPrTool,
    'deploy-aws': deployAwsTool,
    'aws-status': awsStatusTool,
    'run-quality-checks': runQualityChecksTool,
    'docker-hub-push': dockerHubPushTool,
    'deploy-ec2': deployEc2Tool,
    'deploy-local-cloudflare': deployLocalCloudflareTool,
  },
})
