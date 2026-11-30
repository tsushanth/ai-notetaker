// Durable cost guard: who is counted, what is atomic, what fails closed, and what report mode leaves alone.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://dummy.supabase.co';
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || 'dummy';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'dummy';
process.env.FAILURE_REPORTER_DISABLED = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const cg = require('../src/services/costGuard');
const { clientIp, normalizeIp, ipLabel } = require('../src/utils/clientIp');
const { featureDailyCap, aiDailyLimit, meetingBotGuard, SlidingWindow } = require('../src/middleware/freeTierLimits');

const mkRes = () => { const r = { code: null, body: null, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } }; return r; };
const run = async (mw, req) => { const res = mkRes(); let nexted = false; await mw(req, res, () => { nexted = true; }); return { res, nexted }; };
const deps = (o = {}) => ({ now: () => Date.UTC(2026, 10, 30, 12), isPaid: async () => true, countAiUsage: async () => 0, countUsage: async () => 0, recordUsage: async () => {}, recentMeetings: async () => [], llmSpendUsd: async () => 0, ...o });
const req = (userId, ip = '1.1.1.1', extra = {}) => ({ userId, user: { id: userId }, ip, headers: {}, ...extra });
let store;
test.beforeEach(() => { store = new cg.MemoryStore(); cg.setStore(store); cg.resetStats(); });

// ---- the address -----------------------------------------------------------------------------------------------------

test('address: on Fly the Fly-Client-IP header is used and X-Forwarded-For (caller controlled) is ignored', () => {
  const r = { ip: '9.9.9.9', headers: { 'fly-client-ip': '203.0.113.5', 'x-forwarded-for': '6.6.6.6, 7.7.7.7' } };
  assert.equal(clientIp(r, { FLY_APP_NAME: 'x' }), '203.0.113.5');
  assert.equal(clientIp({ ip: '9.9.9.9', headers: { 'fly-client-ip': '203.0.113.5' } }, {}), '9.9.9.9', 'off Fly the header is not trusted');
});
test('address: IPv6 counts per /64 and IPv4-mapped is IPv4', () => {
  assert.equal(normalizeIp('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(normalizeIp('2001:db8:1:2:ffff::1'), '2001:db8:1:2::/64');
  assert.equal(normalizeIp('::ffff:10.0.0.1'), '10.0.0.1');
  assert.notEqual(ipLabel('1.1.1.1'), ipLabel('1.1.1.2'));
});

// ---- the guard --------------------------------------------------------------------------------------------------------

test('report mode (the default) never refuses; it counts what enforce would refuse', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await cg.admit(req('u1'), 'podcast', { identityLimit: 2, env: {} })).allowed, true);
  assert.equal(cg.stats.wouldDeny, 3);
  assert.equal(cg.stats.denied, 0);
});

test('enforce: the identity limit is exact under 50 parallel requests', async () => {
  const env = { COST_GUARD_MODE: 'enforce' };
  const out = await Promise.all(Array.from({ length: 50 }, () => cg.admit(req('u1'), 'podcast', { identityLimit: 7, env })));
  assert.equal(out.filter((d) => d.allowed).length, 7);
  assert.equal(out.find((d) => !d.allowed).status, 429);
});

test('enforce: many new accounts from one address cannot each use their own quota (per-address cap)', async () => {
  const env = { COST_GUARD_MODE: 'enforce', COST_ADDRESS_FACTOR: '2' };
  let ok = 0;
  for (let i = 0; i < 20; i++) if ((await cg.admit(req(`minted-${i}`, '5.5.5.5'), 'podcast', { identityLimit: 3, env })).allowed) ok++;
  assert.equal(ok, 6, 'identity limit 3 x factor 2');
  assert.equal((await cg.admit(req('someone-else', '6.6.6.6'), 'podcast', { identityLimit: 3, env })).allowed, true, 'another address is unaffected');
});

test('enforce: a client-sent id, header or body field cannot change who is counted', async () => {
  const env = { COST_GUARD_MODE: 'enforce' };
  const mk = (n) => req('u1', '1.1.1.1', { headers: { 'x-user-id': `fake-${n}`, 'x-forwarded-for': `9.9.9.${n}` }, body: { userId: `fake-${n}` } });
  let ok = 0;
  for (let i = 0; i < 10; i++) if ((await cg.admit(mk(i), 'podcast', { identityLimit: 3, env })).allowed) ok++;
  assert.equal(ok, 3);
});

test('enforce: anonymous sign-ins get the smaller AI quota; signed-in users keep theirs', async () => {
  const env = { COST_GUARD_MODE: 'enforce', COST_ANON_AI_PER_DAY: '4' };
  let anon = 0; let full = 0;
  for (let i = 0; i < 10; i++) if ((await cg.admit(req('anon1', '2.2.2.2', { user: { id: 'anon1', is_anonymous: true } }), 'ai_generation', { identityLimit: 300, env })).allowed) anon++;
  for (let i = 0; i < 10; i++) if ((await cg.admit(req('real1', '3.3.3.3'), 'ai_generation', { identityLimit: 300, env })).allowed) full++;
  assert.deepEqual([anon, full], [4, 10]);
});

test('enforce: a paid action is refused (503) when the store cannot be asked; a free core action is not', async () => {
  const env = { COST_GUARD_MODE: 'enforce' };
  store.down = true;
  const paid = await cg.admit(req('u1'), 'podcast', { identityLimit: 5, failClosed: true, env });
  assert.equal(paid.allowed, false); assert.equal(paid.status, 503); assert.equal(paid.code, 'BUDGET_UNAVAILABLE');
  const free = await cg.admit(req('u1'), 'tts', { identityLimit: 5, failClosed: false, spends: false, env });
  assert.equal(free.allowed, true);
  const rep = await cg.admit(req('u1'), 'podcast', { identityLimit: 5, failClosed: true, env: {} });
  assert.equal(rep.allowed, true, 'report mode never refuses');
});

test('the kill switch refuses spending actions in every mode, and only those', async () => {
  for (const mode of ['off', 'report', 'enforce']) {
    const env = { COST_GUARD_MODE: mode, COST_KILL_SWITCH: '1' };
    const d = await cg.admit(req('u1'), 'podcast', { identityLimit: 5, env });
    assert.equal(d.allowed, false, mode); assert.equal(d.status, 503);
    assert.equal((await cg.admit(req('u1'), 'tts', { identityLimit: 5, spends: false, env })).allowed, true, 'free action unaffected');
  }
  assert.equal(cg.killSwitchOn({ COST_KILL_SWITCH: 'false' }), false);
});

test('the feature and global dollar bookings stop spending before the identity limits do', async () => {
  const env = { COST_GUARD_MODE: 'enforce', COST_PODCAST_USD_CAP: '0.40', COST_PODCAST_BOOK_USD: '0.15' };
  let ok = 0;
  for (let i = 0; i < 6; i++) if ((await cg.admit(req(`u${i}`, `10.0.0.${i}`), 'podcast', { identityLimit: 50, env })).allowed) ok++;
  assert.equal(ok, 2, '2 x 0.15 fits under 0.40, a third does not');
  const g = await cg.admit(req('x', '10.9.9.9'), 'infographic', { identityLimit: 50, env: { COST_GUARD_MODE: 'enforce', COST_GLOBAL_USD_CAP: '0.1' } });
  assert.equal(g.allowed, false); assert.equal(g.code, 'GLOBAL_DAILY_BUDGET_REACHED');
});

test('mode words: unknown reads as enforce, 0/false/no as off, empty as report', () => {
  assert.deepEqual(['', 'report', 'enforce', 'off', 'false', '0', 'enforse'].map((v) => cg.readMode(v)), ['report', 'report', 'enforce', 'off', 'off', 'off', 'enforce']);
});

test('counters survive a new process: a second guard on the same store sees the first one\'s counts', async () => {
  const env = { COST_GUARD_MODE: 'enforce' };
  for (let i = 0; i < 3; i++) await cg.admit(req('u1'), 'podcast', { identityLimit: 3, env });
  cg.setStore(store); // a "restart": same database, nothing in memory of the guard itself
  assert.equal((await cg.admit(req('u1'), 'podcast', { identityLimit: 3, env })).allowed, false);
});

// ---- the middleware in front of the paid features -----------------------------------------------------------------------

test('podcast: 10 parallel requests from a Pro user with a stale table count are exactly limited (enforce)', async () => {
  const env = { COST_GUARD_MODE: 'enforce', PRO_PODCASTS_PER_DAY: '3' };
  const mw = featureDailyCap('podcast', { deps: deps(), window: new SlidingWindow(), env });
  const out = await Promise.all(Array.from({ length: 10 }, () => run(mw, req('pro1'))));
  assert.equal(out.filter((o) => o.nexted).length, 3);
  assert.equal(out.filter((o) => o.res.code === 429).length, 7);
});

test('podcast: store down in enforce mode answers 503 and does not start the feature', async () => {
  store.down = true;
  const { res, nexted } = await run(featureDailyCap('podcast', { deps: deps(), window: new SlidingWindow(), env: { COST_GUARD_MODE: 'enforce' } }), req('pro1'));
  assert.equal(nexted, false); assert.equal(res.code, 503); assert.equal(res.body.code, 'BUDGET_UNAVAILABLE');
});

test('a booking is handed back when the existing per-user cap refuses afterwards', async () => {
  const env = { COST_GUARD_MODE: 'enforce', PRO_PODCASTS_PER_DAY: '3' };
  const mw = featureDailyCap('podcast', { deps: deps({ countUsage: async () => 99 }), window: new SlidingWindow(), env });
  const { res } = await run(mw, req('pro1'));
  assert.equal(res.code, 429);
  assert.equal([...store.rows.entries()].filter(([k]) => k.includes('id:podcast:pro1')).map(([, n]) => n)[0], 0);
});

test('AI generations: the durable layer is report-only by default and does not change today\'s answers', async () => {
  const mw = aiDailyLimit({ deps: deps({ isPaid: async () => false }), window: new SlidingWindow(), env: {} });
  const { nexted } = await run(mw, req('u1', '1.1.1.1', { user: { id: 'u1', is_anonymous: true } }));
  assert.equal(nexted, true);
});

test('meeting bot: a monthly hours cap per person holds across days (enforce)', async () => {
  const env = { COST_GUARD_MODE: 'enforce', PRO_MEETING_HOURS_PER_MONTH: '3', FREE_TIER_MEETING_ASSUMED_HOURS: '1', PRO_MEETING_SESSIONS_PER_DAY: '8' };
  let ok = 0;
  for (let day = 1; day <= 6; day++) {
    const d = deps({ now: () => Date.UTC(2026, 10, day, 12) });
    const { nexted } = await run(meetingBotGuard({ deps: d, window: new SlidingWindow(), env }), req('pro1'));
    if (nexted) ok++;
  }
  assert.equal(ok, 3, '3 hours a month means 3 one-hour sessions, whichever days they fall on');
  // next month starts again
  const may = deps({ now: () => Date.UTC(2026, 11, 2, 12) });
  assert.equal((await run(meetingBotGuard({ deps: may, window: new SlidingWindow(), env }), req('pro1'))).nexted, true);
});

test('register: one address cannot open unlimited accounts (enforce); report mode counts only', async () => {
  const env = { COST_GUARD_MODE: 'enforce' };
  let ok = 0;
  for (let i = 0; i < 8; i++) if ((await cg.admitAddress(req(undefined, '8.8.8.8'), 'register', { limit: 5, env })).allowed) ok++;
  assert.equal(ok, 5);
  for (let i = 0; i < 8; i++) assert.equal((await cg.admitAddress(req(undefined, '8.8.4.4'), 'register', { limit: 2, env: {} })).allowed, true);
  assert.ok(cg.stats.wouldDeny >= 6);
});
