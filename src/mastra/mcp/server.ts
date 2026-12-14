import { MCPServer } from '@mastra/mcp'
import {
  buildImageTool,
  costTool,
  gitopsChangeTool,
  sloTool,
  tofuPlanTool,
  trivyScanTool,
} from '../tools/devops-tools.ts'
import { inspectRepoTool } from '../tools/inspect-repo.ts'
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
import {
  generateArgoCdTool,
  generateCiTool,
  pushPrTool,
} from '../tools/delivery-tools.ts'
import { awsStatusTool, deployAwsTool } from '../tools/aws-tools.ts'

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
    'tofu-plan': tofuPlanTool,
    'build-image': buildImageTool,
    'trivy-scan': trivyScanTool,
    'gitops-change': gitopsChangeTool,
    'query-slo': sloTool,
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
    'generate-argocd': generateArgoCdTool,
    'push-pr': pushPrTool,
    'deploy-aws': deployAwsTool,
    'aws-status': awsStatusTool,
  },
})
