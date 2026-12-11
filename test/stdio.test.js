'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { makePdf } = require('./helpers/makePdf');

test('mcp-stdio.js runs as a separate process, as Claude Desktop starts it', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'resume-stdio-'));
  const file = path.join(dir, 'cv.pdf');
  await fs.writeFile(file, makePdf(['Jordan Reyes', 'Flutter developer']));

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(__dirname, '..', 'mcp-stdio.js')],
    cwd: os.tmpdir(), // clients start servers from any folder
    env: { PATH: process.env.PATH, RESUME_DIR: dir },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'stdio-test', version: '1.0.0' });
  await client.connect(transport);
  t.after(() => client.close());

  const { tools } = await client.listTools();
  const load = tools.find((tool) => tool.name === 'load_resume');
  assert.ok(load.inputSchema.properties.path, 'stdio mode accepts file paths');

  // Parsing a PDF must not print anything to stdout, or the protocol stream breaks.
  const loaded = await client.callTool({ name: 'load_resume', arguments: { path: file } });
  assert.equal(loaded.isError, undefined, loaded.content?.[0]?.text);
  const { resumeId } = JSON.parse(loaded.content[0].text);
  const found = await client.callTool({ name: 'search_resume', arguments: { resumeId, query: 'flutter' } });
  assert.equal(JSON.parse(found.content[0].text).total, 1);
});
