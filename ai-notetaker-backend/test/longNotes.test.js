// Sources over 100,000 characters: split into parts, formatted separately, joined into one note (utils/longNote.js and
// formatInParts in services/formattingService.js). Every string here is made up for the test.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createHash } = require('node:crypto');
const { PART_TOKENS, MAX_PART_TOKENS, MAX_PARTS, estimateTokens, splitInto, splitSource, partRule, joinParts, NOTICES } = require('../src/utils/longNote');

const signalCalls = [];
// The service loads the Anthropic client and the database at require time; give it stand-ins (no key, no network).
function loadService(create) {
  const fake = (rel, exports) => { const p = require.resolve(path.join(__dirname, '../src', rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
  signalCalls.length = 0;
  fake('config/openai.js', { anthropic: { messages: { create } }, MODELS: { GPT4_MINI: 'default-model' }, llmUsage: { withFeature: (f, fn) => fn() } });
  fake('config/supabase.js', { supabaseAdmin: {} });
  fake('services/signals.js', { haikuFallback: (i) => signalCalls.push(['fallback', i.reason]), outputSanity: (f, code) => signalCalls.push(['sanity', code]), formattingFailed: (i) => signalCalls.push(['failed', i.cause]) });
  delete require.cache[require.resolve('../src/services/formattingService')];
  return require('../src/services/formattingService');
}

const EN = (i) => `Sentence number ${i} explains that enzyme ${i} speeds up the reaction inside the cell. `;
const many = (f, chars) => { let s = ''; for (let i = 0; s.length < chars; i++) s += f(i); return s; };
const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const reply = (text, stop_reason = 'end_turn') => ({ content: [{ type: 'text', text }], stop_reason });
const sourceOf = (params) => params.messages[0].content.split('\n---\n').slice(1).join('\n---\n').replace(/\n---$/, '');
const partOf = (params) => { const m = params.system.match(/You are given part (\d+) of (\d+)/); return m ? Number(m[1]) : null; };
const body = (n) => `• point of part ${n}\n`.repeat(200);
const good = (params) => { const n = partOf(params); return reply(n === 1 ? `## 🚀 Overview\n• first topic\n\n---\n\n## Section 1\n${body(1)}` : `@@ topic of part ${n}\n\n## Section ${n}\n${body(n)}`); };

const SAMPLES = {
  'English sentences': many(EN, 250000),
  'no punctuation, no newlines': many((i) => `word${i} and then we go on `, 250000),
  'no spaces at all': 'a'.repeat(250000),
  'Chinese': many((i) => `第${i}种酶是加速细胞内化学反应的蛋白质。`, 150000),
  'Chinese without punctuation': '酶是加速细胞内化学反应的蛋白质'.repeat(9000),
  'Arabic without punctuation': many((i) => `هذا هو الدرس رقم ${i} في الكيمياء `, 160000),
  'Hindi': many((i) => `यह अध्याय ${i} का उदाहरण है। `, 170000),
  'emoji only': '👩‍🔬🧪👍🏽'.repeat(14000),
  'paragraphs': many((i) => `${EN(i)}${EN(i)}\n\n`, 200000),
  'PDF lines': many((i) => `line ${i} of the document\n`, 180000),
};

for (const [name, text] of Object.entries(SAMPLES)) {
  test(`split: ${name}: nothing lost or doubled, even sizes, no broken character`, () => {
    const { parts, coveredPercent } = splitSource(text);
    assert.equal(parts.join(''), text);
    assert.equal(coveredPercent, 100);
    assert.equal(parts.length, Math.max(2, Math.ceil(estimateTokens(text) / PART_TOKENS)));
    for (const p of parts) {
      assert.equal(loneSurrogate.test(p), false);
      assert.ok(estimateTokens(p) <= PART_TOKENS * 1.2, `${estimateTokens(p)}`);
      assert.ok(estimateTokens(p) >= estimateTokens(text) / parts.length * 0.8);
    }
  });
}

test('split: cuts fall at the best place there is', () => {
  for (const p of splitSource(SAMPLES.paragraphs).parts.slice(0, -1)) assert.ok(p.endsWith('\n\n'));
  for (const name of ['English sentences', 'Hindi']) for (const p of splitSource(SAMPLES[name]).parts.slice(0, -1)) assert.match(p, /[.।]\s$/);
  for (const p of splitSource(SAMPLES.Chinese).parts.slice(0, -1)) assert.ok(p.endsWith('。'));
  for (const name of ['no punctuation, no newlines', 'Arabic without punctuation']) for (const p of splitSource(SAMPLES[name]).parts.slice(0, -1)) assert.match(p, /\s$/);
  // a decimal point is not the end of a sentence
  for (const p of splitSource(many((i) => `value ${i}.25 `, 120000)).parts.slice(0, -1)) assert.match(p, /\.25 $/);
  // a joined emoji and a skin tone stay whole
  for (const p of splitSource(SAMPLES['emoji only']).parts.slice(1)) assert.match(p, /^(?:👩|🧪|👍)/u);
});

test('split: above the cap parts grow first, then the end is left out and the share is stated', () => {
  const grown = splitSource(many(EN, 900000)); // 300,000 estimated tokens: more than 9 parts of 27,000
  assert.equal(grown.parts.length, MAX_PARTS);
  assert.equal(grown.coveredPercent, 100);
  const huge = many(EN, 1600000);
  const cut = splitSource(huge);
  assert.equal(cut.parts.length, MAX_PARTS);
  assert.ok(huge.startsWith(cut.parts.join('')));
  assert.ok(cut.coveredPercent >= 60 && cut.coveredPercent < 70, String(cut.coveredPercent));
  for (const p of cut.parts) assert.ok(estimateTokens(p) <= MAX_PART_TOKENS * 1.2);
  assert.match(cut.parts[8], /\. $/);
});

test('splitInto halves a part without loss', () => {
  const halves = splitInto(SAMPLES.Hindi, 2);
  assert.equal(halves.length, 2);
  assert.equal(halves.join(''), SAMPLES.Hindi);
});

test('join: one overview with the later parts\' points, dividers between parts, no marks left', () => {
  const out = joinParts([
    { formatted: '## 🚀 Overview\n• one\n• two\n\n---\n\n## A\n• a\n\n---' },
    { formatted: '@@ three | four\n• @@ five\n\n---\n\n## B\n• b\n' },
    { formatted: '## C\n• c' },
  ]);
  assert.equal(out, '## 🚀 Overview\n• one\n• two\n• three / four\n• five\n\n---\n\n## A\n• a\n\n---\n\n## B\n• b\n\n---\n\n## C\n• c');
});

test('join: a section cut in two keeps one heading; an open code block is closed; a long first section is not an overview', () => {
  assert.equal(joinParts([{ formatted: '## Overview\n• o\n\n## 🔬 Acids\n• a' }, { formatted: '## 🧪 Acids\n• b' }]), '## Overview\n• o\n\n## 🔬 Acids\n• a\n\n• b');
  assert.match(joinParts([{ formatted: '## A\n```\ncode' }, { formatted: '## B\n• b' }]), /code\n```\n\n---\n\n## B/);
  const long = `## A\n${'• x\n'.repeat(40)}\n## B\n• b`;
  assert.equal(joinParts([{ formatted: long }, { formatted: '@@ topic\n## C\n• c' }]).includes('topic'), false);
});

test('join: the added overview points use the overview\'s own bullet', () => {
  assert.match(joinParts([{ formatted: '## Overview\n\n- one\n\n---\n\n## A\n- a' }, { formatted: '@@ two\n## B\n- b' }]), /^## Overview\n\n- one\n- two\n\n---/);
});

test('notices: in the note\'s language, as a quote box both apps draw, never with a table character', () => {
  for (const { capped, unformatted: failed } of Object.values(NOTICES)) {
    assert.ok(capped.includes('{p}') && capped.includes('Raw') || capped.includes('“Raw”'));
    assert.equal(/[|\n]/.test(capped + failed), false);
  }
  const out = joinParts([{ formatted: '## Overview\n• o\n\n## A\n• a' }], { coveredPercent: 64, language: 'english' });
  assert.ok(out.startsWith('> ⚠️ This text is very long, so only the first part (about 64%) is formatted here.'));
  assert.equal(out.split('about 64%').length, 3, 'at the top and at the end');
  assert.match(joinParts([{ formatted: '## A\n• a' }, { raw: 'x' }], { language: 'icelandic' }), /> ⚠️ This section could not be formatted/);
});

// The whole request of a note at the limit, as the code before the split sent it (hash taken from main at 825bc44). Notes not in English
// go to Sonnet 5.5 since (formattingLanguageModel.test.js); with that switched off the Hindi request is the old one too.
test('a note of exactly 100,000 characters is sent as before, in one request', async (t) => {
  process.env.SONNET_FORMAT_LANGUAGES = 'none';
  t.after(() => { delete process.env.SONNET_FORMAT_LANGUAGES; });
  const calls = [];
  const svc = loadService(async (p) => { calls.push(p); return good({ system: 'You are given part 1 of 1' }); });
  const text = many(EN, 100000).slice(0, 100000);
  assert.equal(text.length, 100000);
  await svc.formatNoteContent(text, 'video', 'Enzymes', 'en');
  await svc.formatNoteContent(many((i) => `यह अध्याय ${i} का उदाहरण है। `, 60000).slice(0, 60000), 'pdf', '', 'hi');
  assert.equal(calls.length, 2);
  assert.equal(createHash('sha256').update(JSON.stringify(calls)).digest('hex'), 'b601f7ad49106069ec1dd591cab043af0d5c4298b4dbe7b39b5d2236ef4458fd');
  assert.equal(calls.some((c) => /PART OF A LONGER SOURCE/.test(c.system)), false);
});

test('one character more is split: whole source sent, three requests at a time, one language rule, one note', async () => {
  const text = many(EN, 400000);
  const calls = []; let active = 0; let peak = 0;
  const svc = loadService(async (p) => { calls.push(p); peak = Math.max(peak, ++active); await new Promise((r) => setTimeout(r, 5 * (4 - partOf(p) % 4))); active--; return good(p); });
  const out = await svc.formatNoteContent(text, 'video', 'Enzymes', 'en');
  assert.equal(calls.length, 5);
  assert.equal(peak, 3);
  for (const c of calls) { assert.equal(c.model, 'claude-sonnet-5-5'); assert.equal(c.max_tokens, 21333); assert.equal('temperature' in c, false); }
  const inOrder = [...calls].sort((a, b) => partOf(a) - partOf(b));
  assert.equal(inOrder.map(sourceOf).join(''), text);
  assert.equal(new Set(calls.map((c) => c.system.split('\n\nIMPORTANT: ')[1])).size, 1);
  for (const c of calls) { assert.ok(c.system.startsWith(svc.SYSTEM_PROMPT)); assert.equal(/Content truncated/.test(JSON.stringify(c)), false); }
  assert.deepEqual(out.match(/^## .*/gm), ['## 🚀 Overview', '## Section 1', '## Section 2', '## Section 3', '## Section 4', '## Section 5']);
  assert.ok(out.startsWith('## 🚀 Overview\n• first topic\n• topic of part 2\n• topic of part 3\n• topic of part 4\n• topic of part 5\n\n---'));
  assert.deepEqual(signalCalls, []);
  calls.length = 0;
  await svc.formatNoteContent(many(EN, 100000).slice(0, 100000) + 'x', 'video', 'Enzymes', 'en');
  assert.equal(calls.length, 2);
});

test('the language comes from the whole source, also for a part that is in another language', async () => {
  const text = many((i) => `यह अध्याय ${i} का उदाहरण है और हम इसे पढ़ेंगे। `, 150000) + many(EN, 5000);
  const systems = [];
  const svc = loadService(async (p) => { systems.push(p.system); return good(p); });
  await svc.formatNoteContent(text, 'video', '', 'hi');
  assert.ok(systems.length > 3);
  for (const s of systems) assert.match(s, /Write all output in Hindi/);
});

test('one part failing on both models: its original text stays in place under a notice, reported once', async () => {
  const text = many(EN, 400000);
  let failed = '';
  const seen = [];
  const svc = loadService(async (p) => { seen.push(p); if ([2, 3].includes(partOf(p))) { if (partOf(p) === 2) failed = sourceOf(p); throw Object.assign(new Error('overloaded'), { status: 529 }); } return good(p); });
  const out = await svc.formatNoteContent(text, 'video', 'Enzymes', 'en');
  assert.ok(failed.length > 10000 && out.includes(failed.trim()));
  assert.equal(out.split('This section could not be formatted').length, 3);
  assert.ok(out.indexOf('## Section 1') < out.indexOf(failed.trim()) && out.indexOf(failed.trim()) < out.indexOf('## Section 4'));
  assert.deepEqual(signalCalls, [['fallback', 'http-529'], ['failed', 'http-529']]);
  assert.equal(seen.filter((p) => p.model === 'default-model').every((p) => !('output_config' in p) && p.max_tokens === 16000), true);
});

test('a broken reply for one part is kept as original text too; every part failing gives the basic format', async () => {
  const text = many(EN, 150000);
  let svc = loadService(async (p) => (partOf(p) === 2 ? reply('I’m sorry, I can’t help with that.') : good(p)));
  const out = await svc.formatNoteContent(text, 'video', '', 'en');
  assert.match(out, /This section could not be formatted/);
  assert.ok(out.endsWith(text.slice(-200).trim()));
  assert.deepEqual(signalCalls, [['sanity', 'refusal']]);
  // a reply that is broken once is made up for by doing the part again in halves
  let first = true;
  svc = loadService(async (p) => { if (partOf(p) === 2 && first) { first = false; return reply('## x'); } return good(p); });
  assert.equal(/could not be formatted/.test(await svc.formatNoteContent(text, 'video', '', 'en')), false);
  assert.deepEqual(signalCalls, []);
  svc = loadService(async () => { throw new TypeError('down'); });
  assert.equal(await svc.formatNoteContent(text, 'video', '', 'en'), svc.basicFormat(text));
  assert.deepEqual(signalCalls, [['fallback', 'TypeError'], ['failed', 'TypeError']]);
});

test('a part cut off at the output limit is done again in two halves; a half cut off again is kept as original text', async () => {
  const text = many(EN, 150000);
  const limit = estimateTokens(text) / 3;
  const seen = [];
  let svc = loadService(async (p) => { seen.push(sourceOf(p)); return estimateTokens(sourceOf(p)) > limit ? { ...good(p), stop_reason: 'max_tokens' } : good(p); });
  const out = await svc.formatNoteContent(text, 'video', '', 'en');
  assert.equal(seen.length, 6); // two parts, each again as two halves
  assert.equal(out.match(/Overview/g).length, 1);
  assert.equal(/could not be formatted/.test(out), false);
  let calls = 0;
  svc = loadService(async (p) => { calls++; return partOf(p) === 1 ? good(p) : { ...good(p), stop_reason: 'max_tokens' }; });
  const raw = await svc.formatNoteContent(text, 'video', '', 'en');
  assert.equal(calls, 4);
  assert.deepEqual(signalCalls, [['sanity', 'partial']]);
  assert.ok(raw.includes(text.slice(-5000).trim()));
});

test('no request starts after the time limit; the parts left are kept as original text', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const text = many(EN, 400000);
  let calls = 0;
  const svc = loadService(async (p) => { calls++; if (calls === 3) t.mock.timers.tick(10 * 60_000 + 1); return good(p); });
  const out = await svc.formatNoteContent(text, 'video', '', 'en');
  assert.equal(calls, 3);
  assert.ok(out.includes(text.slice(-5000).trim()));
  assert.deepEqual(signalCalls, [['failed', 'deadline']]);
});

test('above the cap: nine requests at most, and the note says that only the first part is formatted', async () => {
  let calls = 0;
  const svc = loadService(async (p) => { calls++; return good(p); });
  const out = await svc.formatNoteContent(many(EN, 1600000), 'pdf', '', 'en');
  assert.equal(calls, MAX_PARTS);
  assert.match(out, /^> ⚠️ This text is very long, so only the first part \(about 6\d%\) is formatted here\. The complete original text is still in this note/);
  assert.match(out, /## Section 9/);
});

test('part rule: only the first part writes the overview', () => {
  assert.match(partRule(0, 3), /part 1 of 3.*Start with the overview section/s);
  assert.match(partRule(2, 3), /part 3 of 3.*do NOT write an overview/s);
});

test('part rule: every part is told to state only what its text states', () => {
  for (const i of [0, 1]) assert.match(partRule(i, 2), /every number, name, term, property and cause in your notes must be stated in the text/);
});
