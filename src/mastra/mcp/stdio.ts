#!/usr/bin/env node
import { devopsMcpServer } from './server.ts'

devopsMcpServer.startStdio().catch((error) => {
  console.error('Failed to start MCP server:', error)
  process.exit(1)
})
