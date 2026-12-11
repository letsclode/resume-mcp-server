'use strict';

const { askAboutResume } = require('./ask');
const { checkEmailPolicy, createMailTransport } = require('./email');
const { UserError } = require('./errors');
const { createResumeStore, pdfToText, readResumeFile } = require('./resumes');

const MAX_QUESTION = 1000;

/** Turns "Connection error." into a message that says which AI service could not be reached and what to try. */
function explainConnectionError(err, baseURL) {
  const { APIConnectionError, APIConnectionTimeoutError } = require('openai');
  if (!(err instanceof APIConnectionError)) return err;
  const where = baseURL || 'the OpenAI API';
  if (err instanceof APIConnectionTimeoutError) {
    return new UserError(
      `The AI service at ${where} did not answer in time. A local model can be slow while it first loads: try again.`,
    );
  }
  const hint = baseURL
    ? ' If it is Ollama, start it with "ollama serve" or "brew services start ollama".'
    : ' Check the internet connection.';
  return new UserError(`Could not reach the AI service at ${where}.${hint}`);
}

/**
 * The resume features, shared by the REST API and the MCP server.
 * Tests pass a fake openaiClient and mailTransport.
 */
function createServices({ config, openaiClient, mailTransport } = {}) {
  const store = createResumeStore({
    maxStored: config.resumes.maxStored,
    maxTextChars: config.resumes.maxTextChars,
  });
  let openai = openaiClient;
  let mailer = mailTransport;

  function getOpenAI() {
    if (openai) return openai;
    if (!config.openai.apiKey) {
      throw new UserError(
        'OPENAI_API_KEY is not set, so questions cannot be answered. search_resume and the resume resource still work.',
      );
    }
    const { OpenAI } = require('openai');
    openai = new OpenAI({
      apiKey: config.openai.apiKey,
      baseURL: config.openai.baseURL || undefined,
      timeout: 30_000,
      maxRetries: 1,
    });
    return openai;
  }

  function resolveResume(resumeId) {
    const resume = resumeId ? store.get(resumeId) : store.latest();
    if (!resume) {
      throw new UserError(
        resumeId ? `No resume with id ${resumeId}. list_resumes shows the loaded ones.` : 'No resume is loaded yet. Load one first.',
      );
    }
    return resume;
  }

  return {
    config,
    store,
    resolveResume,

    async loadPdf(buffer, name) {
      if (buffer.length > config.resumes.maxBytes) {
        throw new UserError(`The file is larger than ${config.resumes.maxBytes} bytes.`);
      }
      return store.add({ name, text: await pdfToText(buffer), source: 'pdf' });
    },

    loadText(text, name) {
      return store.add({ name, text, source: 'text' });
    },

    async loadFile(filePath, name) {
      const file = await readResumeFile(filePath, { maxBytes: config.resumes.maxBytes, dir: config.resumes.dir });
      return store.add({ name: name || file.name, text: file.text, source: 'file' });
    },

    async ask({ resumeId, question }) {
      if (typeof question !== 'string' || !question.trim() || question.length > MAX_QUESTION) {
        throw new UserError(`Ask a question of 1 to ${MAX_QUESTION} characters.`);
      }
      const resume = resolveResume(resumeId);
      const client = getOpenAI();
      try {
        const result = await askAboutResume({ client, model: config.openai.model, resume, question: question.trim() });
        return { resumeId: resume.id, ...result };
      } catch (err) {
        throw explainConnectionError(err, config.openai.baseURL);
      }
    },

    emailPolicy(email) {
      return checkEmailPolicy(email, config.email);
    },

    /** Sends only when the policy says "send"; otherwise reports the dry run or refusal. */
    async sendEmail(email) {
      const preview = { to: String(email.to ?? '').trim(), subject: email.subject, text: email.text };
      const policy = checkEmailPolicy(email, config.email);
      if (policy.decision !== 'send') return { status: policy.decision, reason: policy.reason, preview };

      if (!mailer) mailer = createMailTransport(config.email);
      const info = await mailer.sendMail({ from: config.email.from, ...preview });
      return { status: 'sent', messageId: info.messageId, preview };
    },
  };
}

module.exports = { createServices };
