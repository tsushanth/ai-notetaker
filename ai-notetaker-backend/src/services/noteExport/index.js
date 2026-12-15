'use strict';
/**
 * Note in, PDF or Word file out.
 *
 * PDF: Typst (one static program, no browser) with bundled fonts. It shapes every script, orders right-to-left text, shows emoji
 * and lays out tables and lists. Why not the others, measured on a Mac with one 10-page note with lists and tables (2026-12-14, peak memory, time):
 *   Typst 0.15          47 MB, 0.1 s
 *   WeasyPrint 70      562 MB, 2 s     (and Pango plus a font set in the image)
 *   headless Chrome    500 MB or more in several processes, 1 to 2 s
 *   pdfkit             no right-to-left order, no fallback from one font to the next, no tables or lists: all of it would be ours to write
 *
 * The server has one shared CPU and 1 GB for everybody, so an export runs outside the server's thread, one at a time, at low
 * priority, with a time and a memory limit. When a limit is hit the person gets a clear message and nothing else is affected.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const { AppError } = require('../../middleware/errorHandler');
const { logger } = require('../../utils/logger');

const LIMITS = {
  chars: 2_000_000,     // longest note that is tried at all
  jobMs: 40_000,        // one export, from its start
  waiting: 6,           // exports in line behind the running one
  workerMb: 256,        // JavaScript memory of the worker thread
  typstKb: 520 * 1024,  // address space of Typst: what the 1 GB machine can spare next to the server
};

const tooLong = (format) => new AppError(format === 'pdf'
  ? 'This note is too long for a PDF. Try the Word export instead.'
  : 'This note is too long to export.', 413);

const rendererDir = () => process.env.EXPORT_RENDERER_DIR || '/opt/export-renderer';

let running = false;
const line = [];

/** One export at a time; a short line behind it, then "busy". */
async function inTurn(work) {
  if (running) {
    if (line.length >= LIMITS.waiting) throw new AppError('Many notes are being exported right now. Please try again in a minute.', 503);
    await new Promise((resolve) => line.push(resolve));
  }
  running = true;
  try {
    return await work();
  } finally {
    const next = line.shift();
    if (next) next(); else running = false;
  }
}

function runWorker(data, ms) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'exportWorker.js'), { workerData: data, resourceLimits: { maxOldGenerationSizeMb: LIMITS.workerMb } });
    const timer = setTimeout(() => { worker.terminate(); reject(tooLong(data.format)); }, ms);
    const done = (fn, value) => { clearTimeout(timer); fn(value); };
    worker.once('message', (bytes) => done(resolve, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)));
    worker.once('error', (err) => done(reject, err.code === 'ERR_WORKER_OUT_OF_MEMORY' ? tooLong(data.format) : err));
    worker.once('exit', (code) => done(reject, new Error(`export worker stopped (${code})`)));
  });
}

// Typst runs at low priority, with a memory limit, and is the first to go if the machine itself runs out of memory.
// (The first two are Linux only; elsewhere they fail quietly.)
const START = '{ echo 900 > /proc/self/oom_score_adj; } 2>/dev/null; ulimit -v "$0" 2>/dev/null; exec nice -n 10 "$@"';

async function runTypst(json, ms) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'export-'));
  try {
    await fs.promises.writeFile(path.join(dir, 'note.json'), json, { mode: 0o600 });
    const renderer = rendererDir();
    const args = ['compile', '--root', dir, '--ignore-system-fonts', '--ignore-embedded-fonts', '--font-path', path.join(renderer, 'fonts'),
      '--jobs', '1', '--diagnostic-format', 'short', '--format', 'pdf',
      ...(json.length > 400_000 ? ['--no-pdf-tags'] : []), '-', '-']; // the structure for screen readers makes a very long file five times larger
    return await new Promise((resolve, reject) => {
      const child = spawn('sh', ['-c', START, String(LIMITS.typstKb), path.join(renderer, 'typst'), ...args], { cwd: dir, env: { PATH: process.env.PATH } });
      const out = [];
      let errors = '';
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, ms);
      child.stdout.on('data', (c) => out.push(c));
      child.stderr.on('data', (c) => { if (errors.length < 2000) errors += c; });
      child.stdin.on('error', () => {}); // it stopped before reading: the exit code tells
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        if (code === 0) {
          if (errors) logger.warn('PDF export: Typst had remarks', { errors: errors.slice(0, 300) }); // a font that is missing, for example
          return resolve(Buffer.concat(out));
        }
        if (timedOut || signal || code > 128 || /memory allocation/.test(errors)) {
          logger.warn('PDF export stopped at a limit', { code, signal, timedOut, bytes: json.length });
          return reject(tooLong('pdf'));
        }
        return reject(new Error(`typst failed (${code}): ${errors.slice(0, 300)}`));
      });
      fs.createReadStream(path.join(__dirname, 'note.typ')).pipe(child.stdin);
    });
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

/**
 * @param {'pdf'|'docx'} format
 * @param {object} note title, formatted_content, content, source_type, created_at
 * @param {{footer: string}} options
 * @returns {Promise<Buffer>}
 */
async function exportNote(format, note, { footer }) {
  const { title, formatted_content, content, source_type, created_at } = note;
  if ((formatted_content || content || '').length > LIMITS.chars) throw tooLong(format);
  const exported = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  return inTurn(async () => {
    const started = Date.now();
    const left = () => Math.max(1, LIMITS.jobMs - (Date.now() - started));
    try {
      const made = await runWorker({ format, note: { title, formatted_content, content: formatted_content ? null : content, source_type, created_at }, exported, footer }, left());
      const file = format === 'pdf' ? await runTypst(made, left()) : made;
      logger.info('Note exported', { format, bytes: file.length, ms: Date.now() - started });
      return file;
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error('Note export failed', { format, error: err.message });
      throw new AppError(`Could not create the ${format === 'pdf' ? 'PDF' : 'Word file'}. Please try again.`, 500);
    }
  });
}

module.exports = { exportNote, LIMITS };
