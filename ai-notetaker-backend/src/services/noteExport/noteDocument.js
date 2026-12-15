'use strict';
/**
 * A note as a plain tree of blocks, the one source for both the PDF (note.typ) and the Word file (docxFile.js):
 *   heading {level, dir, runs} | paragraph {dir, runs} | list {ordered, start, dir, items: [blocks]} |
 *   table {dir, align, header: [runs], rows: [[runs]]} | quote {dir, blocks} | code {text} | rule
 *   run: {text, bold, italic, strike, code, href} or {br: true}
 * Markdown in, through the same toMarkdown() as the Google Drive export ("• " bullets become real lists). No text of the note
 * may get lost on the way: what is not understood is shown as it was written.
 */
const { Marked } = require('marked');
const { toMarkdown } = require('../../utils/driveDocument');
const { detectLanguage, decodeEntities } = require('../../utils/languageDetect');

const MAX_DEPTH = 6; // deeper lists and quotes stay at this level

const RTL = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/gu;
const LETTER = /\p{L}/gu;
const count = (text, re) => (text.match(re) || []).length;

/** The direction of a whole note: the one most of its letters are written in. */
function baseDirection(text) {
  const sample = text.length > 40000 ? text.slice(0, 20000) + text.slice(-20000) : text;
  const rtl = count(sample, RTL);
  // Arabic and Hebrew notes hold many Latin names and terms, and their words are shorter: 40% is already the main script.
  return rtl > 0 && rtl >= count(sample, LETTER) * 0.4 ? 'rtl' : 'ltr';
}

/** The direction of one block: the note's, unless the block is written the other way. */
function direction(text, base) {
  const rtl = count(text, RTL);
  if (base === 'rtl') return rtl === 0 && count(text, LETTER) > 40 ? 'ltr' : 'rtl'; // a short Latin heading or term stays aligned with the rest
  return rtl > 0 && rtl > (count(text, LETTER) - rtl) ? 'rtl' : 'ltr';
}

// Scripts languageDetect has no language for, and the ones it names only with enough text.
const SCRIPT_LANG = [['Khmer', 'km'], ['Lao', 'lo'], ['Myanmar', 'my'], ['Sinhala', 'si'], ['Hangul', 'ko'], ['Hiragana', 'ja'], ['Katakana', 'ja'],
  ['Han', 'zh'], ['Thai', 'th'], ['Hebrew', 'he'], ['Arabic', 'ar'], ['Devanagari', 'hi'], ['Bengali', 'bn'], ['Tamil', 'ta'], ['Telugu', 'te'],
  ['Kannada', 'kn'], ['Malayalam', 'ml'], ['Gujarati', 'gu'], ['Gurmukhi', 'pa'], ['Oriya', 'or'], ['Tibetan', 'bo'], ['Ethiopic', 'am'],
  ['Georgian', 'ka'], ['Armenian', 'hy'], ['Greek', 'el'], ['Cyrillic', 'ru']].map(([s, l]) => [new RegExp(`\\p{Script=${s}}`, 'gu'), l]);

/** { lang, region }: which shapes a font uses (Chinese, Japanese and Korean share code points), where lines may break. */
function language(text, dir) {
  // A few slices are enough, and the detector takes minutes for a long text without spaces (a Chinese or Thai transcript).
  const step = Math.floor(text.length / 4);
  const found = detectLanguage(text.length <= 6000 ? text : [0, 1, 2, 3].map((i) => text.slice(i * step, i * step + 1500)).join('\n'));
  // A note that mixes Arabic with many Latin terms can be taken for a Latin language: the direction knows better.
  if (found.code && (dir !== 'rtl' || ['ar', 'he', 'fa', 'ur'].includes(found.code))) {
    const region = { chinese: 'CN', chinese_traditional: 'TW', chinese_traditional_hk: 'HK' }[found.key] || null;
    return { lang: found.code === 'no' ? 'nb' : found.code, region };
  }
  const sample = text.slice(0, 20000);
  const letters = count(sample, LETTER);
  for (const [re, lang] of SCRIPT_LANG) {
    const n = count(sample, re);
    if (n && (n >= letters * 0.3 || ((lang === 'ja' || lang === 'ko') && n >= letters * 0.1))) return { lang, region: lang === 'zh' ? 'CN' : null };
  }
  return { lang: dir === 'rtl' ? 'ar' : 'en', region: null };
}

/** Words as a reader counts them: Chinese, Japanese, Thai, Khmer, Lao and Burmese do not put spaces between them. */
function countWords(text) {
  const spaced = text.split(/\s+/).filter(Boolean).length;
  const unspaced = count(text, /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Khmer}\p{Script=Lao}\p{Script=Myanmar}]/gu);
  if (unspaced < text.length * 0.2) return spaced;
  let words = 0;
  // In pieces: Node 20 needs minutes for one very long line. A word cut at the end of a piece does not matter for the count.
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
  for (const part of text.match(/[^\n]{1,1000}/g) || []) for (const s of segmenter.segment(part)) if (s.isWordLike) words++;
  return words;
}

/** Characters neither file can hold (XML refuses control characters), plus line endings. */
function cleanText(text) {
  return String(text ?? '').toWellFormed().replace(/\r\n?|\p{Zl}|\p{Zp}/gu, '\n').replace(/(?![\n\t])\p{Cc}|\p{Noncharacter_Code_Point}|\uFEFF/gu, '');
}

const ROW = /^\s*\|.*\|\s*$/;
const DELIMITER = /^(?=.*\|)\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const LIST_LINE = /^( *)(?:[-*+]|\d+[.)]) +\S/;
const splitRow = (line) => line.trim().replace(/^\|/, '').replace(/(^|[^\\])\|$/, '$1').split(/(?<!\\)\|/).map((c) => c.trim());

/**
 * Repairs what the notes do that strict Markdown reads differently from the apps:
 * - "text\n---" is text and a divider, not a heading;
 * - a table may be indented under a bullet, follow a line directly, miss its |---| row or have more cells in a row than in the
 *   header (Markdown drops those cells);
 * - the first bullet of a list may be indented;
 * - a line after a bullet or a quote is its own paragraph.
 */
function repairMarkdown(md) {
  const out = [];
  const lines = md.split('\n');
  let inCode = false;
  let shift = null; // indentation of the list we are in
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\t/g, '    ');
    if (/^\s*```/.test(line)) { inCode = !inCode; shift = null; out.push(line.trimStart()); continue; }
    if (inCode) { out.push(lines[i]); continue; }

    const next = lines[i + 1] || '';
    if (line.includes('|') && !DELIMITER.test(line) && (DELIMITER.test(next) || (ROW.test(line) && ROW.test(next)))) {
      const rows = [line];
      let align = [];
      let j = i + 1;
      if (DELIMITER.test(next)) { align = splitRow(next); j++; }
      for (; j < lines.length && lines[j].trim() && lines[j].includes('|'); j++) if (!DELIMITER.test(lines[j])) rows.push(lines[j]);
      const cells = rows.map(splitRow);
      const width = Math.max(...cells.map((c) => c.length));
      const row = (c) => `| ${Array.from({ length: width }, (_, k) => c[k] ?? '').join(' | ')} |`;
      out.push('', row(cells[0]), row(Array.from({ length: width }, (_, k) => align[k] || '---')), ...cells.slice(1).map(row), '');
      i = j - 1;
      continue;
    }

    if (/^ {0,3}(-{3,}|={3,}|\*{3,}|_{3,})\s*$/.test(line)) { out.push('', /=/.test(line) ? line : '---', ''); shift = null; continue; }

    const item = LIST_LINE.exec(line);
    if (item) {
      if (shift === null) shift = item[1].length;
      out.push(line.slice(Math.min(shift, item[1].length)));
      continue;
    }
    if (line.trim()) {
      // The apps show every line as it stands; Markdown would join this one to the bullet or quote above it.
      const above = out[out.length - 1] || '';
      if ((shift !== null && !line.startsWith(' ')) || (/^ {0,3}>/.test(above) && !/^ {0,3}>/.test(line))) { if (above.trim()) out.push(''); }
      if (!line.startsWith(' ')) shift = null;
    }
    out.push(line);
  }
  return out.join('\n');
}

// Text indented by four spaces is not code in these notes, only text that was indented.
const markdown = new Marked({ gfm: true, breaks: true, tokenizer: { code() { return undefined; } } });

const safeHref = (href) => (/^(https?:\/\/|mailto:|tel:)/i.test(href || '') ? String(href).replace(/\s/g, '%20') : null);

// A Chinese or Japanese "**重要：**这" is not bold in strict Markdown (no space after the closing stars), and stars would show.
const LOOSE = /\*\*(?=\S)([^*\n]+?)\*\*|(?<=[^\x00-\x7F])\*(?=\S)([^*\n]+?)\*|\*(?=\S)([^*\n]+?)\*(?=[^\x00-\x7F])/g;

function pushText(runs, text, style) {
  if (style.code) { if (text) runs.push({ ...style, text }); return; }
  let last = 0;
  const add = (t, extra) => {
    if (!t) return;
    const prev = runs[runs.length - 1];
    const run = { ...style, ...extra, text: t };
    if (prev && prev.text && ['bold', 'italic', 'strike', 'code', 'href'].every((k) => prev[k] === run[k])) prev.text += t; else runs.push(run);
  };
  for (const m of text.matchAll(LOOSE)) {
    add(text.slice(last, m.index));
    add(m[1] ?? m[2] ?? m[3], m[1] !== undefined ? { bold: true } : { italic: true });
    last = m.index + m[0].length;
  }
  add(text.slice(last));
}

const HTML_STYLE = { b: 'bold', strong: 'bold', i: 'italic', em: 'italic', s: 'strike', del: 'strike' };
const HTML_DROPPED = new Set(['u', 'sub', 'sup', 'span', 'mark', 'small', 'font', 'p', 'div', 'center', 'ul', 'ol', 'li', 'a', 'code', 'kbd']);

/** Inline tokens to runs. HTML that only styles is applied or dropped; any other "<...>" is text of the note. */
function toRuns(tokens, style = {}, runs = []) {
  let current = style;
  for (const t of tokens || []) {
    switch (t.type) {
      case 'strong': toRuns(t.tokens, { ...current, bold: true }, runs); break;
      case 'em': toRuns(t.tokens, { ...current, italic: true }, runs); break;
      case 'del': toRuns(t.tokens, { ...current, strike: true }, runs); break;
      case 'codespan': pushText(runs, t.text, { ...current, code: true }); break;
      case 'br': runs.push({ br: true }); break;
      case 'link': {
        const href = safeHref(t.href);
        toRuns(t.tokens, href ? { ...current, href } : current, runs);
        break;
      }
      case 'image': pushText(runs, t.text || t.href || '', safeHref(t.href) ? { ...current, href: safeHref(t.href) } : current); break;
      case 'checkbox': break; // kept on the list item
      case 'html': {
        const tag = /^<(\/?)([a-z]+)\b[^>]*>$/i.exec(t.text.trim());
        const name = tag && tag[2].toLowerCase();
        if (name === 'br') runs.push({ br: true });
        else if (name && HTML_STYLE[name]) current = { ...current, [HTML_STYLE[name]]: !tag[1] || style[HTML_STYLE[name]] };
        else if (!name || !HTML_DROPPED.has(name)) htmlText(runs, t.text, current);
        break;
      }
      default:
        if (t.tokens && t.tokens.length) toRuns(t.tokens, current, runs);
        else pushText(runs, t.type === 'escape' ? t.text : decodeEntities(t.text ?? t.raw ?? ''), current);
    }
  }
  return runs;
}

function htmlText(runs, html, style) {
  const text = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?([a-z]+)\b[^>]*>/gi, (m, name) => (HTML_STYLE[name.toLowerCase()] || HTML_DROPPED.has(name.toLowerCase()) ? '' : m));
  decodeEntities(text).split('\n').forEach((line, i) => { if (i) runs.push({ br: true }); pushText(runs, line, style); });
}

const runsText = (runs) => runs.map((r) => r.text ?? '\n').join('');

/** No line breaks or spaces at the start, no line breaks at the end: an empty result means the block has nothing to show. */
function trimRuns(runs) {
  const blank = (r) => r && (r.br || !r.text.trim());
  let a = 0;
  let b = runs.length;
  while (a < b && blank(runs[a])) a++;
  while (b > a && blank(runs[b - 1])) b--;
  const kept = runs.slice(a, b);
  if (kept.length && !kept[0].code) kept[0] = { ...kept[0], text: kept[0].text.trimStart() };
  return kept;
}

function toBlocks(tokens, base, depth = 0) {
  const blocks = [];
  const paragraph = (runs) => { const r = trimRuns(runs); if (r.length) blocks.push({ type: 'paragraph', dir: direction(runsText(r), base), runs: r }); };
  for (const t of tokens || []) {
    switch (t.type) {
      case 'space': case 'def': case 'checkbox': break;
      case 'hr': blocks.push({ type: 'rule' }); break;
      case 'heading': {
        const runs = trimRuns(toRuns(t.tokens));
        if (runs.length) blocks.push({ type: 'heading', level: t.depth, dir: direction(runsText(runs), base), runs });
        break;
      }
      case 'code': blocks.push({ type: 'code', text: t.text.replace(/\t/g, '    ') }); break;
      case 'blockquote': {
        const inner = toBlocks(t.tokens, base, depth + 1);
        if (depth >= MAX_DEPTH) blocks.push(...inner);
        else if (inner.length) blocks.push({ type: 'quote', dir: direction(t.text, base), blocks: inner });
        break;
      }
      case 'list': {
        const dir = direction(t.raw, base);
        // Every block of an item follows the list, so bullets and text stay on one side.
        const items = t.items.map((it) => {
          const inner = toBlocks(it.tokens, dir, depth + 1).map((b) => (b.type === 'paragraph' ? { ...b, dir } : b));
          if (it.task) {
            const box = { text: it.checked ? '☑ ' : '☐ ' };
            if (inner[0]?.type === 'paragraph') inner[0].runs.unshift(box); else inner.unshift({ type: 'paragraph', dir, runs: [box] });
          }
          return inner;
        });
        if (depth >= MAX_DEPTH) items.forEach((it) => blocks.push(...it));
        else blocks.push({ type: 'list', ordered: !!t.ordered, start: t.ordered && Number.isSafeInteger(Number(t.start)) ? Number(t.start) : 1, dir, items });
        break;
      }
      case 'table': {
        const cell = (c) => trimRuns(toRuns(c.tokens));
        blocks.push({ type: 'table', dir: direction(t.raw, base), align: t.align.map((a) => a || null), header: t.header.map(cell), rows: t.rows.map((r) => r.map(cell)) });
        break;
      }
      case 'html': { const runs = []; htmlText(runs, t.text, {}); paragraph(runs); break; }
      default: paragraph(toRuns(t.tokens && t.tokens.length ? t.tokens : [t]));
    }
  }
  return blocks;
}

const SOURCE_TYPES = { recording: 'Audio Recording', pdf: 'PDF Upload', video: 'YouTube Video', scan: 'Scanned Document', upload: 'File Upload', meeting: 'Meeting Transcription' };

/** @returns {{ title, titleDir, meta, dir, lang, region, blocks }} */
function buildDocument(note) {
  const content = cleanText(note.formatted_content || note.content || '');
  const title = cleanText(note.title).replace(/\s+/g, ' ').trim() || 'Untitled Note';
  const base = baseDirection(content.trim() ? content : title);
  const meta = [];
  if (note.source_type) meta.push(SOURCE_TYPES[note.source_type] || cleanText(note.source_type));
  if (note.created_at) meta.push(new Date(note.created_at).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }));
  meta.push(`${countWords(content).toLocaleString('en-US')} words`);
  return {
    title,
    titleDir: direction(title, base),
    meta: meta.join('  •  '),
    dir: base,
    ...language(content.trim() ? content : title, base),
    blocks: toBlocks(markdown.lexer(repairMarkdown(toMarkdown(content))), base),
  };
}

/** Chances to break words that are wider than a line or a table column (links, German compounds): they would run off the page. For the PDF only; Word does this itself. */
function breakLongWords(doc) {
  const fix = (runs, max) => runs.map((r) => (r.text && r.text.length > max ? { ...r, text: r.text.replace(LONG_WORD, (w) => (w.length <= max ? w : softBreaks(w, Math.max(6, max >> 1)))) } : r));
  const walk = (blocks, max) => blocks.map((b) => {
    if (b.type === 'list') return { ...b, items: b.items.map((i) => walk(i, max - 6)) };
    if (b.type === 'quote') return { ...b, blocks: walk(b.blocks, max - 3) };
    if (b.type === 'table') { const n = Math.max(8, Math.floor(90 / b.header.length)); return { ...b, header: b.header.map((c) => fix(c, n)), rows: b.rows.map((r) => r.map((c) => fix(c, n))) }; }
    if (b.type === 'code') return { ...b, text: b.text.replace(/[\x21-\x7E]{80,}/g, (w) => softBreaks(w, 40, true)) };
    return b.runs ? { ...b, runs: fix(b.runs, b.type === 'heading' ? 40 : max) } : b;
  });
  return { ...doc, title: fix([{ text: doc.title }], 30)[0].text, blocks: walk(doc.blocks, 70) };
}
const SOFT_HYPHEN = '\u00AD';
const ZERO_WIDTH_SPACE = '\u200B';
const LONG_WORD = /(?:[\x21-\x7E\u00AD]|\p{Script=Latin}|\p{Script=Greek}|\p{Script=Cyrillic}|\p{Script=Armenian}|\p{Script=Georgian}){9,}/gu;
/** Between letters a soft hyphen (shown only where the line breaks); in code, links and numbers an invisible space. */
function softBreaks(word, every, code = false) {
  let out = '';
  for (let i = 0; i < word.length; i += every) {
    const part = word.slice(i, i + every);
    out += i === 0 ? part : (!code && /\p{L}{2}$/u.test(word.slice(0, i)) && /^\p{L}{2}/u.test(part) && !/[\d_/\\=&?%]/.test(word) ? SOFT_HYPHEN : ZERO_WIDTH_SPACE) + part;
  }
  return out;
}

module.exports = { buildDocument, breakLongWords, repairMarkdown, baseDirection, direction, language, countWords };
