'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { SENDING_ON, testServices } = require('./helpers/setup');

const email = { to: 'hr@example.com', subject: 'Hello', text: 'A short message.' };

test('sending is a dry run by default and nothing reaches the mail server', async () => {
  const { services, sent } = testServices();
  const result = await services.sendEmail(email);
  assert.equal(result.status, 'dry_run');
  assert.deepEqual(result.preview, email);
  assert.equal(sent.length, 0);
});

test('with sending on, an allowed address is sent from EMAIL_FROM', async () => {
  const { services, sent } = testServices({ env: SENDING_ON });
  const result = await services.sendEmail(email);
  assert.equal(result.status, 'sent');
  assert.equal(result.messageId, '<test-1@local>');
  assert.deepEqual(sent, [{ from: 'bot@example.com', ...email }]);
});

test('an allowlisted @domain lets any address on that domain through', async () => {
  const { services } = testServices({ env: SENDING_ON });
  const result = await services.sendEmail({ ...email, to: 'Someone@Example.org' });
  assert.equal(result.status, 'sent');
});

test('an address that is not allowlisted is refused', async () => {
  const { services, sent } = testServices({ env: SENDING_ON });
  const result = await services.sendEmail({ ...email, to: 'stranger@elsewhere.com' });
  assert.equal(result.status, 'refused');
  assert.match(result.reason, /not in EMAIL_ALLOWED_RECIPIENTS/);
  assert.equal(sent.length, 0);
});

test('sending on with an empty allowlist fails closed', async () => {
  const { services, sent } = testServices({ env: { ...SENDING_ON, EMAIL_ALLOWED_RECIPIENTS: '' } });
  const result = await services.sendEmail(email);
  assert.equal(result.status, 'refused');
  assert.match(result.reason, /EMAIL_ALLOWED_RECIPIENTS is empty/);
  assert.equal(sent.length, 0);
});

test('sending on without EMAIL_FROM is refused', async () => {
  const { services } = testServices({ env: { ...SENDING_ON, EMAIL_FROM: '' } });
  assert.equal((await services.sendEmail(email)).status, 'refused');
});

test('several recipients, a bad address or an empty subject are refused even in a dry run', async () => {
  const { services } = testServices();
  for (const bad of [
    { ...email, to: 'a@example.com, b@example.com' },
    { ...email, to: 'not-an-address' },
    { ...email, subject: '  ' },
    { ...email, text: 'x'.repeat(10_001) },
  ]) {
    assert.equal((await services.sendEmail(bad)).status, 'refused', JSON.stringify(bad).slice(0, 80));
  }
});
