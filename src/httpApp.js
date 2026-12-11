'use strict';

const crypto = require('node:crypto');
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const { APIError } = require('openai');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { isInitializeRequest } = require('@modelcontextprotocol/sdk/types.js');
const { UserError } = require('./errors');
const { createMcpServer } = require('./mcpServer');
const { summarize } = require('./resumes');

function jsonRpcError(res, httpStatus, message) {
  res.status(httpStatus).json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });
}

function emailMessage(result) {
  if (result.status === 'sent') return 'Email sent.';
  if (result.status === 'dry_run') return `Dry run: not sent. ${result.reason}`;
  return result.reason;
}

/**
 * The HTTP server: a small REST API for the web front end, plus the MCP
 * endpoint at /mcp (Streamable HTTP transport, one MCP session per client).
 */
function createApp(services) {
  const { config } = services;
  const app = express();
  app.disable('x-powered-by');
  app.use(
    cors({
      origin: config.corsOrigins.length ? config.corsOrigins : true,
      exposedHeaders: ['Mcp-Session-Id'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Mcp-Session-Id', 'Mcp-Protocol-Version', 'Last-Event-ID'],
    }),
  );
  app.use(express.json({ limit: '10mb' }));

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.resumes.maxBytes, files: 1 } });

  app.get('/health', (req, res) => res.json({ ok: true }));

  // ---- REST API, used by the web front end ----

  app.post('/upload-resume', upload.single('file'), async (req, res) => {
    if (!req.file) throw new UserError('Attach a PDF in the "file" field.');
    const resume = await services.loadPdf(req.file.buffer, req.file.originalname);
    res.json({ message: 'Resume parsed and stored.', ...summarize(resume) });
  });

  app.post('/ask', async (req, res) => {
    const { question, resumeId } = req.body ?? {};
    res.json(await services.ask({ question, resumeId }));
  });

  app.post('/send-email', async (req, res) => {
    const result = await services.sendEmail(req.body ?? {});
    res.status(result.status === 'refused' ? 400 : 200).json({ ...result, message: emailMessage(result) });
  });

  // ---- MCP over Streamable HTTP ----

  const sessions = new Map(); // session id -> { transport, lastSeen }

  function requireToken(req, res, next) {
    const expected = config.mcp.authToken;
    if (!expected) return next();
    const header = req.get('authorization') || '';
    const given = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '');
    const wanted = Buffer.from(expected);
    if (given.length === wanted.length && crypto.timingSafeEqual(given, wanted)) return next();
    res.status(401).set('WWW-Authenticate', 'Bearer').json({ error: 'Missing or wrong bearer token.' });
  }

  app.post('/mcp', requireToken, async (req, res) => {
    const sessionId = req.get('mcp-session-id');
    let session = sessionId ? sessions.get(sessionId) : undefined;

    if (sessionId && !session) return jsonRpcError(res, 404, 'Session not found. Start a new session.');
    if (!session) {
      if (!isInitializeRequest(req.body)) return jsonRpcError(res, 400, 'Bad request: start with an initialize request.');
      if (sessions.size >= config.mcp.maxSessions) return jsonRpcError(res, 503, 'Too many open MCP sessions. Try again later.');

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (id) => sessions.set(id, session),
        enableDnsRebindingProtection: true,
        allowedHosts: config.mcp.allowedHosts,
      });
      session = { transport, lastSeen: Date.now() };
      transport.onclose = () => {
        if (transport.sessionId) sessions.delete(transport.sessionId);
      };
      await createMcpServer(services).connect(transport);
    }

    session.lastSeen = Date.now();
    await session.transport.handleRequest(req, res, req.body);
  });

  // GET opens the server-to-client event stream; DELETE ends the session.
  const existingSession = async (req, res) => {
    const session = sessions.get(req.get('mcp-session-id') || '');
    if (!session) return jsonRpcError(res, 404, 'Session not found.');
    session.lastSeen = Date.now();
    await session.transport.handleRequest(req, res);
  };
  app.get('/mcp', requireToken, existingSession);
  app.delete('/mcp', requireToken, existingSession);

  // Close sessions whose client went away without saying goodbye.
  const idleMs = config.mcp.sessionIdleMinutes * 60_000;
  const sweeper = setInterval(() => {
    const cutoff = Date.now() - idleMs;
    for (const session of sessions.values()) if (session.lastSeen < cutoff) session.transport.close();
  }, 60_000);
  sweeper.unref();

  app.closeMcpSessions = async () => {
    clearInterval(sweeper);
    await Promise.all([...sessions.values()].map((session) => session.transport.close()));
    sessions.clear();
  };

  // ---- Errors ----

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof UserError) return res.status(400).json({ error: err.message });
    if (err instanceof multer.MulterError) {
      const tooBig = err.code === 'LIMIT_FILE_SIZE';
      return res.status(400).json({ error: tooBig ? `The file is larger than ${config.resumes.maxBytes} bytes.` : err.message });
    }
    if (err instanceof APIError) {
      console.error(err);
      return res.status(502).json({ error: `The AI service returned an error: ${err.message}` });
    }
    // Body parser errors, such as malformed JSON or a body that is too large.
    if (Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: err.expose ? err.message : 'Bad request.' });
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server.' });
  });

  return app;
}

module.exports = { createApp };
