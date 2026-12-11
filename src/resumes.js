'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
// pdf-parse v2 (current pdf.js). v1 bundled a 2017 pdf.js that misreads some valid PDFs once
// Node's http module is loaded, which Express always does.
const { PDFParse } = require('pdf-parse');
const { UserError } = require('./errors');

const TEXT_EXTENSIONS = ['.txt', '.md'];
const FILE_EXTENSIONS = ['.pdf', ...TEXT_EXTENSIONS];

function isPdf(buffer) {
  return buffer.subarray(0, 5).toString('latin1') === '%PDF-';
}

async function pdfToText(buffer) {
  if (!isPdf(buffer)) throw new UserError('That file is not a PDF.');
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    // pageJoiner '' drops the "-- 1 of 2 --" markers v2 puts between pages by default.
    const result = await parser.getText({ pageJoiner: '' });
    return result.text;
  } catch (err) {
    throw new UserError('The PDF could not be read. It may be damaged or password-protected.', { cause: err });
  } finally {
    await parser.destroy();
  }
}

function normalizeText(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Keeps loaded resumes in memory, oldest evicted first once the limit is reached. */
function createResumeStore({ maxStored = 50, maxTextChars = 200_000 } = {}) {
  const resumes = new Map();

  function add({ name, text, source }) {
    const clean = normalizeText(text);
    if (!clean) {
      throw new UserError('The resume has no readable text. A scanned PDF needs OCR before it can be loaded.');
    }
    if (clean.length > maxTextChars) {
      throw new UserError(`The resume is longer than ${maxTextChars} characters.`);
    }
    const id = `r_${crypto.randomBytes(4).toString('hex')}`;
    const resume = {
      id,
      name: (name && String(name).trim()) || `resume-${resumes.size + 1}`,
      text: clean,
      source,
      loadedAt: new Date().toISOString(),
    };
    resumes.set(id, resume);
    while (resumes.size > maxStored) resumes.delete(resumes.keys().next().value);
    return resume;
  }

  function latest() {
    let last;
    for (const resume of resumes.values()) last = resume;
    return last;
  }

  return {
    add,
    get: (id) => resumes.get(id),
    latest,
    list: () => [...resumes.values()],
  };
}

function summarize(resume) {
  return {
    resumeId: resume.id,
    name: resume.name,
    source: resume.source,
    characters: resume.text.length,
    lines: resume.text.split('\n').length,
    loadedAt: resume.loadedAt,
  };
}

/** Plain keyword search: returns the lines that contain every term, with line numbers. */
function searchResume(resume, query, maxResults = 10) {
  const terms = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const matches = [];
  resume.text.split('\n').forEach((line, index) => {
    const lower = line.toLowerCase();
    if (terms.length && terms.every((term) => lower.includes(term))) {
      matches.push({ line: index + 1, text: line.trim() });
    }
  });
  return { query, total: matches.length, matches: matches.slice(0, maxResults) };
}

/** Reads a local resume file (stdio mode only). Limited to RESUME_DIR when that is set. */
async function readResumeFile(filePath, { maxBytes, dir }) {
  const expanded = filePath.startsWith('~') ? path.join(os.homedir(), filePath.slice(1)) : filePath;
  let resolved;
  try {
    resolved = await fs.realpath(path.resolve(expanded));
  } catch {
    throw new UserError(`File not found: ${filePath}`);
  }
  if (dir) {
    const root = await fs.realpath(path.resolve(dir));
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      throw new UserError(`Only files inside RESUME_DIR (${root}) can be loaded.`);
    }
  }
  const extension = path.extname(resolved).toLowerCase();
  if (!FILE_EXTENSIONS.includes(extension)) {
    throw new UserError(`Only ${FILE_EXTENSIONS.join(', ')} files can be loaded.`);
  }
  const stat = await fs.stat(resolved);
  if (!stat.isFile()) throw new UserError(`Not a file: ${filePath}`);
  if (stat.size > maxBytes) throw new UserError(`The file is larger than ${maxBytes} bytes.`);

  const buffer = await fs.readFile(resolved);
  const text = TEXT_EXTENSIONS.includes(extension) ? buffer.toString('utf8') : await pdfToText(buffer);
  return { name: path.basename(resolved), text };
}

module.exports = { createResumeStore, pdfToText, readResumeFile, searchResume, summarize };
