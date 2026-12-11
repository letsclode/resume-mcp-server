'use strict';

function list(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * Reads every setting from environment variables (see .env.example).
 * The entry points load .env first; tests pass their own env object.
 */
function loadConfig(env = process.env) {
  const port = Number(env.PORT || 3000);
  const allowedHosts = list(env.MCP_ALLOWED_HOSTS);

  return {
    port,
    host: env.HOST || '127.0.0.1',
    corsOrigins: list(env.CORS_ORIGINS),
    openai: {
      apiKey: env.OPENAI_API_KEY || '',
      model: env.OPENAI_MODEL || 'gpt-4',
      // Empty means OpenAI. Any OpenAI-compatible server works, such as Ollama at http://localhost:11434/v1.
      baseURL: env.OPENAI_BASE_URL || '',
    },
    mcp: {
      authToken: env.MCP_AUTH_TOKEN || '',
      allowedHosts: allowedHosts.length ? allowedHosts : [`localhost:${port}`, `127.0.0.1:${port}`],
      maxSessions: Number(env.MCP_MAX_SESSIONS || 100),
      sessionIdleMinutes: Number(env.MCP_SESSION_IDLE_MINUTES || 30),
    },
    resumes: {
      maxBytes: 5 * 1024 * 1024,
      maxTextChars: 200_000,
      maxStored: 50,
      dir: env.RESUME_DIR || '',
    },
    email: {
      sendingEnabled: env.EMAIL_SENDING_ENABLED === 'true',
      allowedRecipients: list(env.EMAIL_ALLOWED_RECIPIENTS).map((entry) => entry.toLowerCase()),
      from: env.EMAIL_FROM || '',
      host: env.EMAIL_HOST || '',
      port: Number(env.EMAIL_PORT || 587),
      secure: env.EMAIL_SECURE === 'true',
      user: env.EMAIL_USER || '',
      pass: env.EMAIL_PASS || '',
    },
  };
}

module.exports = { loadConfig };
