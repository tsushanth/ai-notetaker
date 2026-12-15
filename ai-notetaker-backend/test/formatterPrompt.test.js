// The note formatter's prompt (services/formattingService.js): it must put keeping the content first, keep the markup the apps
// parse, tell long notes how much to write so they are not cut off, and end with the language rule. Blind evaluation behind the
// wording: PR "Formatter keeps the content". Every string here is made up for the test.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// The service loads the Anthropic client and the database at require time; give it stand-ins (no key, no network).
function loadService(create) {
  const fake = (rel, exports) => { const p = require.resolve(path.join(__dirname, '../src', rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
  fake('config/openai.js', { anthropic: { messages: { create } }, MODELS: { GPT4_MINI: 'default-model' }, llmUsage: { withFeature: (f, fn) => fn() } });
  fake('config/supabase.js', { supabaseAdmin: {} });
  delete require.cache[require.resolve('../src/services/formattingService')];
  return require('../src/services/formattingService');
}

const EN = 'Enzymes are proteins that speed up chemical reactions inside the cell. Each enzyme has an active site where the substrate binds. The rate of the reaction depends on the temperature and on the concentration. ';
const HI = 'आज हम इस अध्याय में रासायनिक अभिक्रिया के बारे में पढ़ेंगे और यह समझेंगे कि यह कैसे होती है। सबसे पहले हम इसकी परिभाषा देखते हैं और फिर कुछ उदाहरण करते हैं। ';
const ZH = '酶是加速细胞内化学反应的蛋白质。每种酶都有一个与底物结合的活性位点。反应速率取决于温度和浓度。';

test('the prompt puts keeping the content first and no longer asks for a summary', () => {
  const svc = loadService();
  const p = svc.buildSystemPrompt(EN.repeat(10));
  for (const must of ['Keep every piece of substance', 'Add nothing of your own', 'Never round, convert, recalculate', 'Worked problems and exercises', 'stays a solved problem', 'Your reply is always the notes themselves']) assert.ok(p.includes(must), must);
  for (const gone of ['summarizing the main takeaways', 'Keep bullets concise', 'Overview → Main Content → Details → Summary', 'brief and impactful']) assert.equal(p.includes(gone), false, gone);
  assert.ok(p.indexOf('CONTENT RULES') < p.indexOf('FORMATTING RULES'));
});

test('the markup the apps parse is still asked for', () => {
  const p = loadService().buildSystemPrompt(EN.repeat(10));
  for (const must of ['Use ## for main sections', 'Use ### for subsections', 'bullet points (• )', '"Definition: *Term* – explanation of the term"', 'Use **bold**', '--- horizontal divider', '| Column 1 | Column 2 | Column 3 |', 'Use > for']) assert.ok(p.includes(must), must);
  // Both apps treat any line with a | as a table row.
  assert.ok(p.includes('Do not use the | character anywhere except in tables'));
});

test('a note that fits is told to keep everything; the language rule comes last', () => {
  const svc = loadService();
  const p = svc.buildSystemPrompt(EN.repeat(40));
  assert.match(p, /LENGTH: Do not aim for brevity/);
  assert.equal(/hard size limit/.test(p), false);
  assert.match(p, /OUTPUT: Return ONLY the formatted markdown content, starting directly with the first heading\. No explanations, no notes to the reader and no meta-commentary\.\n\nIMPORTANT: Write all output in English/);
  assert.ok(svc.buildSystemPrompt(HI.repeat(20), 'hi').trimEnd().endsWith('Do not translate it into English or any other language.'));
  // text with no clear language: the service's own "never translate" sentence
  assert.ok(svc.buildSystemPrompt('12345 67890 '.repeat(40)).endsWith('Never translate.'));
});

test('a source too long to keep in full is given a size, so the notes end instead of being cut off', () => {
  const svc = loadService();
  const long = HI.repeat(300); // about 47,000 characters of Devanagari: far more tokens than the reply may hold
  assert.ok(svc.estimateTokens(long) > 20000);
  const rule = svc.lengthRule(long);
  const m = rule.match(/about (\d+) words\) .* Write about (\d+) words, which is about (\d+)% of the source/);
  assert.ok(m, rule);
  const [words, target, percent] = m.slice(1).map(Number);
  assert.ok(percent >= 30 && percent <= 80 && percent % 5 === 0);
  assert.ok(Math.abs(target - words * percent / 100) <= 100);
  // the stated size, in tokens, stays well inside the 20,000-token reply
  assert.ok(svc.estimateTokens(long) * percent / 100 <= 14000);
  assert.match(rule, /from its beginning to its very end/);
  assert.match(rule, /never stop mid-way/);
  // the same amount of English is far fewer tokens and is kept in full
  assert.match(svc.lengthRule(EN.repeat(150)), /Do not aim for brevity/);
  // the longer the source, the smaller the share, never under 30%
  assert.match(svc.lengthRule(HI.repeat(630)), /about 30% of the source/);
});

test('a language written without spaces gets a percentage, not a word count', () => {
  const rule = loadService().lengthRule(ZH.repeat(700));
  assert.match(rule, /Write about \d+% of the source's length/);
  assert.equal(/ words/.test(rule), false);
});

test('estimateTokens: about 3 ASCII characters or 1.33 other characters per token', () => {
  const { estimateTokens } = loadService();
  assert.equal(estimateTokens('a'.repeat(300)), 100);
  assert.equal(estimateTokens('अ'.repeat(400)), 300);
  assert.equal(estimateTokens(''), 0);
});

test('formatNoteContent sends the built prompt, and a reply cut off at the limit is not stored', async () => {
  const calls = [];
  // A reply cut off at the limit is long; one of a few characters for this source would be rejected as broken (utils/outputSanity.js).
  const cutOff = `## Notes\n\n${'• point about enzymes\n'.repeat(30)}`;
  const svc = loadService(async (params) => { calls.push(params); return { content: [{ type: 'text', text: cutOff }], stop_reason: 'max_tokens' }; });
  const out = await svc.formatNoteContent(EN.repeat(10), 'video', 'Enzymes', 'en');
  // Done again in two parts; here every reply is cut off, so the note is the whole original text, not notes without their ending.
  assert.equal(out, svc.basicFormat(EN.repeat(10)));
  assert.equal(calls.filter((c) => !/PART OF A LONGER SOURCE/.test(c.system)).length, 1);
  assert.equal(calls[0].system, svc.buildSystemPrompt(EN.repeat(10), 'en'));
  assert.equal(calls[0].max_tokens >= 16000, true);
  assert.match(calls[0].messages[0].content, /^These are notes from a YouTube video transcript\./);
});
