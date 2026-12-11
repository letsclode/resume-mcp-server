'use strict';

const path = require('node:path');

require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

const { loadConfig } = require('./src/config');
const { createApp } = require('./src/httpApp');
const { createServices } = require('./src/services');

const config = loadConfig();
const app = createApp(createServices({ config }));

app.listen(config.port, config.host, (err) => {
  if (err) throw err;
  const base = `http://${config.host}:${config.port}`;
  console.log(`Resume MCP server listening on ${base}`);
  console.log(`  MCP (Streamable HTTP): ${base}/mcp`);
  console.log('  REST: POST /upload-resume, /ask, /send-email');
});
