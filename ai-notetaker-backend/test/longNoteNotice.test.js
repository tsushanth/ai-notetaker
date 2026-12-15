// A source above the cap of the split (utils/longNote.js) is only formatted up to there. The note must say so, at its top and end;
// notes that are formatted completely and the basic format used when formatting fails have no notice. Every string here is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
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

test('a note above the cap says at its top and end, in its own language, how much is formatted', async () => {
  const en = await loadService(ok).formatNoteContent(many(EN, 1600000), 'video', 'Enzymes', 'en');
  const note = en.split('\n')[0];
  assert.match(note, /^> ⚠️ This text is very long, so only the first part \(about 6\d%\) is formatted here\. The complete original text is still in this note: choose “Raw” to read it\.$/);
  assert.ok(en.endsWith(`\n\n---\n\n${note}`));
  assert.equal(withoutNotice(en).includes('very long'), false);
  const hi = await loadService(ok).formatNoteContent(many(HI, 800000), 'video', '', 'hi');
  const hindi = hi.split('\n')[0];
  assert.equal(hindi.replace(/\d+/, '{p}'), `> ⚠️ ${NOTICES.hindi.capped}`);
  assert.ok(hi.endsWith(`\n\n---\n\n${hindi}`));
});

test('a language without its own wording gets the English notice', async () => {
  const pl = await loadService(ok).formatNoteContent(many((i) => `Zdanie numer ${i} wyjaśnia, że enzym przyspiesza reakcję w komórce, ponieważ obniża energię. `, 1300000), 'video', '', 'pl');
  assert.match(pl, /^> ⚠️ This text is very long/);
});

test('a long note that is formatted completely has no notice', async () => {
  assert.equal(/⚠️/.test(await loadService(ok).formatNoteContent(many(EN, 160000), 'video', '', 'en')), false);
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
