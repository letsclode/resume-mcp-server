'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createResumeStore, pdfToText, readResumeFile, searchResume } = require('../src/resumes');
const { UserError } = require('../src/errors');
const { makePdf } = require('./helpers/makePdf');
const { SAMPLE_RESUME } = require('./helpers/setup');

test('pdfToText reads every line of a PDF', async () => {
  const text = await pdfToText(makePdf(['Jordan Reyes', 'Senior Developer, Harbor Logistics']));
  assert.match(text, /Jordan Reyes/);
  assert.match(text, /Senior Developer, Harbor Logistics/);
});

test('pdfToText still works once Node http is loaded (pdf-parse v1 broke here)', async () => {
  require('node:http');
  require('nodemailer');
  const text = await pdfToText(makePdf(['Jordan Reyes']));
  assert.equal(text.trim(), 'Jordan Reyes');
});

test('pdfToText refuses a file that is not a PDF', async () => {
  await assert.rejects(pdfToText(Buffer.from('hello')), UserError);
});

test('the store returns resumes by id, tracks the latest and evicts the oldest', () => {
  const store = createResumeStore({ maxStored: 2 });
  const first = store.add({ name: 'A', text: 'one', source: 'text' });
  const second = store.add({ name: 'B', text: 'two', source: 'text' });
  assert.equal(store.get(first.id).name, 'A');
  assert.equal(store.latest().id, second.id);

  const third = store.add({ name: 'C', text: 'three', source: 'text' });
  assert.equal(store.get(first.id), undefined);
  assert.deepEqual(store.list().map((resume) => resume.id), [second.id, third.id]);
});

test('the store refuses a resume with no text', () => {
  const store = createResumeStore();
  assert.throws(() => store.add({ text: '  \n ' }), UserError);
});

test('searchResume returns lines containing every term, with line numbers', () => {
  const resume = createResumeStore().add({ text: SAMPLE_RESUME, source: 'text' });
  const result = searchResume(resume, 'flutter apps');
  assert.equal(result.total, 1);
  assert.deepEqual(result.matches[0], { line: 9, text: 'Shipped 4 Flutter apps to the App Store and Google Play.' });
  assert.equal(searchResume(resume, 'kotlin').total, 0);
});

test('readResumeFile reads text files and stays inside RESUME_DIR', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'resume-test-'));
  const inside = path.join(dir, 'cv.txt');
  await fs.writeFile(inside, SAMPLE_RESUME);
  const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'resume-test-'));
  const outside = path.join(outsideDir, 'cv.txt');
  await fs.writeFile(outside, SAMPLE_RESUME);

  const file = await readResumeFile(inside, { maxBytes: 1_000_000, dir });
  assert.equal(file.name, 'cv.txt');
  assert.match(file.text, /Jordan Reyes/);

  await assert.rejects(readResumeFile(outside, { maxBytes: 1_000_000, dir }), /Only files inside RESUME_DIR/);
  await assert.rejects(readResumeFile(path.join(dir, '..', path.basename(outsideDir), 'cv.txt'), { maxBytes: 1_000_000, dir }), /RESUME_DIR/);
  await assert.rejects(readResumeFile(inside, { maxBytes: 10, dir }), /larger than/);
  await assert.rejects(readResumeFile(path.join(dir, 'missing.pdf'), { maxBytes: 1_000_000, dir }), /File not found/);
});

test('readResumeFile refuses other file types', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'resume-test-'));
  const secret = path.join(dir, 'id_rsa');
  await fs.writeFile(secret, 'not a resume');
  await assert.rejects(readResumeFile(secret, { maxBytes: 1_000_000, dir: '' }), /Only .pdf, .txt, .md files/);
});
