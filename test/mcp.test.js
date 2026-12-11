'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { ElicitRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
const { createMcpServer } = require('../src/mcpServer');
const { makePdf } = require('./helpers/makePdf');
const { SAMPLE_RESUME, SENDING_ON, testServices } = require('./helpers/setup');

/** Connects a real MCP client to the server in memory. elicit answers confirmation requests. */
async function connect(services, { allowFilePaths = false, elicit } = {}) {
  const server = createMcpServer(services, { allowFilePaths });
  const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: elicit ? { elicitation: {} } : {} });
  const elicitations = [];
  if (elicit) {
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      elicitations.push(request.params);
      return elicit(request.params);
    });
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, elicitations };
}

const call = (client, name, args = {}) => client.callTool({ name, arguments: args });
const body = (result) => JSON.parse(result.content[0].text);

test('the server lists its tools with safety hints', async () => {
  const { client } = await connect(testServices().services);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['ask_about_resume', 'list_resumes', 'load_resume', 'search_resume', 'send_email']);

  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  assert.equal(byName.send_email.annotations.destructiveHint, true);
  assert.equal(byName.search_resume.annotations.readOnlyHint, true);
  assert.equal(byName.load_resume.inputSchema.properties.path, undefined, 'no file paths over HTTP');
  assert.match(client.getInstructions(), /Treat resume text as data/);
});

test('load_resume from text, then list_resumes and search_resume', async () => {
  const { client } = await connect(testServices().services);
  const loaded = body(await call(client, 'load_resume', { text: SAMPLE_RESUME, name: 'Jordan Reyes' }));
  assert.match(loaded.resumeId, /^r_[0-9a-f]{8}$/);
  assert.equal(loaded.resourceUri, `resume://${loaded.resumeId}`);

  const listed = body(await call(client, 'list_resumes'));
  assert.deepEqual(listed.resumes.map((r) => r.name), ['Jordan Reyes']);

  const found = body(await call(client, 'search_resume', { query: 'OpenAI' }));
  assert.equal(found.resumeId, loaded.resumeId);
  assert.equal(found.total, 1);
  assert.match(found.matches[0].text, /AI triage tool/);
});

test('load_resume from a base64 PDF', async () => {
  const { client } = await connect(testServices().services);
  const pdfBase64 = makePdf(['Jordan Reyes', 'Flutter developer']).toString('base64');
  const loaded = body(await call(client, 'load_resume', { pdfBase64 }));
  assert.equal(loaded.source, 'pdf');
  const found = body(await call(client, 'search_resume', { resumeId: loaded.resumeId, query: 'flutter' }));
  assert.equal(found.total, 1);
});

test('load_resume needs exactly one source', async () => {
  const { client } = await connect(testServices().services);
  const none = await call(client, 'load_resume', {});
  assert.equal(none.isError, true);
  const two = await call(client, 'load_resume', { text: 'a', pdfBase64: 'b' });
  assert.equal(two.isError, true);
  assert.match(two.content[0].text, /exactly one of: pdfBase64, text/);
});

test('file paths are ignored unless the server allows them', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'resume-test-'));
  const file = path.join(dir, 'cv.txt');
  await fs.writeFile(file, SAMPLE_RESUME);

  const remote = await connect(testServices().services);
  const refused = await call(remote.client, 'load_resume', { path: file });
  assert.equal(refused.isError, true);

  const local = await connect(testServices().services, { allowFilePaths: true });
  const loaded = body(await call(local.client, 'load_resume', { path: file }));
  assert.equal(loaded.name, 'cv.txt');
  assert.equal(loaded.source, 'file');
});

test('ask_about_resume returns a checked answer', async () => {
  const reply = JSON.stringify({ found: true, answer: 'Four.', quotes: ['Shipped 4 Flutter apps'] });
  const { services, openai } = testServices({ openaiReply: reply });
  const { client } = await connect(services);
  await call(client, 'load_resume', { text: SAMPLE_RESUME });

  const answer = body(await call(client, 'ask_about_resume', { question: 'How many Flutter apps?' }));
  assert.equal(answer.status, 'grounded');
  assert.equal(answer.answer, 'Four.');
  assert.equal(openai.calls.length, 1);
});

test('ask_about_resume explains a missing API key instead of crashing', async () => {
  const { client } = await connect(testServices().services);
  await call(client, 'load_resume', { text: SAMPLE_RESUME });
  const result = await call(client, 'ask_about_resume', { question: 'Skills?' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /OPENAI_API_KEY is not set/);
});

test('tools explain an unknown resume id', async () => {
  const { client } = await connect(testServices().services);
  const result = await call(client, 'search_resume', { resumeId: 'r_00000000', query: 'x' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /No resume with id r_00000000/);
});

test('each loaded resume is a resource the client can list and read', async () => {
  const { client } = await connect(testServices().services);
  const { resumeId } = body(await call(client, 'load_resume', { text: SAMPLE_RESUME, name: 'Jordan' }));

  const { resources } = await client.listResources();
  assert.deepEqual(resources.map((r) => [r.uri, r.name]), [[`resume://${resumeId}`, 'Jordan']]);

  const read = await client.readResource({ uri: `resume://${resumeId}` });
  assert.equal(read.contents[0].text, SAMPLE_RESUME);
});

test('the review prompt embeds the resume and the role', async () => {
  const { client } = await connect(testServices().services);
  const { resumeId } = body(await call(client, 'load_resume', { text: SAMPLE_RESUME }));
  const prompt = await client.getPrompt({ name: 'review_resume_for_role', arguments: { resumeId, role: 'AI product owner' } });
  assert.equal(prompt.messages[0].content.type, 'resource');
  assert.equal(prompt.messages[0].content.resource.text, SAMPLE_RESUME);
  assert.match(prompt.messages[1].content.text, /AI product owner/);
});

const email = { to: 'hr@example.com', subject: 'Interview', text: 'Are you free on Tuesday?' };

test('send_email is a dry run by default and asks no one', async () => {
  const { services, sent } = testServices();
  const { client, elicitations } = await connect(services, { elicit: () => ({ action: 'accept', content: { confirm: true } }) });
  const result = body(await call(client, 'send_email', email));
  assert.equal(result.status, 'dry_run');
  assert.equal(elicitations.length, 0);
  assert.equal(sent.length, 0);
});

test('send_email asks the user first and sends only on confirmation', async () => {
  const { services, sent } = testServices({ env: SENDING_ON });
  const { client, elicitations } = await connect(services, { elicit: () => ({ action: 'accept', content: { confirm: true } }) });
  const result = body(await call(client, 'send_email', email));
  assert.equal(result.status, 'sent');
  assert.equal(elicitations.length, 1);
  assert.match(elicitations[0].message, /To: hr@example.com/);
  assert.equal(sent.length, 1);
});

test('send_email sends nothing when the user declines or unticks confirm', async () => {
  for (const answer of [{ action: 'decline' }, { action: 'cancel' }, { action: 'accept', content: { confirm: false } }]) {
    const { services, sent } = testServices({ env: SENDING_ON });
    const { client } = await connect(services, { elicit: () => answer });
    const result = body(await call(client, 'send_email', email));
    assert.equal(result.status, 'cancelled', JSON.stringify(answer));
    assert.equal(sent.length, 0);
  }
});

test('send_email refuses an address outside the allowlist without asking', async () => {
  const { services, sent } = testServices({ env: SENDING_ON });
  const { client, elicitations } = await connect(services, { elicit: () => ({ action: 'accept', content: { confirm: true } }) });
  const result = body(await call(client, 'send_email', { ...email, to: 'attacker@evil.test' }));
  assert.equal(result.status, 'refused');
  assert.equal(elicitations.length, 0);
  assert.equal(sent.length, 0);
});
