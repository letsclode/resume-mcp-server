'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { UserError } = require('../src/errors');
const { SAMPLE_RESUME, testServices } = require('./helpers/setup');

/** A stand-in for Ollama or any other OpenAI-compatible server: records requests and answers with `content`. */
async function startFakeAiServer(content) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, body: JSON.parse(body || '{}') });
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          id: 'chatcmpl-test',
          object: 'chat.completion',
          created: 0,
          model: 'fake',
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        }),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { requests, baseURL: `http://127.0.0.1:${server.address().port}/v1`, close: () => server.close() };
}

/** A local address that nothing listens on. */
async function closedBaseURL() {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}/v1`;
}

test('OPENAI_BASE_URL sends questions to that server instead of OpenAI (for example Ollama)', async (t) => {
  const reply = JSON.stringify({ found: true, answer: 'Four.', quotes: ['Shipped 4 Flutter apps'] });
  const ai = await startFakeAiServer(reply);
  t.after(ai.close);

  const { services } = testServices({
    env: { OPENAI_API_KEY: 'ollama', OPENAI_BASE_URL: ai.baseURL, OPENAI_MODEL: 'llama3.1:8b' },
  });
  services.loadText(SAMPLE_RESUME, 'resume.txt');
  const result = await services.ask({ question: 'How many Flutter apps?' });

  assert.equal(result.status, 'grounded');
  assert.equal(result.answer, 'Four.');
  assert.equal(ai.requests.length, 1);
  assert.equal(ai.requests[0].method, 'POST');
  assert.equal(ai.requests[0].url, '/v1/chat/completions');
  assert.equal(ai.requests[0].body.model, 'llama3.1:8b');
});

test('an AI server that cannot be reached gives a message naming it, not a bare connection error', async () => {
  const baseURL = await closedBaseURL();
  const { services } = testServices({ env: { OPENAI_API_KEY: 'ollama', OPENAI_BASE_URL: baseURL } });
  services.loadText(SAMPLE_RESUME, 'resume.txt');

  await assert.rejects(services.ask({ question: 'Skills?' }), (err) => {
    assert.ok(err instanceof UserError, 'a UserError, so REST and MCP show the message as is');
    assert.ok(err.message.includes(`Could not reach the AI service at ${baseURL}`), err.message);
    assert.match(err.message, /ollama serve/);
    return true;
  });
});
