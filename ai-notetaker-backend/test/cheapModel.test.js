// Which features run on Haiku 5.5, what is sent to it, and the fallback to the default model.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { HAIKU_MODEL, THINKING_ROOM, haikuFeatures, modelFor, haikuParams, createFor } = require('../src/utils/cheapModel');

const client = (handler) => { const calls = []; return { calls, messages: { create: async (p) => { calls.push(p); return handler(p, calls.length); } } }; };
const ok = (text = 'answer') => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
const base = { model: 'claude-sonnet-4-6', system: 's', messages: [{ role: 'user', content: 'hi' }], temperature: 0.7, max_tokens: 1000 };

test('default features are formatting, summary, chat, mind map, quiz and flashcards; the rest stay on the default model', () => {
  assert.deepEqual([...haikuFeatures({})].sort(), ['chat', 'flashcards', 'formatting', 'mindmap', 'quiz', 'summary']);
  for (const f of ['summary', 'quiz', 'flashcards']) assert.equal(modelFor(f, 'claude-sonnet-4-6', {}), HAIKU_MODEL);
  for (const f of ['podcast', 'chat_suggestions', 'diagram']) assert.equal(modelFor(f, 'claude-sonnet-4-6', {}), 'claude-sonnet-4-6');
  assert.equal(modelFor('quiz', 'claude-sonnet-4-6', { HAIKU_FEATURES: 'formatting,summary,chat,mindmap' }), 'claude-sonnet-4-6');
});

test('HAIKU_FEATURES overrides the list, and "none" switches it off', () => {
  assert.deepEqual([...haikuFeatures({ HAIKU_FEATURES: 'summary, Chat' })].sort(), ['chat', 'summary']);
  for (const v of ['none', 'off', 'false', '0']) assert.equal(haikuFeatures({ HAIKU_FEATURES: v }).size, 0);
  assert.equal(haikuFeatures({ HAIKU_FEATURES: '  ' }).size, 6);
});

test('a Haiku request has no sampling parameters, thinking off, and more room for the same answer', () => {
  const p = haikuParams({ ...base, top_p: 0.9, top_k: 5 });
  assert.equal(p.model, HAIKU_MODEL);
  for (const k of ['temperature', 'top_p', 'top_k']) assert.equal(k in p, false, k);
  assert.deepEqual(p.thinking, { type: 'disabled' });
  assert.equal(p.max_tokens, 1350);
  assert.equal(haikuParams({ ...base, max_tokens: 16000 }).max_tokens, 20000);
  assert.equal(haikuParams({ ...base, max_tokens: 30000 }).max_tokens, 30000);
  assert.deepEqual(p.messages, base.messages);
  assert.equal(base.temperature, 0.7, 'the caller\'s params are not changed');
});

test('thinking: true leaves thinking on (adaptive) and adds room for it under the same ceiling', () => {
  const p = haikuParams(base, { thinking: true });
  assert.deepEqual(p.thinking, { type: 'adaptive' });
  assert.equal('temperature' in p, false);
  assert.equal(p.max_tokens, 1350 + THINKING_ROOM);
  assert.equal(haikuParams({ ...base, max_tokens: 2000 }, { thinking: true }).max_tokens, 14700); // a 5-question quiz
  assert.equal(haikuParams({ ...base, max_tokens: 8000 }, { thinking: true }).max_tokens, 20000);
  assert.deepEqual(haikuParams(base).thinking, { type: 'disabled' });
});

test('every feature runs with thinking on by default, as it was tested; thinking: false switches it off', async () => {
  for (const f of ['formatting', 'summary', 'chat', 'mindmap', 'quiz', 'flashcards']) {
    const c = client(() => ok());
    await createFor(c, f, base, { env: {} });
    assert.deepEqual(c.calls[0].thinking, { type: 'adaptive' }, f);
    assert.equal(c.calls[0].max_tokens, 13350, f);
  }
  const off = client(() => ok());
  await createFor(off, 'summary', base, { env: {}, thinking: false });
  assert.deepEqual(off.calls[0].thinking, { type: 'disabled' });
  assert.equal(off.calls[0].max_tokens, 1350);
});

test('createFor passes the thinking choice to the Haiku request only; the fallback is the original request', async () => {
  const c = client((p, n) => (n === 1 ? { content: [{ type: 'thinking', thinking: '' }], stop_reason: 'max_tokens' } : ok('from default')));
  const r = await createFor(c, 'quiz', base, { env: {}, thinking: true });
  assert.deepEqual(c.calls[0].thinking, { type: 'adaptive' });
  assert.deepEqual(c.calls[1], base);
  assert.equal(r.content[0].text, 'from default');
  const other = { ...base, messages: [{ role: 'user', content: 'the default model\'s own prompt' }] };
  const d = client((p, n) => (n === 1 ? { content: [], stop_reason: 'refusal' } : ok()));
  await createFor(d, 'quiz', base, { env: {}, fallbackParams: other });
  assert.deepEqual(d.calls[1], other);
});

test('a feature on the list is sent to Haiku once; others go to the default model unchanged', async () => {
  const c = client(() => ok());
  const r = await createFor(c, 'summary', base, { env: {} });
  assert.equal(c.calls.length, 1);
  assert.equal(c.calls[0].model, HAIKU_MODEL);
  assert.equal(r.content[0].text, 'answer');
  const d = client(() => ok());
  await createFor(d, 'podcast', base, { env: {} });
  assert.deepEqual(d.calls, [base]);
});

test('thinking blocks before the text do not break callers that read content[0].text', async () => {
  const c = client(() => ({ content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'the answer' }], stop_reason: 'end_turn' }));
  assert.equal((await createFor(c, 'chat', base, { env: {} })).content[0].text, 'the answer');
});

test('an error, a refusal or an empty reply falls back to the default model with the original request', async () => {
  const cases = [
    [() => { const e = new Error('bad request'); e.status = 400; throw e; }, 'http-400'],
    [() => ({ content: [], stop_reason: 'refusal' }), 'refusal'],
    [() => ({ content: [{ type: 'thinking', thinking: '' }], stop_reason: 'max_tokens' }), 'no-text'],
  ];
  for (const [first, reason] of cases) {
    const seen = [];
    const c = client((p, n) => (n === 1 ? first() : ok('from default')));
    const r = await createFor(c, 'formatting', base, { env: {}, onFallback: (i) => seen.push(i) });
    assert.equal(r.content[0].text, 'from default');
    assert.equal(c.calls.length, 2);
    assert.deepEqual(c.calls[1], base);
    assert.deepEqual(seen, [{ feature: 'formatting', reason }]);
  }
});

test('if the default model fails too, the error reaches the caller; a broken reporter does not', async () => {
  const c = client(() => { throw new Error('down'); });
  await assert.rejects(createFor(c, 'chat', base, { env: {} }), /down/);
  const d = client((p, n) => (n === 1 ? { content: [], stop_reason: 'refusal' } : ok()));
  assert.equal((await createFor(d, 'chat', base, { env: {}, onFallback: () => { throw new Error('reporter broke'); } })).content[0].text, 'answer');
});

test('the six call sites route through createFor with the tested feature names; the podcast does not', () => {
  const ai = fs.readFileSync(path.join(__dirname, '../src/services/aiService.js'), 'utf8');
  const fmt = fs.readFileSync(path.join(__dirname, '../src/services/formattingService.js'), 'utf8');
  for (const f of ['chat', 'summary', 'mindmap', 'quiz', 'flashcards']) assert.equal(ai.split(`createFor(anthropic, '${f}',`).length - 1, 1, f);
  // one request for every note: createFor unless the caller names createOnSonnet
  assert.equal(fmt.split("create(anthropic, 'formatting',").length - 1, 1);
  assert.match(fmt, /requestFormat\(system, prompt, \{ create = createFor,/);
  assert.equal(fmt.split('create: createOnSonnet').length - 1, 2) // parts of a long note, and notes not in English;
  assert.equal(ai.includes("createFor(anthropic, 'podcast'"), false);
  // quiz and flashcards were tested with Haiku's thinking on; the other features were shipped with it off
  assert.equal(ai.split('onFallback: onHaikuFallback, thinking: true').length - 1, 2);
});

// Parts of a long note, and notes that are not clearly English (services/formattingService.js), run on Sonnet 5.5, whatever HAIKU_FEATURES says.
const { SONNET_MODEL, SONNET_MAX_TOKENS, sonnetParams, createOnSonnet } = require('../src/utils/cheapModel');
const { costOf } = require('../src/utils/llmUsage');

test('a Sonnet 5.5 request holds only what Sonnet 5.5 accepts', () => {
  const p = sonnetParams({ ...base, top_p: 0.9, top_k: 5 });
  assert.deepEqual(p, { model: 'claude-sonnet-5-5', system: 's', messages: base.messages, thinking: { type: 'adaptive' }, output_config: { effort: 'high' }, max_tokens: SONNET_MAX_TOKENS });
  assert.equal(base.temperature, 0.7, 'the caller\'s params are not changed');
});

test('the SDK in use sends a Sonnet 5.5 request without a stream, and the answer is its text only', async () => {
  const Anthropic = require('@anthropic-ai/sdk');
  const sent = [];
  // the real SDK with a stand-in for the network: above 21,333 tokens it throws before sending and every part would fall back
  const sdk = new Anthropic({ apiKey: 'not-a-key', maxRetries: 0, fetch: async (url, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: SONNET_MODEL, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'notes' }], stop_reason: 'end_turn' }), { status: 200, headers: { 'content-type': 'application/json' } }); } });
  const told = [];
  const done = await createOnSonnet(sdk, 'formatting', base, { onFallback: (i) => told.push(i) });
  assert.deepEqual(done.content, [{ type: 'text', text: 'notes' }]);
  assert.deepEqual(told, []);
  assert.deepEqual(sent, [sonnetParams(base)]);
});

test('a Sonnet 5.5 request that fails, is declined or has no text goes to the default model as it was, and says which model failed', async () => {
  for (const [first, reason] of [
    [() => { throw Object.assign(new Error('x'), { status: 400 }); }, 'http-400'],
    [() => ({ content: [], stop_reason: 'refusal' }), 'refusal'],
    [() => ({ content: [{ type: 'thinking', thinking: '' }], stop_reason: 'max_tokens' }), 'no-text'],
  ]) {
    const c = client((p, n) => (n === 1 ? first() : ok('default')));
    const told = [];
    assert.equal((await createOnSonnet(c, 'formatting', base, { onFallback: (i) => told.push(i) })).content[0].text, 'default');
    assert.deepEqual(c.calls[1], base);
    assert.deepEqual(told, [{ feature: 'formatting', reason, model: SONNET_MODEL }]);
  }
});

test('the spend ledger and the admin page know the price of Sonnet 5.5', () => {
  const cost = costOf(SONNET_MODEL, { input_tokens: 1e6, output_tokens: 1e6 });
  assert.equal(cost.usd, 12);
  assert.equal(cost.estimated, false);
  assert.match(fs.readFileSync(path.join(__dirname, '../src/config/openai.js'), 'utf8'), /'claude-sonnet-5-5': \{ input: 0\.002, output: 0\.01 \}/);
});
