const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');
const { buildDocument, breakLongWords, countWords } = require('../src/services/noteExport/noteDocument');
const { splitByDirection } = require('../src/services/noteExport/docxFile');
const { exportFileName, contentDisposition } = require('../src/services/noteExport/fileName');
const { exportNote, LIMITS } = require('../src/services/noteExport');
const samples = require('./helpers/exportSamples');

const build = (md, title = 'T') => buildDocument({ title, formatted_content: md });
const text = (runs) => runs.map((r) => r.text ?? '\n').join('');
/** A short picture of the blocks: "h2 Title", "ul[a|b[ul[c]]]". */
const shape = (blocks) => blocks.map((b) => {
  if (b.type === 'list') return `${b.ordered ? `ol${b.start}` : 'ul'}[${b.items.map((i) => shape(i)).join('|')}]`;
  if (b.type === 'quote') return `quote(${shape(b.blocks)})`;
  if (b.type === 'table') return `table(${[b.header, ...b.rows].map((r) => r.map(text).join(',')).join(';')})`;
  if (b.type === 'code') return `code(${b.text})`;
  return b.type === 'rule' ? 'hr' : `${b.type === 'heading' ? `h${b.level} ` : ''}${text(b.runs)}`;
}).join(' ');

test('bullets are real lists, and nested items appear once', () => {
  assert.equal(shape(build('• one\n  • two\n    – three\n• four').blocks), 'ul[one ul[two ul[three]]|four]');
  assert.equal(shape(build('1. first\n  • detail\n2. second').blocks), 'ol1[first ul[detail]|second]');
  assert.equal(shape(build('3. c\n4. d').blocks), 'ol3[c|d]');
  assert.equal(shape(build('Intro\n\n  • indented from the start\n    • child').blocks), 'Intro ul[indented from the start ul[child]]');
  assert.equal(shape(build('- [x] done\n- [ ] open').blocks), 'ul[☑ done|☐ open]');
});

test('lines stay as the apps show them', () => {
  assert.equal(shape(build('• item\nAfter the list').blocks), 'ul[item] After the list');
  assert.equal(shape(build('> quote\nAfter the quote').blocks), 'quote(quote) After the quote');
  assert.equal(shape(build('Text\n---\nMore').blocks), 'Text hr More', 'a divider does not make a heading of the line above');
  assert.equal(shape(build('line 1\nline 2').blocks), 'line 1\nline 2');
  assert.equal(shape(build('    four spaces are not code').blocks), 'four spaces are not code');
});

test('tables: indented, without a blank line, without the |---| row, with uneven rows', () => {
  assert.equal(shape(build('Intro\n| A | B |\n|---|---|\n| 1 | 2 |\nAfter').blocks), 'Intro table(A,B;1,2) After');
  assert.equal(shape(build('• item\n  | A | B |\n  |---|---|\n  | 1 | 2 |').blocks), 'ul[item] table(A,B;1,2)');
  assert.equal(shape(build('| A | B |\n| 1 | 2 |').blocks), 'table(A,B;1,2)');
  assert.equal(shape(build('| A | B |\n|---|---|\n| 1 | 2 | extra |\n| x |').blocks), 'table(A,B,;1,2,extra;x,,)', 'no cell is lost');
  assert.deepEqual(build('| A | B | C |\n|:--|:-:|--:|\n| 1 | 2 | 3 |').blocks[0].align, ['left', 'center', 'right']);
  assert.equal(shape(build('```\n| a | b |\n| c | d |\n```').blocks), 'code(| a | b |\n| c | d |)');
});

test('bold, italic, code, links and HTML', () => {
  const runs = build('a **b *c*** `d*e` ~~f~~ [g](https://x.y) [h](javascript:alert) x<br>y <b>i</b> <T> &amp; 5 < 6').blocks[0].runs;
  assert.equal(text(runs), 'a b c d*e f g h x\ny i <T> & 5 < 6');
  const of = (t) => runs.find((r) => r.text === t);
  assert.ok(of('b ').bold && !of('b ').italic);
  assert.ok(of('c').bold && of('c').italic);
  assert.ok(of('d*e').code);
  assert.ok(of('f').strike);
  assert.equal(of('g').href, 'https://x.y');
  assert.ok(of('i').bold);
  assert.ok(runs.every((r) => !/javascript/.test(r.href || '')));
});

test('bold next to Chinese punctuation shows no stars', () => {
  const runs = build('**重要：**没有光').blocks[0].runs;
  assert.deepEqual(runs, [{ text: '重要：', bold: true }, { text: '没有光' }]);
  assert.equal(text(build('2 * 3 * 4 = 24').blocks[0].runs), '2 * 3 * 4 = 24');
});

test('direction: the note, its blocks and lists', () => {
  const arabic = buildDocument(samples.arabic);
  assert.equal(arabic.dir, 'rtl');
  assert.ok(arabic.blocks.filter((b) => b.dir).every((b) => b.dir === 'rtl'));
  const mixed = buildDocument(samples.mixed);
  assert.equal(mixed.dir, 'rtl');
  assert.equal(mixed.titleDir, 'rtl');
  assert.equal(mixed.lang, 'ar');
  assert.equal(mixed.blocks[0].dir, 'rtl', 'a short Latin heading stays on the side of the note');
  assert.equal(mixed.blocks.find((b) => b.type === 'paragraph').dir, 'ltr', 'an English paragraph reads left to right');
  const english = build('An English note about words.\n\nשלום לכולם וברוכים הבאים\n\nMore English text follows here, and some more.');
  assert.deepEqual([english.dir, ...english.blocks.map((b) => b.dir)], ['ltr', 'ltr', 'rtl', 'ltr']);
  for (const k of ['hebrew', 'urdu']) assert.equal(buildDocument(samples[k]).dir, 'rtl', k);
  assert.equal(buildDocument({ title: 'x', content: '' }).dir, 'ltr');
});

test('language decides the shapes of Chinese, Japanese and Korean characters', () => {
  const of = (k) => { const d = buildDocument(samples[k]); return d.lang + (d.region || ''); };
  assert.deepEqual(['chinese', 'japanese', 'korean', 'hindi', 'thai', 'english'].map(of), ['zhCN', 'ja', 'ko', 'hi', 'th', 'en']);
  assert.equal(buildDocument({ title: 'ខ្មែរ', formatted_content: 'ភាសាខ្មែរ គឺជាភាសា' }).lang, 'km');
  assert.equal(buildDocument({ title: '', formatted_content: '這個問題與學習有關，請說明實際應用並關注網絡資訊的發展' }).region, 'TW');
});

test('a long transcript without spaces or line breaks is read quickly', () => {
  const start = Date.now();
  const d = buildDocument({ title: 'x', content: '植物利用光能把二氧化碳和水转化为有机物，'.repeat(15000) });
  assert.equal(d.lang, 'zh');
  assert.ok(Date.now() - start < 8000);
});

test('words are counted in languages without spaces', () => {
  assert.equal(countWords('two words'), 2);
  assert.ok(countWords('植物利用光能把二氧化碳和水转化为有机物') > 5);
});

test('control characters and half characters cannot break a file', () => {
  const d = build(`a${String.fromCharCode(0, 8, 0xD83D)}b${String.fromCharCode(0x2028)}c`);
  assert.equal(text(d.blocks[0].runs), `a${String.fromCharCode(0xFFFD)}b\nc`);
});

test('a word wider than its column gets places to break, and loses nothing', () => {
  const long = 'Donaudampfschifffahrtsgesellschaftskapitänsmütze';
  const d = breakLongWords(build(`| A | B | C | D | E |\n|---|---|---|---|---|\n| ${long} | b | c | d | e |\n\nhttps://example.com/${'a1'.repeat(60)}`));
  const cell = d.blocks[0].rows[0][0][0].text;
  assert.ok(cell.split(String.fromCharCode(0xAD)).length > 3);
  assert.equal(cell.replaceAll(String.fromCharCode(0xAD), ''), long);
  const link = d.blocks[1].runs[0];
  assert.ok(link.text.includes(String.fromCharCode(0x200B)));
  assert.equal(link.href, `https://example.com/${'a1'.repeat(60)}`, 'the address itself is not touched');
});

test('file names keep the language of the title and are never empty', () => {
  assert.equal(exportFileName('Übersicht: Teil 1/2', 'pdf'), 'Übersicht Teil 1 2 - Scribe AI.pdf');
  assert.equal(exportFileName('प्रकाश संश्लेषण', 'docx'), 'प्रकाश संश्लेषण - Scribe AI.docx');
  for (const t of ['', null, '///', '...', '  ']) assert.equal(exportFileName(t, 'pdf'), 'Note - Scribe AI.pdf');
  const long = exportFileName('हिन्दी'.repeat(100), 'pdf');
  assert.ok(Buffer.byteLength(long) < 200 && !long.includes('�'));
  assert.ok(!/[\r\n"]/.test(exportFileName('a"\r\nX-Header: 1', 'pdf')));
});

test('Content-Disposition: the real name in filename*, plain ASCII beside it', () => {
  const name = exportFileName('مقدمة (1)', 'pdf');
  const header = contentDisposition(name);
  assert.match(header, /^attachment; filename="[\x20-\x7E]+"; filename\*=UTF-8''[A-Za-z0-9%._~!-]+$/);
  assert.equal(decodeURIComponent(header.split("UTF-8''")[1]), name);
  assert.match(contentDisposition(exportFileName('光合作用', 'pdf')), /filename="Note - Scribe AI\.pdf"/);
  assert.match(contentDisposition(exportFileName('Café – Über', 'pdf')), /filename="Cafe Uber - Scribe AI\.pdf"/);
});

// ---- Word file ----

const docxXml = async (note) => {
  const zip = await JSZip.loadAsync(await exportNote('docx', note, { footer: 'Created with Scribe AI' }));
  return { xml: await zip.file('word/document.xml').async('string'), numbering: await zip.file('word/numbering.xml').async('string') };
};

test('Word: lists, tables and headings are real ones', async () => {
  const { xml, numbering } = await docxXml(samples.english);
  const bullets = [...xml.matchAll(/<w:numPr><w:ilvl w:val="(\d)"\/>/g)].map((m) => m[1]);
  assert.deepEqual(bullets, ['0', '1', '2', '0', '0', '1', '0', '0', '0']);
  assert.ok(!/>•/.test(xml.replace(/ {2}• {2}/g, '')), 'no typed bullets');
  assert.match(numbering, /w:numFmt w:val="decimal"/);
  assert.equal((xml.match(/<w:tbl>/g) || []).length, 1);
  assert.equal((xml.match(/<w:tr>/g) || []).length, 3);
  assert.match(xml, /<w:tblHeader\/>/);
  assert.match(xml, /w:pStyle w:val="Heading2"/);
  assert.match(xml, /<w:b\/><w:bCs\/>[^>]*>?.*?Photosynthesis/);
  assert.equal((xml.match(/It happens in the/g) || []).length, 1);
  assert.ok(!xml.includes('w:bidi') && !xml.includes('<w:rtl/>'));
});

test('Word: two numbered lists each start at their own number', async () => {
  const { xml, numbering } = await docxXml({ title: 'T', formatted_content: '1. a\n2. b\n\nText\n\n1. c\n\nText\n\n5. d' });
  const ids = [...xml.matchAll(/<w:numId w:val="(\d+)"\/>/g)].map((m) => m[1]);
  assert.equal(ids[0], ids[1]);
  assert.equal(new Set(ids).size, 3);
  assert.match(numbering, /<w:start w:val="5"\/>/);
});

test('Word: right-to-left paragraphs, runs and tables are marked', async () => {
  const { xml } = await docxXml(samples.mixed);
  assert.match(xml, /<w:bidi\/>/);
  assert.match(xml, /<w:bidiVisual\/>/);
  assert.match(xml, /<w:rtl\/>/);
  const english = xml.match(/<w:p>(?:(?!<\/w:p>).)*This paragraph is written(?:(?!<\/w:p>).)*<\/w:p>/)[0];
  assert.ok(!english.includes('w:bidi') && !english.includes('w:rtl'));
});

test('Word: a run changes direction where the letters do', () => {
  assert.deepEqual(splitByDirection('بروتوكول TCP يضمن 100', 'rtl').map((p) => [p.text, p.rtl]), [['بروتوكول ', true], ['TCP', false], [' يضمن 100', true]]);
  assert.deepEqual(splitByDirection('only English, 5', 'ltr'), [{ text: 'only English, 5', rtl: false }]);
  assert.deepEqual(splitByDirection('see שלום now', 'ltr').map((p) => p.rtl), [false, true, false]);
});

// ---- Limits, with a stand-in for Typst ----

function fakeRenderer(script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-renderer-'));
  fs.writeFileSync(path.join(dir, 'typst'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return dir;
}
async function withLimits(changes, dir, run) {
  const before = { ...LIMITS };
  const env = process.env.EXPORT_RENDERER_DIR;
  Object.assign(LIMITS, changes);
  process.env.EXPORT_RENDERER_DIR = dir;
  try { return await run(); } finally {
    Object.assign(LIMITS, before);
    if (env === undefined) delete process.env.EXPORT_RENDERER_DIR; else process.env.EXPORT_RENDERER_DIR = env;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const pdf = (note = samples.english) => exportNote('pdf', note, { footer: 'f' });
const leftovers = () => fs.readdirSync(os.tmpdir()).filter((f) => /^export-/.test(f)).length;

test('a note over the size limit is refused with a clear message', async () => {
  await assert.rejects(pdf({ title: 'T', content: 'x'.repeat(LIMITS.chars + 1) }), (e) => e.statusCode === 413 && /too long for a PDF/.test(e.message));
});

test('a renderer that runs too long is stopped, and the files are removed', async () => {
  const files = leftovers();
  await withLimits({ jobMs: 1500 }, fakeRenderer('cat > /dev/null; exec sleep 30'), async () => {
    const start = Date.now();
    await assert.rejects(pdf(), (e) => e.statusCode === 413);
    assert.ok(Date.now() - start < 8000);
  });
  assert.equal(leftovers(), files);
});

test('a renderer that fails gives one plain error, without what it printed', async () => {
  await withLimits({}, fakeRenderer('echo "secret detail" >&2; exit 1'), () =>
    assert.rejects(pdf(), (e) => e.statusCode === 500 && e.message === 'Could not create the PDF. Please try again.'));
  await withLimits({}, path.join(os.tmpdir(), 'no-such-renderer'), () => assert.rejects(pdf(), (e) => e.statusCode === 500));
});

test('a renderer that runs out of memory means: too long', async () => {
  await withLimits({}, fakeRenderer('cat > /dev/null; kill -ABRT $$'), () => assert.rejects(pdf(), (e) => e.statusCode === 413));
});

test('exports run one at a time, the line is short, and it moves on after a failure', async () => {
  const log = path.join(os.tmpdir(), `export-order-${process.pid}`);
  await withLimits({ waiting: 2 }, fakeRenderer(`cat > /dev/null; echo start >> ${log}; sleep 0.3; echo end >> ${log}; printf '%%PDF'`), async () => {
    const all = await Promise.allSettled([pdf(), pdf(), pdf(), pdf()]);
    assert.deepEqual(all.map((r) => r.status), ['fulfilled', 'fulfilled', 'fulfilled', 'rejected']);
    assert.equal(all[3].reason.statusCode, 503);
    assert.equal((await pdf()).toString(), '%PDF');
  });
  assert.equal(fs.readFileSync(log, 'utf8'), 'start\nend\n'.repeat(4));
  fs.rmSync(log);
});

// ---- The real thing, where the renderer is installed (scripts/fetch-export-renderer.sh; the Docker build always checks it) ----

const renderer = [process.env.EXPORT_RENDERER_DIR, path.join(os.homedir(), '.cache/scribeai-export'), '/opt/export-renderer'].find((d) => d && fs.existsSync(path.join(d, 'typst')));
test('PDF: every sample renders', { skip: !renderer && 'Typst is not installed here' }, async () => {
  process.env.EXPORT_RENDERER_DIR = renderer;
  for (const [name, note] of Object.entries(samples)) {
    const file = await pdf(note);
    assert.equal(file.subarray(0, 4).toString(), '%PDF', name);
    assert.ok(file.length > 10000, name);
  }
  // Text of a note is data for Typst, never code.
  const code = await pdf({ title: '#panic("x")', formatted_content: '#read("/etc/passwd") $x$ #{1+1} @ref <label> \\ "quote' });
  assert.ok(code.length > 5000);
});
