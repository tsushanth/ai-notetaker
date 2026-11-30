// The gaps found in the 2026-11-28 study, each as a test of the behaviour that should hold. They are written against public entry
// points that exist on main too, so they FAIL on main (the gap is real) and pass with the cost guard (flags set as noted).
const h = require('./helpers/routeHarness');
h.install();
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

let cg = null;
try { cg = require('../src/services/costGuard'); cg.setStore(new cg.MemoryStore()); } catch { /* main: no guard */ }

const swap = (rel, exports) => { const full = require.resolve(path.join(__dirname, '..', 'src', rel)); require.cache[full] = { id: full, filename: full, loaded: true, exports }; };
const { featureDailyCap, evaluateLlmBudget, SlidingWindow } = require('../src/middleware/freeTierLimits');

const mkRes = () => { const r = { code: null, body: null, set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } }; return r; };
const run = async (mw, req) => { const res = mkRes(); let nexted = false; await mw(req, res, () => { nexted = true; }); return { res, nexted }; };
const deps = (o = {}) => ({ now: () => Date.UTC(2026, 10, 30, 12), isPaid: async () => true, countUsage: async () => 0, recordUsage: async () => {}, llmSpendUsd: async () => 0, ...o });

test('GAP paid-feature caps live in each machine\'s memory: two machines (or a restart) each admit the full limit', async () => {
  // Inside one process the window is exact. The app runs on two machines that stop when idle, so a second window (another machine,
  // or the same one after a restart) starts empty while the usage rows have not landed yet.
  const env = { COST_GUARD_MODE: 'enforce', PRO_PODCASTS_PER_DAY: '3' };
  const machines = [featureDailyCap('podcast', { deps: deps(), window: new SlidingWindow(), env }), featureDailyCap('podcast', { deps: deps(), window: new SlidingWindow(), env })];
  const out = await Promise.all(Array.from({ length: 10 }, (_, i) => run(machines[i % 2], { userId: 'pro1', ip: '1.1.1.1', headers: {} })));
  assert.equal(out.filter((o) => o.nexted).length, 3, 'one shared, durable count');
});

test('GAP the breaker goes blind (fails open) when a day has more calls than it can page through', async () => {
  // Today: more than 20,000 calls in 24 h makes the total "unknown" and everything is let through. The ledger does not page.
  if (cg) await cg.getStore().spendAdd(cg.utcDay(Date.UTC(2026, 10, 30, 12)), { product: 'scribeai', kind: 'x', micro: 80_000_000, calls: 30000, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 });
  const cache = { at: 0, usd: 0, has: false, inflight: null };
  const block = await evaluateLlmBudget('u1', { deps: deps({ llmSpendUsd: async () => Number.POSITIVE_INFINITY }), env: { LLM_LEDGER_MODE: 'enforce' }, cache });
  assert.ok(block, 'the ledger knows the day is over budget whatever the number of calls');
});

test('GAP the breaker cannot see an account-wide ceiling', async () => {
  const cache = { at: 0, usd: 0, has: false, inflight: null };
  const block = await evaluateLlmBudget('u1', { deps: deps({ llmSpendUsd: async () => 21 }), env: { ACCOUNT_DAILY_BUDGET_USD: '30', ACCOUNT_OTHER_PRODUCTS_USD: '10' }, cache });
  assert.ok(block);
});

test('GAP the chat sends whatever history the client supplies (up to the 10 MB body limit)', async () => {
  const calls = [];
  swap('config/openai.js', { anthropic: { messages: { create: async (r) => { calls.push(r); return { content: [{ text: 'a' }], usage: { input_tokens: 1, output_tokens: 1 } }; } } }, llmUsage: { withFeature: (_f, fn) => fn() }, MODELS: { GPT4_MINI: 'm' }, PRICING: { m: { input: 0, output: 0 } } });
  swap('config/supabase.js', { supabaseAdmin: { from: () => ({ insert: async () => ({ error: null }) }) } });
  swap('services/noteService.js', { getNoteById: async () => ({ id: 'n1', content: 'note' }) });
  delete require.cache[require.resolve('../src/services/aiService.js')];
  const svc = require('../src/services/aiService');
  await svc.chatWithNote('u1', 'n1', 'q', Array.from({ length: 500 }, () => ({ isUser: true, text: 'x'.repeat(20000) })), 'english');
  const sent = calls[0].messages.reduce((n, m) => n + m.content.length, 0);
  assert.ok(sent < 400_000, `sent ${sent} characters`);
});

test('GAP llm_calls rows lose cached-token counts, so the breaker would price cached calls wrong', () => {
  process.env.LLM_CALLS_CACHE_COLUMNS = '1';
  const { okRow } = require('../src/services/llmMonitor');
  const row = okRow({ params: {}, res: { model: 'm', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 900 } }, started: 0, now: () => 1, source: 'live' });
  delete process.env.LLM_CALLS_CACHE_COLUMNS;
  assert.equal(row.cache_read_tokens, 900);
});

test('GAP enforcing Pro verification before the Play key exists would hold every real Android purchase', async () => {
  process.env.SUBSCRIPTION_VERIFY_MODE = 'auto';
  delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  const server = await h.listen(h.makeApp({ '/api/subscriptions': require('../src/routes/subscriptions') }));
  try {
    const r = await h.call(server, 'POST', '/api/subscriptions/sync', { user: '33333333-3333-3333-3333-333333333333', body: { productId: 'scribe_ai_yearly', platform: 'android', status: 'active', purchaseToken: 'real' } });
    assert.equal(r.status, 200, 'a real buyer must not be held while the server cannot ask Google');
  } finally { server.close(); delete process.env.SUBSCRIPTION_VERIFY_MODE; }
});
