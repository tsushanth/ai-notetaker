// The shared spend limit follows usage: each level is max(configured value, multiple x trailing 7-day average), up to a ceiling.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://dummy.supabase.co';
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || 'dummy';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'dummy';
process.env.FAILURE_REPORTER_DISABLED = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const cg = require('../src/services/costGuard');
const { evaluateLlmBudget, featureDailyCap, aiDailyLimit, SlidingWindow } = require('../src/middleware/freeTierLimits');

const NOW = Date.UTC(2026, 11, 14, 12);
const DAY = 24 * 60 * 60 * 1000;
const FLOORS = { alert: 10, soft: 25, hard: 75 };
const fresh = () => ({ at: 0, usd: 0, has: false, inflight: null });
const deps = (o = {}) => ({ now: () => NOW, isPaid: async () => false, llmSpendUsd: async () => 0, ...o });
const verdict = async (spend, average, { paid = false, env = {}, extra = {} } = {}) => {
  const d = deps({ isPaid: async () => paid, llmSpendUsd: async () => spend, ledgerAverageUsd: typeof average === 'function' ? average : async () => ({ usd: average }), ...extra });
  const block = await evaluateLlmBudget('u1', { deps: d, env, cache: fresh() });
  return block ? block.code : 'ok';
};
let store;
test.beforeEach(() => { store = new cg.MemoryStore(); cg.setStore(store); cg.resetStats(); });
const addSpend = (ms, usd, kind = 'summary') => store.spendAdd(cg.utcDay(ms), { product: 'scribeai', kind, micro: Math.round(usd * 1e6), calls: 1 });

// ---- the pure rule -------------------------------------------------------------------------------------------------------

test('levels never go below the configured values, whatever the average, multiples or ceiling are', () => {
  const envs = [{}, { LLM_BUDGET_SOFT_MULTIPLE: '0', LLM_BUDGET_HARD_MULTIPLE: '0', LLM_BUDGET_ALERT_MULTIPLE: '0' }, { LLM_DAILY_BUDGET_CEILING_USD: '1' }, { LLM_DAILY_BUDGET_CEILING_USD: '0' },
    { LLM_BUDGET_HARD_MULTIPLE: '0.01' }, { LLM_BUDGET_SOFT_MULTIPLE: 'abc', LLM_DAILY_BUDGET_CEILING_USD: '-5' }];
  for (const env of envs) {
    for (const avg of [0, 0.0001, 0.5, 2.64, 4.61, 12, 13, 40, 1000, 1e9, -3, NaN, Infinity, null, undefined, 'x']) {
      const l = cg.followingLimits(FLOORS, avg, env);
      assert.ok(l.alert >= FLOORS.alert && l.soft >= FLOORS.soft && l.hard >= FLOORS.hard, `${JSON.stringify(env)} avg=${avg} -> ${JSON.stringify(l)}`);
      assert.ok(l.soft <= l.hard, 'soft never above hard');
    }
  }
});

test('at today\'s spend the levels are exactly the configured ones (average $2.64, busiest day $4.61)', () => {
  for (const avg of [2.64, 4.61]) {
    const l = cg.followingLimits(FLOORS, avg, {});
    assert.deepEqual([l.alert, l.soft, l.hard, l.followed], [10, 25, 75, false]);
  }
});

test('as usage grows the levels rise: 2x, 3x and 6x the average by default', () => {
  const l = cg.followingLimits(FLOORS, 15, {});
  assert.deepEqual([l.alert, l.soft, l.hard, l.followed], [20, 45, 90, true]);
  const m = cg.followingLimits(FLOORS, 15, { LLM_BUDGET_ALERT_MULTIPLE: '1', LLM_BUDGET_SOFT_MULTIPLE: '2', LLM_BUDGET_HARD_MULTIPLE: '8' });
  assert.deepEqual([m.alert, m.soft, m.hard], [15, 30, 120]);
});

test('the ceiling holds: hard stops at $150, soft and alert at the same proportion ($50, $20)', () => {
  for (const avg of [30, 100, 1e6]) {
    const l = cg.followingLimits(FLOORS, avg, {});
    assert.deepEqual([l.alert, l.soft, l.hard], [20, 50, 150], `avg ${avg}`);
  }
  const c = cg.followingLimits(FLOORS, 1e6, { LLM_DAILY_BUDGET_CEILING_USD: '90' });
  assert.deepEqual([c.alert, c.soft, c.hard], [12, 30, 90]);
  const below = cg.followingLimits(FLOORS, 1e6, { LLM_DAILY_BUDGET_CEILING_USD: '40' });
  assert.deepEqual([below.alert, below.soft, below.hard], [10, 25, 75], 'a ceiling under the configured values does not lower them');
});

test('an unknown average returns the configured values', () => {
  for (const avg of [null, undefined, NaN, 0, -1]) assert.deepEqual(cg.followingLimits(FLOORS, avg, {}), { ...FLOORS, averageUsd: null, followed: false });
});

// ---- the trailing average from the ledger ------------------------------------------------------------------------------------

test('the trailing average covers the 7 full days before today and leaves today out', async () => {
  for (let i = 1; i <= 7; i++) await addSpend(NOW - i * DAY, 7);
  await addSpend(NOW, 5000);            // today: a runaway
  await addSpend(NOW - 8 * DAY, 9000);  // older than the window
  const a = await cg.ledgerTrailingAverage({ now: NOW });
  assert.equal(a.usd, 7);
  assert.deepEqual([a.from, a.to, a.days, a.daysWithSpend], ['2026-12-07', '2026-12-13', 7, 7]);
});

test('the trailing average adds every feature of a day, and a day with no rows counts as zero', async () => {
  await addSpend(NOW - DAY, 10, 'summary'); await addSpend(NOW - DAY, 4, 'formatting');
  const a = await cg.ledgerTrailingAverage({ now: NOW });
  assert.equal(a.totalUsd, 14); assert.equal(a.usd, 2); assert.equal(a.daysWithSpend, 1);
});

test('the trailing average of an empty ledger is zero; an unusable store throws', async () => {
  assert.equal((await cg.ledgerTrailingAverage({ now: NOW })).usd, 0);
  store.down = true;
  await assert.rejects(cg.ledgerTrailingAverage({ now: NOW }));
});

// ---- the breaker ---------------------------------------------------------------------------------------------------------------

test('breaker at today\'s usage: nothing changes ($25 stops new non-paying users, $75 stops everyone)', async () => {
  assert.equal(await verdict(24, 2.64), 'ok');
  assert.equal(await verdict(26, 2.64), 'GLOBAL_DAILY_BUDGET_REACHED');
  assert.equal(await verdict(26, 2.64, { paid: true }), 'ok');
  assert.equal(await verdict(76, 2.64, { paid: true }), 'GLOBAL_DAILY_BUDGET_REACHED');
});

test('breaker after growth: a day that is normal for the new usage is no longer refused', async () => {
  // average $15 a day -> soft 45, hard 90
  assert.equal(await verdict(30, 15), 'ok', 'a non-paying user at $30 was refused by the fixed $25');
  assert.equal(await verdict(46, 15), 'GLOBAL_DAILY_BUDGET_REACHED');
  assert.equal(await verdict(80, 15, { paid: true }), 'ok', 'a paying user at $80 was refused by the fixed $75');
  assert.equal(await verdict(91, 15, { paid: true }), 'GLOBAL_DAILY_BUDGET_REACHED');
});

test('nobody who is allowed under the fixed levels is refused under the following ones', async () => {
  for (const avg of [0, 1, 2.64, 9, 20, 200, null]) {
    for (const spend of [0, 9.99, 10, 24.99]) assert.equal(await verdict(spend, avg), 'ok', `non-paying, spend ${spend}, avg ${avg}`);
    for (const spend of [25, 50, 74.99]) assert.equal(await verdict(spend, avg, { paid: true }), 'ok', `paying, spend ${spend}, avg ${avg}`);
  }
});

test('a spike day is still stopped, for everyone, however high the average was', async () => {
  assert.equal(await verdict(80, 2.64, { paid: true }), 'GLOBAL_DAILY_BUDGET_REACHED', 'quiet week, runaway day: stopped at the configured $75');
  assert.equal(await verdict(151, 20, { paid: true }), 'GLOBAL_DAILY_BUDGET_REACHED');
  assert.equal(await verdict(151, 5000, { paid: true }), 'GLOBAL_DAILY_BUDGET_REACHED', 'the ceiling is the most a busy week can allow');
  assert.equal(await verdict(51, 5000), 'GLOBAL_DAILY_BUDGET_REACHED', 'soft ceiling for non-paying users');
});

test('a runaway day cannot raise its own limit: today\'s spend is not in the average (real ledger path)', async () => {
  await addSpend(NOW, 500);
  for (let i = 1; i <= 7; i++) await addSpend(NOW - i * DAY, 2);
  const block = await evaluateLlmBudget('u1', { deps: deps({ isPaid: async () => true }), env: { LLM_LEDGER_MODE: 'enforce' }, cache: fresh() });
  assert.equal(block.code, 'GLOBAL_DAILY_BUDGET_REACHED');
});

test('the real ledger path raises the level after a busy week', async () => {
  for (let i = 1; i <= 7; i++) await addSpend(NOW - i * DAY, 15); // hard 90
  await addSpend(NOW, 80);
  const env = { LLM_LEDGER_MODE: 'enforce' };
  assert.equal(await evaluateLlmBudget('u1', { deps: deps({ isPaid: async () => true }), env, cache: fresh() }), null);
  assert.equal((await evaluateLlmBudget('u2', { deps: deps({ isPaid: async () => false }), env, cache: fresh() })).code, 'GLOBAL_DAILY_BUDGET_REACHED', 'soft is 45');
});

test('missing ledger data falls back to the configured values (read fails, empty ledger, nonsense answer)', async () => {
  const failing = async () => { throw new Error('ledger down'); };
  assert.equal(await verdict(26, failing), 'GLOBAL_DAILY_BUDGET_REACHED');
  assert.equal(await verdict(24, failing), 'ok');
  assert.equal(await verdict(76, failing, { paid: true }), 'GLOBAL_DAILY_BUDGET_REACHED');
  assert.equal(await verdict(74, failing, { paid: true }), 'ok');
  assert.equal(await verdict(26, async () => ({ usd: NaN })), 'GLOBAL_DAILY_BUDGET_REACHED');
  assert.equal(await verdict(26, async () => ({})), 'GLOBAL_DAILY_BUDGET_REACHED');
  // no injected average: the guard's own store, empty
  assert.equal((await evaluateLlmBudget('u1', { deps: deps({ llmSpendUsd: async () => 26 }), env: {}, cache: fresh() })).code, 'GLOBAL_DAILY_BUDGET_REACHED');
  store.down = true;
  assert.equal((await evaluateLlmBudget('u1', { deps: deps({ llmSpendUsd: async () => 26 }), env: {}, cache: fresh() })).code, 'GLOBAL_DAILY_BUDGET_REACHED');
});

test('the account-wide cap still wins over a raised level', async () => {
  const env = { ACCOUNT_DAILY_BUDGET_USD: '30', ACCOUNT_OTHER_PRODUCTS_USD: '10' }; // room 20
  assert.equal(await verdict(21, 100, { paid: true, env }), 'GLOBAL_DAILY_BUDGET_REACHED');
});

test('multiples of 0 switch the rise off', async () => {
  const env = { LLM_BUDGET_SOFT_MULTIPLE: '0', LLM_BUDGET_HARD_MULTIPLE: '0' };
  assert.equal(await verdict(30, 15, { env }), 'GLOBAL_DAILY_BUDGET_REACHED');
  assert.equal(await verdict(80, 15, { paid: true, env }), 'GLOBAL_DAILY_BUDGET_REACHED');
});

test('the average is not read below the configured alert level, and is read once and kept above it', async () => {
  let reads = 0; let t = NOW;
  const d = deps({ now: () => t, llmSpendUsd: async () => (t === NOW ? 5 : 30), ledgerAverageUsd: async () => { reads++; return { usd: 15 }; } });
  const cache = fresh();
  assert.equal(await evaluateLlmBudget('u1', { deps: d, env: {}, cache }), null);
  assert.equal(reads, 0);
  for (let i = 1; i <= 5; i++) { t = NOW + i * 61_000; assert.equal(await evaluateLlmBudget('u1', { deps: d, env: {}, cache }), null); }
  assert.equal(reads, 1, 'five spend refreshes, one read of the average');
  t = NOW + 13 * 60 * 60 * 1000; // the next UTC day
  await evaluateLlmBudget('u1', { deps: d, env: {}, cache });
  assert.equal(reads, 2, 'a new day reads it again');
});

test('a failed read of the average is retried after a minute, not on every request', async () => {
  let reads = 0; let t = NOW;
  const d = deps({ now: () => t, llmSpendUsd: async () => 30, ledgerAverageUsd: async () => { reads++; if (reads === 1) throw new Error('down'); return { usd: 15 }; } });
  const cache = fresh();
  assert.equal((await evaluateLlmBudget('u1', { deps: d, env: {}, cache })).code, 'GLOBAL_DAILY_BUDGET_REACHED', 'unknown average: configured $25 applies');
  assert.equal((await evaluateLlmBudget('u1', { deps: d, env: {}, cache })).code, 'GLOBAL_DAILY_BUDGET_REACHED');
  assert.equal(reads, 1);
  t = NOW + 61_000;
  assert.equal(await evaluateLlmBudget('u1', { deps: d, env: {}, cache }), null, 'average known again: soft is 45');
  assert.equal(reads, 2);
});

// ---- bookings handed back on the day they were taken ----------------------------------------------------------------------------

const mkRes = () => ({ code: null, body: null, set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
const rq = (userId) => ({ userId, user: { id: userId }, ip: '1.1.1.1', headers: {} });

test('a refused feature hands its booking back on the day it was taken, whatever the wall clock says', async () => {
  const env = { COST_GUARD_MODE: 'enforce' };
  const past = Date.UTC(2026, 0, 5, 12);
  const d = { now: () => past, isPaid: async () => true, countUsage: async () => 9999, countAiUsage: async () => 9999, recordUsage: async () => {}, llmSpendUsd: async () => 0 };
  const res = mkRes();
  await featureDailyCap('formatting', { deps: d, window: new SlidingWindow(), env, cache: fresh() })(rq('u1'), res, () => {});
  assert.equal(res.code, 429);
  const res2 = mkRes();
  await aiDailyLimit({ deps: d, window: new SlidingWindow(), env })(rq('u1'), res2, () => {});
  assert.equal(res2.code, 429);
  assert.ok(store.rows.size > 0, 'something was booked');
  for (const [k, n] of store.rows) { assert.ok(k.startsWith('2026-01-05|'), k); assert.equal(n, 0, k); }
});
