// Which model formats a note of up to 100,000 characters (services/formattingService.js): clear English stays on Haiku 5.5 with the
// request it always had, everything else goes to Sonnet 5.5; and a reply cut off at its limit is done again in parts.
// Every string here is made up for the test.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { sonnetForNonEnglish } = require('../src/utils/cheapModel');
const { isClearlyEnglish } = require('../src/utils/languageDetect');
const { estimateTokens, MAX_PART_TOKENS } = require('../src/utils/longNote');

const SRC = process.env.FORMATTER_SRC || path.join(__dirname, '../src'); // FORMATTER_SRC: another checkout's src, to take the hash below
const signalCalls = [];
function loadService(create) {
  const fake = (rel, exports) => { const p = require.resolve(path.join(SRC, rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
  signalCalls.length = 0;
  fake('config/openai.js', { anthropic: { messages: { create } }, MODELS: { GPT4_MINI: 'default-model' }, llmUsage: { withFeature: (f, fn) => fn() } });
  fake('config/supabase.js', { supabaseAdmin: {} });
  fake('services/signals.js', { haikuFallback: (i) => signalCalls.push(['fallback', i.model || 'haiku', i.reason]), outputSanity: (f, code) => signalCalls.push(['sanity', code]), formattingFailed: (i) => signalCalls.push(['failed', i.cause]) });
  const service = path.join(SRC, 'services/formattingService.js');
  delete require.cache[require.resolve(service)];
  return require(service);
}

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';
const fill = (s, chars) => { let out = ''; while (out.length < chars) out += s; return out; };
const EN = 'The mitochondria is the organelle where the cell makes most of its energy, and in this lecture we look at how the inner membrane works. ';
const FR = 'Je pense, donc je suis, disait le philosophe, et cette phrase est restée célèbre dans toute la tradition européenne. ';
const HI = 'यह अध्याय प्रकाश संश्लेषण के बारे में है और हम इसे विस्तार से पढ़ेंगे। ';
const reply = (text, stop_reason = 'end_turn') => ({ content: [{ type: 'text', text }], stop_reason });
const body = (n = 120) => `## Notes\n${'• a point about the cell\n'.repeat(n)}`;
const isPart = (p) => /PART OF A LONGER SOURCE/.test(p.system);

async function modelsFor(text, { hint, title = '' } = {}) {
  const calls = [];
  await loadService(async (p) => { calls.push(p); return reply(body(400)); }).formatNoteContent(text, 'video', title, hint);
  return calls.map((c) => c.model);
}

const ENGLISH = {
  'a lecture': [fill(EN, 8000), 'en'],
  'a short text': [fill(EN, 210)],
  'a text labelled as Hindi': [fill(EN, 8000), 'hi'],
  'a lecture with one foreign quote': [fill(EN, 4000) + FR + fill(EN, 4000), 'en'],
  'a lecture with foreign terms': [fill(`${fill(EN, 900)}प्रकाश संश्लेषण (photosynthesis). `, 6000), 'en'],
  'a lecture quoting one line of Hindi in Latin letters': [`${fill(EN, 5000)}"Yeh dosti hum nahi todenge, kya baat hai" is the line from the film. ${fill(EN, 5000)}`, 'en'],
  'the limit': [fill(EN, 100000).slice(0, 100000), 'en'],
};
for (const [name, [text, hint]] of Object.entries(ENGLISH)) {
  test(`Haiku 5.5: English, ${name}`, async () => assert.deepEqual(await modelsFor(text, { hint }), [HAIKU]));
}

const NOT_ENGLISH = {
  French: [fill(FR, 5000), 'fr'],
  'French, 210 characters': [fill(FR, 210)],
  Hindi: [fill(HI, 5000), 'hi'],
  Chinese: [fill('酶是加速细胞内化学反应的蛋白质，它们降低反应所需的能量。', 3000)],
  'French labelled as English': [fill(FR, 5000), 'en'],
  'English with a quarter in French': [fill(EN, 6000) + fill(FR, 2000), 'en'],
  'English with a fifth in Hindi': [fill(EN, 6400) + fill(HI, 1600), 'en'],
  'Hindi in Latin letters': [fill('Toh doston aaj ke video mein hum baat karenge photosynthesis ke baare mein, yeh ek bahut important topic hai aur exam mein har saal isse question aata hai. ', 3000), 'en'],
  'half Hindi, half English in Latin letters': [fill('So basically the second law of motion bolta hai ki force is equal to mass times acceleration, right, and the important thing is ki acceleration direction same hoti hai as the net force. ', 3000), 'en'],
  'no language to detect, labelled as English': [fill('ATP NADH FADH2 pyruvate acetyl CoA citrate isocitrate succinate fumarate malate oxaloacetate ', 500), 'en'],
};
for (const [name, [text, hint]] of Object.entries(NOT_ENGLISH)) {
  test(`Sonnet 5.5: ${name}`, async () => assert.deepEqual(await modelsFor(text, { hint }), [SONNET]));
}

test('the half-and-half Hindi is caught by its words, not by the statistics', () => {
  const { detectLanguage } = require('../src/utils/languageDetect');
  const [text] = NOT_ENGLISH['half Hindi, half English in Latin letters'];
  assert.equal(detectLanguage(text).code, 'en');
  assert.equal(isClearlyEnglish(text), false);
});

test('under 200 characters no model is asked, in any language', async () => {
  assert.deepEqual(await modelsFor(HI), []);
  assert.deepEqual(await modelsFor(EN), []);
});

// Taken from main at da2ad4b: FORMATTER_SRC=<main>/ai-notetaker-backend/src node --test test/formattingLanguageModel.test.js
test('the requests for English notes are byte for byte what they were', async () => {
  const calls = [];
  const svc = loadService(async (p) => { calls.push(p); return reply(body(400)); });
  for (const [text, hint] of Object.values(ENGLISH)) for (const type of ['video', 'pdf', 'manual']) await svc.formatNoteContent(text, type, 'Cells', hint);
  assert.equal(calls.length, 21);
  assert.equal(createHash('sha256').update(JSON.stringify(calls)).digest('hex'), '41f8577c55ba4e1c104c2f0474fc956ab7ff997923072c074bb04b951b1871f1');
});

test('the Sonnet request: same prompt as before, and the settings the parts of long notes use', async () => {
  const calls = [];
  const text = fill(HI, 5000);
  const svc = loadService(async (p) => { calls.push(p); return reply(body()); });
  await svc.formatNoteContent(text, 'pdf', 'Plants', 'hi');
  assert.deepEqual(calls, [{
    model: SONNET,
    system: svc.buildSystemPrompt(text, 'hi'),
    messages: [{ role: 'user', content: svc.buildFormattingPrompt(text, 'pdf', 'Plants') }],
    thinking: { type: 'adaptive' }, output_config: { effort: 'high' }, max_tokens: 21333,
  }]);
  assert.equal(isPart(calls[0]), false);
});

test('SONNET_FORMAT_LANGUAGES: on by default, "none" and the other off words restore one model for every language', async (t) => {
  for (const v of [undefined, '', 'non-english', ' Non-English ']) assert.equal(sonnetForNonEnglish({ SONNET_FORMAT_LANGUAGES: v }), true, String(v));
  for (const v of ['none', 'NONE ', 'off', 'false', '0', 'no']) assert.equal(sonnetForNonEnglish({ SONNET_FORMAT_LANGUAGES: v }), false, v);
  t.after(() => { delete process.env.SONNET_FORMAT_LANGUAGES; });
  process.env.SONNET_FORMAT_LANGUAGES = 'none'; // read on every call
  assert.deepEqual(await modelsFor(fill(HI, 5000)), [HAIKU]);
  assert.deepEqual(await modelsFor(fill(HI, 90000)), [HAIKU], 'one request, however many tokens');
  delete process.env.SONNET_FORMAT_LANGUAGES;
  assert.deepEqual(await modelsFor(fill(HI, 5000)), [SONNET]);
});

test('a failed Sonnet request goes to the default model as it was, and the signal names Sonnet; both failing gives the basic format', async () => {
  const calls = [];
  const text = fill(FR, 5000);
  let svc = loadService(async (p) => { calls.push(p); if (p.model === SONNET) throw Object.assign(new Error('x'), { status: 529 }); return reply(body()); });
  assert.equal(await svc.formatNoteContent(text, 'video', '', 'fr'), body());
  assert.deepEqual(calls.map((c) => [c.model, c.max_tokens, 'output_config' in c]), [[SONNET, 21333, true], ['default-model', 16000, false]]);
  assert.deepEqual(signalCalls, [['fallback', SONNET, 'http-529']]);
  svc = loadService(async () => { throw Object.assign(new Error('x'), { status: 529 }); });
  assert.equal(await svc.formatNoteContent(text, 'video', '', 'fr'), svc.basicFormat(text));
  assert.deepEqual(signalCalls, [['fallback', SONNET, 'http-529'], ['failed', 'http-529']]);
});

test('a note under 100,000 characters with more tokens than one reply can cover is split at once', async () => {
  const calls = [];
  const svc = loadService(async (p) => { calls.push(p); return reply(body(400)); });
  const near = fill(HI, 99000).slice(0, 99000);
  assert.ok(estimateTokens(near) > MAX_PART_TOKENS);
  await svc.formatNoteContent(near, 'video', '', 'hi');
  assert.ok(calls.length >= 2);
  assert.ok(calls.every((c) => isPart(c) && c.model === SONNET));
  const sent = calls.map((c) => c.messages[0].content.split('\n---\n').slice(1).join('\n---\n').replace(/\n---$/, '')).join('');
  assert.equal(sent.length, near.length, 'the whole source is sent');
  calls.length = 0;
  const under = fill(HI, 45000); // about 33,000 tokens
  assert.ok(estimateTokens(under) < MAX_PART_TOKENS);
  await svc.formatNoteContent(under, 'video', '', 'hi');
  assert.equal(calls.length, 1);
});

for (const [name, text, hint, first] of [['Haiku (English)', fill(EN, 90000), 'en', HAIKU], ['Sonnet (Hindi)', fill(HI, 40000), 'hi', SONNET]]) {
  test(`a reply cut off at its limit is done again in two parts: ${name}`, async () => {
    const calls = [];
    const svc = loadService(async (p) => { calls.push(p); return isPart(p) ? reply(/part 2 of 2/.test(p.system) ? `## Second half\n${body(400)}` : `## First half\n${body(400)}`) : reply(body(400), 'max_tokens'); });
    const out = await svc.formatNoteContent(text, 'video', '', hint);
    assert.deepEqual(calls.map((c) => c.model), [first, SONNET, SONNET]);
    assert.match(out, /^## First half[\s\S]*## Second half/);
    assert.deepEqual(signalCalls, []);
  });
}
