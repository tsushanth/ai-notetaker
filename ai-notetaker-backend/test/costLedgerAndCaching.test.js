// The spend ledger and the breaker that reads it, the account ceiling, prompt caching, the result cache and input bounds.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://dummy.supabase.co';
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || 'dummy';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'dummy';
process.env.FAILURE_REPORTER_DISABLED = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const cg = require('../src/services/costGuard');
const { evaluateLlmBudget, _resetBudgetCacheForTests } = require('../src/middleware/freeTierLimits');
const { createLlmUsage, costOf } = require('../src/utils/llmUsage');
const { okRow } = require('../src/services/llmMonitor');
const pc = require('../src/utils/promptCache');
const rc = require('../src/services/resultCache');

const NOW = Date.UTC(2026, 10, 30, 12);
const deps = (o = {}) => ({ now: () => NOW, isPaid: async () => false, llmSpendUsd: async () => 0, ...o });
let store;
test.beforeEach(() => { store = new cg.MemoryStore(); cg.setStore(store); _resetBudgetCacheForTests(); cg.ledgerState.pending = new Map(); });
const fresh = () => ({ at: 0, usd: 0, has: false, inflight: null });

// ---- the breaker -------------------------------------------------------------------------------------------------------------

test('old path: when there are too many calls to total up, spend is unknown and the breaker lets everything through', async () => {
  const d = deps({ llmSpendUsd: async () => Number.POSITIVE_INFINITY });
  assert.equal(await evaluateLlmBudget('u1', { deps: d, env: {}, cache: fresh() }), null);
});

test('ledger mode: the breaker reads the ledger (one read, no paging) and trips at the hard level', async () => {
  await store.spendAdd(cg.utcDay(NOW), { product: 'scribeai', kind: 'podcast', micro: 80_000_000, calls: 900, input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0 });
  const d = deps({ llmSpendUsd: async () => { throw new Error('must not page llm_calls'); } });
  const block = await evaluateLlmBudget('u1', { deps: d, env: { LLM_LEDGER_MODE: 'enforce' }, cache: fresh() });
  assert.equal(block.code, 'GLOBAL_DAILY_BUDGET_REACHED');
});

test('ledger enforce: unknown spend (store down) refuses the paid LLM call with 503; report mode keeps failing open', async () => {
  store.down = true;
  const block = await evaluateLlmBudget('u1', { deps: deps(), env: { LLM_LEDGER_MODE: 'enforce' }, cache: fresh() });
  assert.equal(block.status, 503); assert.equal(block.code, 'BUDGET_UNAVAILABLE');
  assert.equal(await evaluateLlmBudget('u1', { deps: deps({ llmSpendUsd: async () => { throw new Error('down'); } }), env: {}, cache: fresh() }), null);
});

test('account ceiling: the owner-stated account cap minus the other products shrinks this product\'s hard level', async () => {
  const d = deps({ llmSpendUsd: async () => 21 });
  assert.equal(await evaluateLlmBudget('u1', { deps: d, env: {}, cache: fresh() }), null, 'without the ceiling 21 is far below the 75 hard level');
  const block = await evaluateLlmBudget('u1', { deps: d, env: { ACCOUNT_DAILY_BUDGET_USD: '30', ACCOUNT_OTHER_PRODUCTS_USD: '10' }, cache: fresh() });
  assert.equal(block.code, 'GLOBAL_DAILY_BUDGET_REACHED');
});

test('the kill switch stops paid LLM features through the breaker too', async () => {
  const block = await evaluateLlmBudget('u1', { deps: deps(), env: { COST_KILL_SWITCH: '1' }, cache: fresh() });
  assert.equal(block.code, 'TEMPORARILY_PAUSED');
});

// ---- the ledger --------------------------------------------------------------------------------------------------------------

test('every finished call is booked with its tokens, cache tokens and price (SDK path and direct HTTP path alike)', async () => {
  const llm = createLlmUsage({ app: 'scribeai', key: '', onRecord: (r) => cg.recordSpend(r, { env: {}, now: NOW }) });
  llm.record({ model: 'claude-sonnet-4-6', feature: 'chat', usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 8000, cache_creation_input_tokens: 2000 } });
  llm.record({ model: 'claude-sonnet-4-6', feature: 'infographic', usage: { input_tokens: 500, output_tokens: 50 } });
  llm.record({ model: 'claude-sonnet-4-6', feature: 'chat', ok: false });
  await cg.flushSpend();
  const rows = await store.spendGet(cg.utcDay(NOW));
  const chat = rows.find((r) => r.kind === 'chat');
  assert.deepEqual([chat.calls, chat.input_tokens, chat.output_tokens, chat.cache_read_tokens, chat.cache_write_tokens], [1, 1000, 100, 8000, 2000]);
  const expect = costOf('claude-sonnet-4-6', { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 8000, cache_creation_input_tokens: 2000 }).usd;
  assert.ok(Math.abs(chat.micro / 1e6 - expect) < 1e-5);
  assert.ok(rows.find((r) => r.kind === 'infographic'));
});

test('a ledger write that fails keeps the rows for the next flush; LLM_LEDGER_MODE=off books nothing', async () => {
  cg.recordSpend({ model: 'claude-sonnet-4-6', feature: 'quiz', usage: { input_tokens: 10, output_tokens: 1 }, usd: 0.01 }, { env: {}, now: NOW });
  store.down = true; await cg.flushSpend();
  assert.equal(cg.ledgerState.pending.size, 1);
  store.down = false; await cg.flushSpend();
  assert.equal((await store.spendGet(cg.utcDay(NOW))).length, 1);
  cg.recordSpend({ model: 'm', feature: 'x', usage: {}, usd: 1 }, { env: { LLM_LEDGER_MODE: 'off' }, now: NOW });
  assert.equal(cg.ledgerState.pending.size, 0);
});

test('llm_calls rows carry cache tokens only after the column flag is set (the old row shape is kept until the migration is applied)', () => {
  const res = { model: 'claude-sonnet-4-6', usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 500, cache_creation_input_tokens: 40 } };
  delete process.env.LLM_CALLS_CACHE_COLUMNS;
  assert.equal('cache_read_tokens' in okRow({ params: {}, res, started: 0, now: () => 5, source: 'live' }), false);
  process.env.LLM_CALLS_CACHE_COLUMNS = '1';
  const row = okRow({ params: {}, res, started: 0, now: () => 5, source: 'live' });
  delete process.env.LLM_CALLS_CACHE_COLUMNS;
  assert.deepEqual([row.cache_read_tokens, row.cache_write_tokens], [500, 40]);
});

// ---- prompt caching and bounds -----------------------------------------------------------------------------------------------

test('prompt caching is off by default; chat marks only a long system prompt; summary reorders only with PROMPT_CACHE=all', () => {
  const long = 'n'.repeat(6000);
  assert.equal(pc.cachedSystem(long, { env: {} }), long);
  const blocks = pc.cachedSystem(long, { env: { PROMPT_CACHE: 'chat' } });
  assert.deepEqual(blocks, [{ type: 'text', text: long, cache_control: { type: 'ephemeral' } }]);
  assert.equal(pc.cachedSystem('short', { env: { PROMPT_CACHE: 'chat' } }), 'short', 'under the minimum cacheable size');
  assert.equal(pc.cachedUser(long, 'do it', { env: { PROMPT_CACHE: 'chat' } }), null);
  assert.equal(pc.cachedUser(long, 'do it', { env: { PROMPT_CACHE: 'all' } })[0].cache_control.type, 'ephemeral');
});

test('unit estimate (no API calls): a 5-turn chat on an 8,100-token note saves about 57% of its total cost (output included); one-shot use costs 25% more input', () => {
  const chat = pc.estimateSavings({ inputTokens: 8100, freshTokens: 150, turns: 5, outputTokens: 300 });
  assert.ok(chat.savedPct > 0.5 && chat.savedPct < 0.6, String(chat.savedPct));
  const once = pc.estimateSavings({ inputTokens: 8100, turns: 1 });
  assert.ok(once.savedPct < 0, 'a write that is never read costs more');
  assert.ok(Math.abs(once.cached / once.uncached - 1.25) < 1e-9);
});

test('chat history sent by the client is bounded (it used to go to the model whole)', () => {
  const big = Array.from({ length: 500 }, (_, i) => ({ isUser: i % 2 === 0, text: 'x'.repeat(50_000) }));
  const out = pc.boundedHistory(big, {});
  assert.equal(out.length, 40);
  assert.ok(out.every((m) => m.text.length <= 8000));
  assert.equal(pc.boundedHistory(big, { CHAT_HISTORY_MAX_MESSAGES: '0', CHAT_HISTORY_MAX_CHARS: '0' }).length, 500, '0 turns the bound off');
  assert.equal(pc.maxContentChars(350000, { AI_MAX_CONTENT_CHARS: '120000' }), 120000);
  assert.equal(pc.maxContentChars(350000, { AI_MAX_CONTENT_CHARS: '5' }), 350000);
});

// ---- the result cache and the summary path ------------------------------------------------------------------------------------

const swap = (rel, exports) => { const full = require.resolve(path.join(__dirname, '..', 'src', rel)); require.cache[full] = { id: full, filename: full, loaded: true, exports }; };
const calls = []; const upserts = []; const cacheRows = new Map();
swap('config/openai.js', { anthropic: { messages: { create: async (req) => { calls.push(req); return { content: [{ type: 'text', text: 'A summary.' }], usage: { input_tokens: 100, output_tokens: 20 } }; } } }, llmUsage: { withFeature: (_f, fn) => fn() }, MODELS: { GPT4_MINI: 'test-model' }, PRICING: { 'test-model': { input: 0, output: 0 } } });
const table = (name) => ({
  upsert: (row) => { upserts.push([name, row]); if (name === 'ai_result_cache') cacheRows.set(row.key, row); return { select: () => ({ single: async () => ({ data: { id: 'ai-1' }, error: null }) }), then: (res) => res({ error: null }) }; },
  insert: async () => ({ error: null }),
  select: () => ({ eq: (_c, key) => ({ maybeSingle: async () => ({ data: cacheRows.get(key) || null, error: null }) }) }),
});
swap('config/supabase.js', { supabaseAdmin: { from: table } });
swap('services/noteService.js', { getNoteById: async () => ({ id: 'n1', content: 'Photosynthesis. '.repeat(500) }) });
const aiService = require('../src/services/aiService');
const reset = () => { calls.length = 0; upserts.length = 0; cacheRows.clear(); delete process.env.RESULT_CACHE; delete process.env.PROMPT_CACHE; rc.setDb({ from: table }); };

test('summary: default (report) still calls the model every time but stores the result; the request is byte-identical to before', async () => {
  reset();
  await aiService.generateSummary('u1', 'n1', { length: 'short' });
  await aiService.generateSummary('u1', 'n1', { length: 'short' });
  assert.equal(calls.length, 2, 'report mode never serves from the cache');
  assert.equal(typeof calls[0].messages[0].content, 'string');
  assert.match(calls[0].messages[0].content, /^Please provide a short summary of the following content in 2-3 sentences:\n\nPhotosynthesis\./);
  assert.equal(rc.stats.hits >= 1, true, 'the second call would have been a hit');
});

test('summary: RESULT_CACHE=on serves the stored result for the same note, length and language, and a different length misses', async () => {
  reset(); process.env.RESULT_CACHE = 'on';
  await aiService.generateSummary('u1', 'n1', { length: 'short' });
  const again = await aiService.generateSummary('u2', 'n1', { length: 'short' });
  assert.equal(calls.length, 1); assert.equal(again.summary, 'A summary.');
  await aiService.generateSummary('u1', 'n1', { length: 'long' });
  assert.equal(calls.length, 2);
  delete process.env.RESULT_CACHE;
});

test('summary: PROMPT_CACHE=all sends the note as a cacheable first block and the instruction second', async () => {
  reset(); process.env.PROMPT_CACHE = 'all'; process.env.RESULT_CACHE = 'off';
  await aiService.generateSummary('u1', 'n1', { length: 'medium' });
  const c = calls[0].messages[0].content;
  assert.equal(c[0].cache_control.type, 'ephemeral'); assert.match(c[0].text, /Photosynthesis/); assert.match(c[1].text, /medium summary/);
  assert.equal(c[1].cache_control, undefined);
  delete process.env.PROMPT_CACHE; delete process.env.RESULT_CACHE;
});

test('chat: PROMPT_CACHE=chat keeps the system text identical and only wraps it; the history is bounded', async () => {
  reset(); process.env.PROMPT_CACHE = 'chat';
  const history = Array.from({ length: 100 }, (_, i) => ({ isUser: i % 2 === 0, text: 'q' }));
  await aiService.chatWithNote('u1', 'n1', 'why?', history, 'english');
  const sys = calls[0].system;
  assert.equal(Array.isArray(sys), true); assert.equal(sys[0].cache_control.type, 'ephemeral');
  assert.match(sys[0].text, /^You are a helpful AI assistant helping a student understand their notes\. Here are the notes:\n\nPhotosynthesis\./);
  assert.equal(calls[0].messages.length, 40 + 1);
  delete process.env.PROMPT_CACHE;
});
