'use strict';

const nodemailer = require('nodemailer');

const EMAIL_PATTERN = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const MAX_SUBJECT = 200;
const MAX_TEXT = 10_000;

function validateEmail({ to, subject, text }) {
  if (typeof to !== 'string' || !EMAIL_PATTERN.test(to.trim())) {
    return 'Give exactly one valid recipient address.';
  }
  if (typeof subject !== 'string' || !subject.trim() || subject.length > MAX_SUBJECT) {
    return `A subject of 1 to ${MAX_SUBJECT} characters is required.`;
  }
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) {
    return `A message of 1 to ${MAX_TEXT} characters is required.`;
  }
  return null;
}

/** An allowlist entry is either a full address or a domain written as "@example.com". */
function isAllowedRecipient(to, allowedRecipients) {
  const address = to.trim().toLowerCase();
  const domain = address.slice(address.lastIndexOf('@'));
  return allowedRecipients.some((entry) => entry === address || (entry.startsWith('@') && entry === domain));
}

/**
 * Decides what may happen to an email: "send", "dry_run" (sending is off) or "refused".
 * Sending fails closed: it needs EMAIL_SENDING_ENABLED=true, a non-empty
 * EMAIL_ALLOWED_RECIPIENTS that includes the recipient, and EMAIL_FROM.
 */
function checkEmailPolicy(email, emailConfig) {
  const invalid = validateEmail(email);
  if (invalid) return { decision: 'refused', reason: invalid };
  if (!emailConfig.sendingEnabled) {
    return { decision: 'dry_run', reason: 'Sending is off (EMAIL_SENDING_ENABLED is not "true"), so nothing was sent.' };
  }
  if (emailConfig.allowedRecipients.length === 0) {
    return {
      decision: 'refused',
      reason: 'Sending is on but EMAIL_ALLOWED_RECIPIENTS is empty. List the addresses or @domains that may receive email.',
    };
  }
  if (!isAllowedRecipient(email.to, emailConfig.allowedRecipients)) {
    return { decision: 'refused', reason: `${email.to.trim()} is not in EMAIL_ALLOWED_RECIPIENTS.` };
  }
  if (!emailConfig.from) return { decision: 'refused', reason: 'EMAIL_FROM is not set.' };
  return { decision: 'send' };
}

function createMailTransport(emailConfig) {
  return nodemailer.createTransport({
    host: emailConfig.host,
    port: emailConfig.port,
    secure: emailConfig.secure,
    auth: emailConfig.user ? { user: emailConfig.user, pass: emailConfig.pass } : undefined,
  });
}

module.exports = { checkEmailPolicy, createMailTransport, isAllowedRecipient, validateEmail };
