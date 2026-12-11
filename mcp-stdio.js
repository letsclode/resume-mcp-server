#!/usr/bin/env node
'use strict';

// stdout carries the MCP protocol, so anything else a library prints there
// (pdf.js warnings, for example) would corrupt it. Send it to stderr instead.
console.log = (...args) => console.error(...args);

const path = require('node:path');

// MCP clients start this from any folder, so load .env from next to this file.
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { loadConfig } = require('./src/config');
const { createMcpServer } = require('./src/mcpServer');
const { createServices } = require('./src/services');

async function main() {
  const services = createServices({ config: loadConfig() });
  // Local files may be loaded here: this process runs on the user's own machine.
  const server = createMcpServer(services, { allowFilePaths: true });
  await server.connect(new StdioServerTransport());
  console.error('resume-mcp-server is running on stdio');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
