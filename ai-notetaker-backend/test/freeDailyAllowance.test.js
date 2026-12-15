// FREE_DAILY_ALLOWANCE: the switch, the two numbers, the upgrade fields in the 429, and who is left alone.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost:54321';
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || 'test-key';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SlidingWindow, aiDailyLimit, featureDailyCap, admitAutoFormatting, transcriptionGuard } = require('../src/middleware/freeTierLimits');
const { DEFAULTS, getFreeTierConfig, freeDailyAllowance, freeLimit, allowanceCovers } = require('../src/utils/freeTierPolicy');

const NOW = 1_000_000_000_000;
const HOUR = 3600_000;
const mkRes = () => ({ code: null, body: null, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
const run = async (mw, req = { userId: 'u1' }) => { const res = mkRes(); let nexted = false; await mw(req, res, () => { nexted = true; }); return { res, nexted }; };
const deps = (o = {}) => ({
  now: () => NOW,
  isPaid: async () => false,
  countAiUsage: async () => 0,
  countUsage: async () => 0,
  recordUsage: async () => {},
  getRecording: async () => ({ id: 'r1', status: 'uploaded', duration: null }),
  recentRecordings: async () => [],
  llmSpendUsd: async () => 0,
  ...o
});
const cache = () => ({ at: 0, usd: 0, has: false });
const ON = { FREE_DAILY_ALLOWANCE: 'on' };
const ai = (env, d) => aiDailyLimit({ deps: deps(d), window: new SlidingWindow(), env });
const cap = (feature, env, d) => featureDailyCap(feature, { deps: deps(d), window: new SlidingWindow(), env, cache: cache() });

// ---- the switch ---------------------------------------------------------------------------------------------------------
test('switch: off by default, and the default numbers are unchanged', () => {
  assert.equal(freeDailyAllowance({}).on, false);
  assert.equal(DEFAULTS.aiGenerationsPerDay, 60);
  assert.equal(DEFAULTS.uploadsPerDay, 10);
  assert.equal(DEFAULTS.formattingPerDay, 20);
  assert.equal(DEFAULTS.paidMultiplier, 5);
  const cfg = getFreeTierConfig({});
  assert.equal(freeLimit('uploadsPerDay', cfg, {}), 10);
  assert.equal(freeLimit('aiGenerationsPerDay', cfg, {}), 60);
});

test('switch: only on/true/1/yes turn it on; a typo, "off" or an empty value keeps it off', () => {
  for (const v of ['on', 'ON', ' true ', '1', 'yes']) assert.equal(freeDailyAllowance({ FREE_DAILY_ALLOWANCE: v }).on, true, v);
  for (const v of ['', 'off', 'false', '0', 'no', 'enabled', 'onn', undefined]) assert.equal(freeDailyAllowance({ FREE_DAILY_ALLOWANCE: v }).on, false, String(v));
});

test('switch on: 3 new sources and 10 AI actions for non-paying users, both overridable; nothing else moves', () => {
  const cfg = getFreeTierConfig(ON);
  assert.equal(freeLimit('uploadsPerDay', cfg, ON), 3);
  assert.equal(freeLimit('aiGenerationsPerDay', cfg, ON), 10);
  for (const key of ['formattingPerDay', 'transcriptionsPerDay', 'ttsPerDay', 'suggestionsPerDay', 'learnPerDay']) {
    assert.equal(freeLimit(key, cfg, ON), DEFAULTS[key], key);
    assert.equal(allowanceCovers(key, ON), false, key);
  }
  const env = { ...ON, FREE_DAILY_ALLOWANCE_SOURCES: '5', FREE_DAILY_ALLOWANCE_AI_ACTIONS: '20' };
  assert.equal(freeLimit('uploadsPerDay', getFreeTierConfig(env), env), 5);
  assert.equal(freeLimit('aiGenerationsPerDay', getFreeTierConfig(env), env), 20);
  // The paid base is not touched by the switch.
  assert.equal(cfg.uploadsPerDay, 10);
  assert.equal(cfg.aiGenerationsPerDay, 60);
});

test('switch on: the allowance can only lower a free limit, and a bad number falls back to the default', () => {
  const high = { ...ON, FREE_DAILY_ALLOWANCE_SOURCES: '500' };
  assert.equal(freeLimit('uploadsPerDay', getFreeTierConfig(high), high), 10);
  const bad = { ...ON, FREE_DAILY_ALLOWANCE_SOURCES: 'abc', FREE_DAILY_ALLOWANCE_AI_ACTIONS: '0' };
  assert.equal(freeLimit('uploadsPerDay', getFreeTierConfig(bad), bad), 3);
  assert.equal(freeLimit('aiGenerationsPerDay', getFreeTierConfig(bad), bad), 10);
});

// ---- new sources --------------------------------------------------------------------------------------------------------
test('sources, switch on: a free user passes at 2 used and is stopped at 3 with the upgrade fields', async () => {
  assert.equal((await run(cap('upload', ON, { countUsage: async () => 2 }))).nexted, true);
  const d = { countUsage: async () => 3, usageAt: async () => new Date(NOW - 19 * HOUR).toISOString() };
  const { res, nexted } = await run(cap('upload', ON, d));
  assert.equal(nexted, false);
  // What released mobile apps already parse stays as it was.
  assert.equal(res.code, 429);
  assert.equal(res.body.success, false);
  assert.equal(res.body.code, 'DAILY_LIMIT_REACHED');
  assert.deepEqual(Object.keys(res.body).sort(), ['code', 'details', 'error', 'success']);
  assert.equal(res.body.details.scope, 'upload');
  assert.equal(res.body.details.limit, 3);
  assert.equal(res.body.details.used, 3);
  assert.equal(res.body.details.retryAfterSeconds, 5 * 3600);
  assert.equal(res.headers['Retry-After'], String(5 * 3600));
  // What the Pro-feature gate returns (details.feature, upgradeRequired, reason), so a client can open the paywall.
  assert.equal(res.body.details.upgradeRequired, true);
  assert.equal(res.body.details.feature, 'upload');
  assert.equal(res.body.details.reason, 'daily_allowance_reached');
  assert.equal(res.body.details.proLimit, 50);
  assert.equal(res.body.error, "You have used today's 3 free new sources. Upgrade to Pro for more, or come back in about 5 hours.");
});

test('sources, switch on: a blocked request is not recorded as a use', async () => {
  const rec = [];
  await run(cap('upload', ON, { countUsage: async () => 3, recordUsage: async (u, t) => { rec.push(t); } }));
  assert.deepEqual(rec, []);
});

test('sources, switch on: a paying user keeps 50 a day and never gets an upgrade prompt', async () => {
  const paid = { isPaid: async () => true };
  assert.equal((await run(cap('upload', ON, { ...paid, countUsage: async () => 3 }))).nexted, true);
  assert.equal((await run(cap('upload', ON, { ...paid, countUsage: async () => 49 }))).nexted, true);
  const { res } = await run(cap('upload', ON, { ...paid, countUsage: async () => 50 }));
  assert.equal(res.code, 429);
  assert.equal(res.body.details.limit, 50);
  assert.equal(res.body.details.upgradeRequired, false);
  assert.equal('feature' in res.body.details, false);
  assert.doesNotMatch(res.body.error, /upgrade|pro\b/i);
  assert.match(res.body.error, /limit of 50 uploads/);
});

test('sources, switch off: the free cap is 10, with the plain message and no upgrade prompt', async () => {
  assert.equal((await run(cap('upload', {}, { countUsage: async () => 9 }))).nexted, true);
  const { res } = await run(cap('upload', {}, { countUsage: async () => 10 }));
  assert.equal(res.code, 429);
  assert.equal(res.body.details.limit, 10);
  assert.equal(res.body.details.upgradeRequired, false);
  assert.doesNotMatch(res.body.error, /upgrade/i);
});

// ---- AI actions ---------------------------------------------------------------------------------------------------------
test('AI, switch on: a free user passes at 9 used and is stopped at 10 with the upgrade fields', async () => {
  assert.equal((await run(ai(ON, { countAiUsage: async () => 9 }))).nexted, true);
  const d = { countAiUsage: async () => 10, usageAt: async () => new Date(NOW - 22 * HOUR).toISOString() };
  const { res, nexted } = await run(ai(ON, d));
  assert.equal(nexted, false);
  assert.equal(res.code, 429);
  assert.equal(res.body.code, 'DAILY_LIMIT_REACHED');
  assert.equal(res.body.details.scope, 'ai_generations');
  assert.equal(res.body.details.limit, 10);
  assert.equal(res.body.details.upgradeRequired, true);
  assert.equal(res.body.details.feature, 'ai_generations');
  assert.equal(res.body.details.reason, 'daily_allowance_reached');
  assert.equal(res.body.details.proLimit, 300);
  assert.equal(res.body.error, "You have used today's 10 free AI actions. Upgrade to Pro for more, or come back in about 2 hours.");
  assert.equal(res.headers['Retry-After'], String(2 * 3600));
});

test('AI, switch on: the in-process window stops a burst at the allowance, and the wait is known without the table', async () => {
  const mw = aiDailyLimit({ deps: deps(), window: new SlidingWindow(), env: { ...ON, FREE_DAILY_ALLOWANCE_AI_ACTIONS: '2' } });
  assert.equal((await run(mw)).nexted, true);
  assert.equal((await run(mw)).nexted, true);
  const { res } = await run(mw);
  assert.equal(res.code, 429);
  assert.equal(res.body.details.upgradeRequired, true);
  assert.match(res.body.error, /2 free AI actions.*come back in about 24 hours/);
});

test('AI, switch on: a paying user keeps 300 a day and never gets an upgrade prompt', async () => {
  const paid = { isPaid: async () => true };
  assert.equal((await run(ai(ON, { ...paid, countAiUsage: async () => 10 }))).nexted, true);
  assert.equal((await run(ai(ON, { ...paid, countAiUsage: async () => 299 }))).nexted, true);
  const { res } = await run(ai(ON, { ...paid, countAiUsage: async () => 300 }));
  assert.equal(res.code, 429);
  assert.equal(res.body.details.limit, 300);
  assert.equal(res.body.details.upgradeRequired, false);
  assert.doesNotMatch(res.body.error, /upgrade/i);
});

test('AI, switch off: the free cap is 60, with the plain message and no upgrade prompt', async () => {
  assert.equal((await run(ai({}, { countAiUsage: async () => 59 }))).nexted, true);
  const { res } = await run(ai({}, { countAiUsage: async () => 60 }));
  assert.equal(res.body.details.limit, 60);
  assert.equal(res.body.details.upgradeRequired, false);
  assert.match(res.body.error, /60 AI generations/);
});

test('a lowered abuse cap alone (FREE_TIER_UPLOADS_PER_DAY=3) is not the allowance: paid users drop to 15 and nobody is offered Pro', async () => {
  const env = { FREE_TIER_UPLOADS_PER_DAY: '3' };
  const free = await run(cap('upload', env, { countUsage: async () => 3 }));
  assert.equal(free.res.body.details.upgradeRequired, false);
  const paid = await run(cap('upload', env, { isPaid: async () => true, countUsage: async () => 15 }));
  assert.equal(paid.res.code, 429);
  assert.equal(paid.res.body.details.limit, 15);
});

// ---- what does not count ------------------------------------------------------------------------------------------------
test('switch on: automatic note formatting is outside the allowance (own cap of 20) and never uses up sources or AI actions', async () => {
  const rec = [];
  const d = deps({ recordUsage: async (u, t) => { rec.push(t); } });
  const window = new SlidingWindow();
  for (let i = 0; i < 12; i++) assert.equal(await admitAutoFormatting('u1', { deps: d, window, env: ON, cache: cache() }), true);
  assert.deepEqual([...new Set(rec)], ['formatting']);
  // The same user still has the whole allowance.
  assert.equal((await run(cap('upload', ON, { countUsage: async (u, types) => rec.filter((t) => types.includes(t)).length }))).nexted, true);
  assert.equal((await run(ai(ON))).nexted, true);
});

test('switch on: manual formatting and voice transcription keep their own limits and plain messages', async () => {
  assert.equal((await run(cap('formatting', ON, { countUsage: async () => 19 }))).nexted, true);
  const f = await run(cap('formatting', ON, { countUsage: async () => 20 }));
  assert.equal(f.res.body.details.limit, 20);
  assert.equal(f.res.body.details.upgradeRequired, false);
  const stt = transcriptionGuard({ deps: deps({ recentRecordings: async () => Array.from({ length: 29 }, () => ({ duration: 60 })) }), window: new SlidingWindow(), env: ON });
  assert.equal((await run(stt, { userId: 'u1', body: { recording_id: 'r1' } })).nexted, true);
});

// ---- released apps ------------------------------------------------------------------------------------------------------
test('the upgrade message has none of the fragments the released iOS YouTube screen turns into a video error', async () => {
  const fragments = ['transcript', 'caption', 'subtitle', 'video id', 'extract', 'private', 'unavailable', 'age', 'restricted', 'live', 'stream'];
  const up = await run(cap('upload', ON, { countUsage: async () => 3, usageAt: async () => new Date(NOW - 19 * HOUR).toISOString() }));
  const noWait = await run(cap('upload', ON, { countUsage: async () => 3 }));
  const a = await run(ai(ON, { countAiUsage: async () => 10 }));
  for (const msg of [up.res.body.error, noWait.res.body.error, a.res.body.error]) {
    for (const f of fragments) assert.equal(msg.toLowerCase().includes(f), false, `${f} in: ${msg}`);
    assert.ok(msg.length <= 300);
  }
});
