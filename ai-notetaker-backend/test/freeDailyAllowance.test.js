// FREE_DAILY_ALLOWANCE: the switch, the two numbers, the upgrade fields in the 429, and who is left alone.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost:54321';
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || 'test-key';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SlidingWindow, aiDailyLimit, featureDailyCap, admitFeatureCap, admitAutoFormatting, transcriptionGuard } = require('../src/middleware/freeTierLimits');
const { DEFAULTS, ALLOWANCE_DEFAULTS, getFreeTierConfig, freeDailyAllowance, freeLimit, allowanceCovers } = require('../src/utils/freeTierPolicy');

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

test('switch on: 5 new sources and 10 AI actions for non-paying users, both overridable; nothing else moves', () => {
  const cfg = getFreeTierConfig(ON);
  assert.deepEqual({ ...ALLOWANCE_DEFAULTS }, { uploadsPerDay: 5, aiGenerationsPerDay: 10 });
  assert.equal(freeLimit('uploadsPerDay', cfg, ON), 5);
  assert.equal(freeLimit('aiGenerationsPerDay', cfg, ON), 10);
  for (const key of ['formattingPerDay', 'transcriptionsPerDay', 'ttsPerDay', 'suggestionsPerDay', 'learnPerDay']) {
    assert.equal(freeLimit(key, cfg, ON), DEFAULTS[key], key);
    assert.equal(allowanceCovers(key, ON), false, key);
  }
  const env = { ...ON, FREE_DAILY_ALLOWANCE_SOURCES: '3', FREE_DAILY_ALLOWANCE_AI_ACTIONS: '20' };
  assert.equal(freeLimit('uploadsPerDay', getFreeTierConfig(env), env), 3);
  assert.equal(freeLimit('aiGenerationsPerDay', getFreeTierConfig(env), env), 20);
  // The paid base is not touched by the switch.
  assert.equal(cfg.uploadsPerDay, 10);
  assert.equal(cfg.aiGenerationsPerDay, 60);
});

test('switch on: the allowance can only lower a free limit, and a bad number falls back to the default', () => {
  const high = { ...ON, FREE_DAILY_ALLOWANCE_SOURCES: '500' };
  assert.equal(freeLimit('uploadsPerDay', getFreeTierConfig(high), high), 10);
  const bad = { ...ON, FREE_DAILY_ALLOWANCE_SOURCES: 'abc', FREE_DAILY_ALLOWANCE_AI_ACTIONS: '0' };
  assert.equal(freeLimit('uploadsPerDay', getFreeTierConfig(bad), bad), 5);
  assert.equal(freeLimit('aiGenerationsPerDay', getFreeTierConfig(bad), bad), 10);
});

// ---- new sources --------------------------------------------------------------------------------------------------------
test('sources, switch on: a free user passes at 4 used and is stopped at 5 with the upgrade fields', async () => {
  assert.equal((await run(cap('upload', ON, { countUsage: async () => 4 }))).nexted, true);
  const d = { countUsage: async () => 5, usageAt: async () => new Date(NOW - 19 * HOUR).toISOString() };
  const { res, nexted } = await run(cap('upload', ON, d));
  assert.equal(nexted, false);
  // What released mobile apps already parse stays as it was.
  assert.equal(res.code, 429);
  assert.equal(res.body.success, false);
  assert.equal(res.body.code, 'DAILY_LIMIT_REACHED');
  assert.deepEqual(Object.keys(res.body).sort(), ['code', 'details', 'error', 'success']);
  assert.equal(res.body.details.scope, 'upload');
  assert.equal(res.body.details.limit, 5);
  assert.equal(res.body.details.used, 5);
  assert.equal(res.body.details.retryAfterSeconds, 5 * 3600);
  assert.equal(res.headers['Retry-After'], String(5 * 3600));
  // What the Pro-feature gate returns (details.feature, upgradeRequired, reason), so a client can open the paywall.
  assert.equal(res.body.details.upgradeRequired, true);
  assert.equal(res.body.details.feature, 'upload');
  assert.equal(res.body.details.reason, 'daily_allowance_reached');
  assert.equal(res.body.details.proLimit, 50);
  assert.equal(res.body.error, "You have used today's 5 free new sources. Upgrade to Pro for more, or come back in about 5 hours.");
});

test('sources, switch on: a blocked request is not recorded as a use', async () => {
  const rec = [];
  await run(cap('upload', ON, { countUsage: async () => 5, recordUsage: async (u, t) => { rec.push(t); } }));
  assert.deepEqual(rec, []);
});

test('sources, switch on: a paying user keeps 50 a day and never gets an upgrade prompt', async () => {
  const paid = { isPaid: async () => true };
  assert.equal((await run(cap('upload', ON, { ...paid, countUsage: async () => 5 }))).nexted, true);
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

// ---- new sources are counted by result, attempts still count against the abuse cap ------------------------------------------
// A fake usage_tracking table: what defaultDeps reads and writes in production (usageRows, recordUsage with an id, releaseUsage).
const tableDeps = (rows = [], o = {}) => deps({
  countUsage: async () => rows.length,
  usageRows: async () => rows.map((r) => ({ created_at: r.created_at, metadata: r.metadata })),
  usageAt: async (u, t, since, i) => (rows[i] || {}).created_at || null,
  recordUsage: async (u, type, metadata, opts = {}) => { rows.push({ id: opts.id, type, metadata, created_at: new Date(NOW).toISOString() }); return true; },
  releaseUsage: async (u, id, reason) => { const r = rows.find((x) => x.id === id); r.metadata = { via: 'daily_cap', outcome: 'released', reason }; },
  ...o
});
const row = (hoursAgo, released = false) => ({ id: `old-${hoursAgo}-${released}`, type: 'upload', created_at: new Date(NOW - hoursAgo * HOUR).toISOString(), metadata: released ? { via: 'daily_cap', outcome: 'released', reason: 'http_400' } : { via: 'daily_cap' } });
const attempt = (rows, window, env = ON, o = {}) => admitFeatureCap('upload', 'u1', { deps: tableDeps(rows, o), window, env });

test('by result: an attempt that fails gives its slot back, so five bad links do not use up the allowance', async () => {
  const rows = []; const window = new SlidingWindow();
  for (let i = 0; i < 5; i++) {
    const { block, slot } = await attempt(rows, window);
    assert.equal(block, null);
    await slot.giveBack('http_400'); // the route answered 400: no note
  }
  assert.equal(rows.length, 5, 'every attempt is still written');
  assert.ok(rows.every((r) => r.metadata.outcome === 'released' && r.metadata.reason === 'http_400'));
  // The sixth attempt is admitted: no result has been counted yet. Same after a restart (a new window, only the table).
  assert.equal((await attempt(rows, window)).block, null);
  assert.equal((await attempt(rows, new SlidingWindow())).block, null);
});

test('by result: five notes use up the allowance; failed attempts in between do not', async () => {
  const rows = []; const window = new SlidingWindow();
  for (let i = 0; i < 4; i++) assert.equal((await attempt(rows, window)).block, null); // 4 notes
  await (await attempt(rows, window)).slot.giveBack('http_404');                       // 1 failure
  await (await attempt(rows, window)).slot.giveBack('http_502');                       // 1 failure after paid work
  assert.equal((await attempt(rows, window)).block, null);                             // 5th note
  const { block, slot } = await attempt(rows, window);
  assert.equal(slot, null);
  assert.equal(block.limit, 5);
  assert.equal(block.used, 5, 'the two failed attempts are not in the count the user is shown');
  assert.equal(block.upgrade.proLimit, 50);
  assert.match(block.message, /^You have used today's 5 free new sources\. Upgrade to Pro for more/);
  assert.equal(rows.length, 7, 'a blocked request writes nothing');
});

test('by result: an attempt in flight holds a slot, so a burst cannot get past the allowance', async () => {
  const rows = []; const window = new SlidingWindow();
  const slots = [];
  for (let i = 0; i < 5; i++) slots.push((await attempt(rows, window)).slot);
  assert.equal((await attempt(rows, window)).block.limit, 5); // five still running: stopped
  await slots[0].giveBack('http_400');
  await slots[0].giveBack('http_400'); // twice is once
  assert.equal((await attempt(rows, window)).block, null);
  assert.equal((await attempt(rows, window)).block.limit, 5);
});

test('by result: the wait shown is until the oldest COUNTED source is 24 hours old, not the oldest failed attempt', async () => {
  const rows = [row(23, true), row(22, true), row(20), row(8), row(6), row(4), row(2)];
  const { block } = await attempt(rows, new SlidingWindow());
  assert.equal(block.limit, 5);
  assert.equal(block.retryAfterSec, 4 * 3600);
  assert.match(block.message, /come back in about 4 hours/);
});

test('abuse cap: failed attempts still count there; ten attempts stop a free user with the plain message and no upgrade prompt', async () => {
  const rows = []; const window = new SlidingWindow();
  for (let i = 0; i < 10; i++) await (await attempt(rows, window)).slot.giveBack('http_400');
  for (const win of [window, new SlidingWindow()]) { // in this process, and from the table alone after a restart
    const { block, slot } = await attempt(rows, win);
    assert.equal(slot, null);
    assert.equal(block.limit, 10);
    assert.equal(block.used, 10);
    assert.equal(block.upgrade, undefined);
    assert.match(block.message, /^You have reached today's limit of 10 uploads\./);
  }
  assert.equal(rows.length, 10);
});

test('abuse cap: a paying user is stopped at 50 attempts, failed ones included', async () => {
  const rows = Array.from({ length: 50 }, (_, i) => row(1 + i / 10, i % 2 === 0)); // half of them failed
  const paid = { isPaid: async () => true };
  const { block } = await attempt(rows, new SlidingWindow(), ON, paid);
  assert.equal(block.limit, 50);
  assert.equal(block.upgrade, undefined);
  assert.equal((await attempt(rows.slice(0, 49), new SlidingWindow(), ON, paid)).block, null);
});

test('by result: a row that cannot be marked keeps its slot used in the table (as before), and nothing throws', async () => {
  const rows = []; const window = new SlidingWindow();
  const o = { releaseUsage: async () => { throw new Error('db down'); } };
  for (let i = 0; i < 5; i++) await (await attempt(rows, window, ON, o)).slot.giveBack('http_400');
  assert.equal((await attempt(rows, new SlidingWindow(), ON, o)).block.limit, 5);
});

test('switch off: one count as before; nothing is read or marked by result, and failed attempts use up the cap of 10', async () => {
  const rows = []; const window = new SlidingWindow();
  const o = { usageRows: async () => { throw new Error('must not be read'); }, releaseUsage: async () => { throw new Error('must not be marked'); } };
  for (let i = 0; i < 10; i++) {
    const { block, slot } = await attempt(rows, window, {}, o);
    assert.equal(block, null);
    assert.equal(slot, null, 'no slot to give back');
  }
  assert.ok(rows.every((r) => r.id === undefined && JSON.stringify(r.metadata) === '{"via":"daily_cap"}'), 'the row is written exactly as before');
  const { block } = await attempt(rows, window, {}, o);
  assert.equal(block.limit, 10);
  assert.equal(block.upgrade, undefined);
});

test('by result applies to new sources only: formatting has no slot, and an allowance at or above the abuse cap is the plain cap', async () => {
  const d = tableDeps([]);
  assert.equal((await admitFeatureCap('formatting', 'u1', { deps: d, window: new SlidingWindow(), env: ON })).slot, null);
  const high = { ...ON, FREE_DAILY_ALLOWANCE_SOURCES: '10' };
  assert.equal((await attempt([], new SlidingWindow(), high)).slot, null);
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
  const up = await run(cap('upload', ON, { countUsage: async () => 5, usageAt: async () => new Date(NOW - 19 * HOUR).toISOString() }));
  const noWait = await run(cap('upload', ON, { countUsage: async () => 5 }));
  const a = await run(ai(ON, { countAiUsage: async () => 10 }));
  for (const msg of [up.res.body.error, noWait.res.body.error, a.res.body.error]) {
    for (const f of fragments) assert.equal(msg.toLowerCase().includes(f), false, `${f} in: ${msg}`);
    assert.ok(msg.length <= 300);
  }
});
