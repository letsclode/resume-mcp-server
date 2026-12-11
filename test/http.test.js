'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { createApp } = require('../src/httpApp');
const { makePdf } = require('./helpers/makePdf');
const { SAMPLE_RESUME, testServices } = require('./helpers/setup');

/** Starts the app on a free port. Its own host:port is added to the MCP allowed hosts. */
async function start(options) {
  const { services, ...rest } = testServices(options);
  const app = createApp(services);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const { port } = server.address();
  services.config.mcp.allowedHosts.push(`127.0.0.1:${port}`);
  const base = `http://127.0.0.1:${port}`;
  const close = async () => {
    await app.closeMcpSessions();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
  return { base, port, close, services, ...rest };
}

function postJson(url, data) {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
}

function upload(base, buffer, filename = 'cv.pdf') {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: 'application/pdf' }), filename);
  return fetch(`${base}/upload-resume`, { method: 'POST', body: form });
}

test('REST: upload a PDF, then ask about it', async (t) => {
  const reply = JSON.stringify({ found: true, answer: 'Jordan Reyes.', quotes: ['Jordan Reyes'] });
  const app = await start({ openaiReply: reply });
  t.after(app.close);

  const uploaded = await upload(app.base, makePdf(['Jordan Reyes', 'Flutter developer']));
  assert.equal(uploaded.status, 200);
  const { resumeId, name } = await uploaded.json();
  assert.match(resumeId, /^r_/);
  assert.equal(name, 'cv.pdf');

  // Without resumeId the latest upload is used, as the original front end expects.
  const asked = await postJson(`${app.base}/ask`, { question: 'Who is this?' });
  assert.equal(asked.status, 200);
  const answer = await asked.json();
  assert.equal(answer.status, 'grounded');
  assert.equal(answer.resumeId, resumeId);
});

test('REST: clear 400s for a missing resume, a non-PDF and a bad question', async (t) => {
  const app = await start({ openaiReply: '{}' });
  t.after(app.close);

  const noResume = await postJson(`${app.base}/ask`, { question: 'Hi?' });
  assert.equal(noResume.status, 400);
  assert.match((await noResume.json()).error, /No resume is loaded yet/);

  const notPdf = await upload(app.base, Buffer.from('plain text'), 'cv.txt');
  assert.equal(notPdf.status, 400);
  assert.match((await notPdf.json()).error, /not a PDF/);

  await upload(app.base, makePdf(['Jordan Reyes']));
  const empty = await postJson(`${app.base}/ask`, { question: '' });
  assert.equal(empty.status, 400);

  const badJson = await fetch(`${app.base}/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
  assert.equal(badJson.status, 400);
});

test('REST: send-email is a dry run by default and refuses bad input', async (t) => {
  const app = await start();
  t.after(app.close);

  const dry = await postJson(`${app.base}/send-email`, { to: 'hr@example.com', subject: 'Hi', text: 'Hello' });
  assert.equal(dry.status, 200);
  const result = await dry.json();
  assert.equal(result.status, 'dry_run');
  assert.match(result.message, /^Dry run: not sent/);
  assert.equal(app.sent.length, 0);

  const bad = await postJson(`${app.base}/send-email`, { to: 'nobody', subject: 'Hi', text: 'Hello' });
  assert.equal(bad.status, 400);
});

test('MCP over HTTP: a real client can connect, list tools and call one', async (t) => {
  const app = await start();
  t.after(app.close);

  const client = new Client({ name: 'http-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${app.base}/mcp`)));
  t.after(() => client.close());

  const { tools } = await client.listTools();
  assert.equal(tools.length, 5);
  const loaded = await client.callTool({ name: 'load_resume', arguments: { text: SAMPLE_RESUME } });
  assert.match(JSON.parse(loaded.content[0].text).resumeId, /^r_/);

  // The REST API and MCP share one store.
  assert.equal(app.services.store.list().length, 1);
});

test('MCP over HTTP: a bearer token is required when MCP_AUTH_TOKEN is set', async (t) => {
  const app = await start({ env: { MCP_AUTH_TOKEN: 'secret-token' } });
  t.after(app.close);

  const anonymous = await fetch(`${app.base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(anonymous.status, 401);

  const client = new Client({ name: 'http-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${app.base}/mcp`), {
    requestInit: { headers: { Authorization: 'Bearer secret-token' } },
  });
  await client.connect(transport);
  t.after(() => client.close());
  assert.equal((await client.listTools()).tools.length, 5);
});

test('MCP over HTTP: unknown sessions get 404 and a non-initialize first request gets 400', async (t) => {
  const app = await start();
  t.after(app.close);

  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

  const unknown = await fetch(`${app.base}/mcp`, {
    method: 'POST',
    headers: { ...headers, 'Mcp-Session-Id': 'not-a-session' },
    body: JSON.stringify(list),
  });
  assert.equal(unknown.status, 404);

  const noInit = await fetch(`${app.base}/mcp`, { method: 'POST', headers, body: JSON.stringify(list) });
  assert.equal(noInit.status, 400);
});

test('MCP over HTTP: a request with a foreign Host header is rejected (DNS rebinding)', async (t) => {
  const app = await start();
  t.after(app.close);

  const initialize = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } },
  });
  const status = await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: app.port,
        path: '/mcp',
        method: 'POST',
        headers: {
          Host: 'evil.example:80',
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Content-Length': Buffer.byteLength(initialize),
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on('error', reject);
    req.end(initialize);
  });
  assert.equal(status, 403);
});
