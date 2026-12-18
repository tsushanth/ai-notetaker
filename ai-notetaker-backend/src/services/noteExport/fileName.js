'use strict';
/** File names of exports: the title in its own language, safe on every system, with a plain ASCII one for old clients. */

const SUFFIX = ' - Scribe AI';

/** Cuts to a number of UTF-8 bytes without cutting through a character (file systems allow 255 bytes; a Hindi letter takes 3 or more). */
function cut(text, bytes) {
  let out = '';
  let size = 0;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text.slice(0, 400))) {
    size += Buffer.byteLength(segment);
    if (size > bytes) break;
    out += segment;
  }
  return out;
}

/** "<title> - Scribe AI.pdf". Characters no system allows in a name, and invisible direction marks, are left out. */
function exportFileName(title, extension) {
  const clean = String(title ?? '').toWellFormed().replace(/[\\/:*?"<>|\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]+/gu, ' ').replace(/\s+/g, ' ').replace(/^[\s.]+/, '');
  return `${cut(clean, 150).replace(/[\s.]+$/, '') || 'Note'}${SUFFIX}.${extension}`;
}

/** RFC 6266: filename* carries the real name, filename what is left of it in ASCII ("Note" when no letter or digit is). */
function contentDisposition(filename) {
  const dot = filename.lastIndexOf(`${SUFFIX}.`);
  const [title, rest] = dot < 0 ? [filename, ''] : [filename.slice(0, dot), filename.slice(dot)];
  const ascii = title.normalize('NFKD').replace(/[^\x20-\x7E]/g, '').replace(/["\\%]/g, '').replace(/\s+/g, ' ').trim();
  const fallback = `${/[a-z0-9]/i.test(ascii) ? ascii : 'Note'}${rest}`;
  const encoded = encodeURIComponent(filename.toWellFormed()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

module.exports = { exportFileName, contentDisposition };
