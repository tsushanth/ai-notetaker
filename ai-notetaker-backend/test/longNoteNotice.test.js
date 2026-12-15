// A source over 100,000 characters is only formatted up to there. The note must say so, at its top and end, and nothing else may
// change: the model request, shorter notes, and the basic format used when formatting fails. Every string here is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createHash } = require('node:crypto');
const { addCappedNotice, withoutNotice, NOTICES } = require('../src/utils/longNote');

// The service loads the Anthropic client and the database at require time; give it stand-ins (no key, no network).
function loadService(create) {
  const fake = (rel, exports) => { const p = require.resolve(path.join(__dirname, '../src', rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
  fake('config/openai.js', { anthropic: { messages: { create } }, MODELS: { GPT4_MINI: 'default-model' }, llmUsage: { withFeature: (f, fn) => fn() } });
  fake('config/supabase.js', { supabaseAdmin: {} });
  fake('services/signals.js', { haikuFallback() {}, outputSanity() {}, formattingFailed() {} });
  delete require.cache[require.resolve('../src/services/formattingService')];
  return require('../src/services/formattingService');
}

const many = (f, chars) => { let s = ''; for (let i = 0; s.length < chars; i++) s += f(i); return s.slice(0, chars); };
const EN = (i) => `Sentence number ${i} explains that enzyme ${i} speeds up the reaction inside the cell. `;
const HI = (i) => `यह अध्याय ${i} का उदाहरण है और हम इसे पढ़ेंगे। `;
const BODY = `## 🚀 Overview\n• enzymes\n\n---\n\n## Section\n${'• a point about enzymes\n'.repeat(120)}• last`;
const ok = async () => ({ content: [{ type: 'text', text: BODY }], stop_reason: 'end_turn' });

test('a long note says at its top and end, in its own language, how much is formatted', async () => {
  const en = await loadService(ok).formatNoteContent(many(EN, 160000), 'video', 'Enzymes', 'en');
  const note = '> ⚠️ This text is very long, so only the first part (about 62%) is formatted here. The complete original text is still in this note: choose “Raw” to read it.';
  assert.equal(en, `${note}\n\n${BODY}\n\n---\n\n${note}`);
  const hi = await loadService(ok).formatNoteContent(many(HI, 400000), 'video', '', 'hi');
  const hindi = `> ⚠️ ${NOTICES.hindi.capped.replace('{p}', '25')}`;
  assert.ok(hi.startsWith(`${hindi}\n\n## `) && hi.endsWith(`\n\n---\n\n${hindi}`));
  // one character over the limit never reads "100%"
  assert.match(await loadService(ok).formatNoteContent(many(EN, 100001), 'video', '', 'en'), /about 99%/);
});

test('a language without its own wording gets the English notice', async () => {
  const pl = await loadService(ok).formatNoteContent(many((i) => `Zdanie numer ${i} wyjaśnia, że enzym przyspiesza reakcję w komórce, ponieważ obniża energię. `, 120000), 'video', '', 'pl');
  assert.match(pl, /^> ⚠️ This text is very long/);
});

test('notes up to 100,000 characters are stored as the model wrote them', async () => {
  for (const chars of [5000, 100000]) assert.equal(await loadService(ok).formatNoteContent(many(EN, chars), 'video', '', 'en'), BODY);
});

test('the basic format (the model failed or its reply is broken) is the whole source, so it has no notice', async () => {
  const text = many(EN, 160000);
  for (const create of [async () => { throw new TypeError('down'); }, async () => ({ content: [{ type: 'text', text: 'I’m sorry, I can’t help with that.' }], stop_reason: 'end_turn' })]) {
    const svc = loadService(create);
    assert.equal(await svc.formatNoteContent(text, 'video', '', 'en'), svc.basicFormat(text));
  }
});

// Hash of the requests that main (17a8089), without the notice, sends for these two sources.
test('the model request is the one sent before the notice existed', async () => {
  const calls = [];
  const svc = loadService(async (p) => { calls.push(p); return ok(); });
  await svc.formatNoteContent(many(EN, 160000), 'video', 'Enzymes', 'en');
  await svc.formatNoteContent(many(HI, 60000), 'pdf', '', 'hi');
  assert.equal(createHash('sha256').update(JSON.stringify(calls)).digest('hex'), 'f3af536f719551aa10b0aee352bbe4b0ee779c1ab657d48c7f4a5cbe4b2a039b');
});

test('withoutNotice gives back the note in every language, and leaves other notes and quotes alone', () => {
  for (const language of Object.keys(NOTICES)) assert.equal(withoutNotice(addCappedNotice(BODY, 42, language)), BODY, language);
  for (const text of [BODY, `> ⚠️ Danger: acid\n\n${BODY}\n\n---\n\n> ⚠️ Wear gloves`, '']) assert.equal(withoutNotice(text), text);
});

test('the notice is one quote line without a table character, and an open code block does not swallow it', () => {
  for (const { capped } of Object.values(NOTICES)) {
    assert.ok(capped.includes('{p}') && capped.includes('Raw'));
    assert.equal(/[|\n]/.test(capped), false);
  }
  assert.match(addCappedNotice('## A\n```\ncode', 50, 'english'), /code\n```\n\n---\n\n> ⚠️ /);
});
