'use strict';

const { loadConfig } = require('../../src/config');
const { createServices } = require('../../src/services');

const SAMPLE_RESUME = [
  'Jordan Reyes',
  'Full-Stack Developer, Cebu, Philippines',
  'Summary',
  'Full-stack developer with 6 years of experience building web and mobile apps.',
  'Experience',
  'Senior Developer, Harbor Logistics (2022 - present)',
  'Built an AI triage tool with the OpenAI API that sorts 1,200 support emails a week.',
  'Mobile Developer, Island Apps (2019 - 2022)',
  'Shipped 4 Flutter apps to the App Store and Google Play.',
  'Skills',
  'TypeScript, React, Next.js, Node.js, Express, Flutter, PostgreSQL, AWS',
].join('\n');

/** A fake OpenAI client that returns the given reply and records each request. */
function fakeOpenAI(reply) {
  const calls = [];
  return {
    calls,
    chat: {
      completions: {
        create: async (request) => {
          calls.push(request);
          const content = typeof reply === 'function' ? reply(request) : reply;
          return { choices: [{ message: { content } }] };
        },
      },
    },
  };
}

/** Services wired to fakes. env overrides settings; openaiReply turns on the fake model. */
function testServices({ env = {}, openaiReply } = {}) {
  const config = loadConfig({ PORT: '0', ...env });
  const openai = openaiReply === undefined ? undefined : fakeOpenAI(openaiReply);
  const sent = [];
  const mailTransport = {
    sendMail: async (message) => {
      sent.push(message);
      return { messageId: `<test-${sent.length}@local>` };
    },
  };
  const services = createServices({ config, openaiClient: openai, mailTransport });
  return { services, config, openai, sent };
}

const SENDING_ON = {
  EMAIL_SENDING_ENABLED: 'true',
  EMAIL_ALLOWED_RECIPIENTS: 'hr@example.com,@example.org',
  EMAIL_FROM: 'bot@example.com',
};

module.exports = { SAMPLE_RESUME, SENDING_ON, fakeOpenAI, testServices };
