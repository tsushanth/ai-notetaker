const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildCohorts, buildFeaturePanels, loadRetention, featureStep, eraOf, weekStart, ERAS } = require('../src/services/retentionMetrics');
const { evaluate, checkRetentionHealth, _resetForTests, CFG } = require('../src/services/retentionHealth');
const { fetchAll } = require('../src/services/adminStats');

const DAY = 86_400_000;
const at = (iso) => Date.parse(iso);
const NOW = at('2026-12-20T12:00:00Z'); // a Sunday
const ev = (name, iso, id, extra = {}) => ({ event_name: name, created_at: new Date(at(iso)).toISOString(), user_id: `acct-${id}`, event_data: { user_id: id, app_version: '58.33', ...extra } });
const install = (iso, id, version) => ev('app_install', iso, id, version ? { app_version: version } : {});
const open = (iso, id) => ev('session_start', iso, id);
const rt = (name, iso, props, extra = {}) => ({ event_name: name, created_at: iso, event_data: { properties: props, ...extra } });

// ------------------------------------------------------------------------------------------------ cohorts

test('day 1, 2 and 7 count activity on exactly that UTC day after the install day', () => {
  const rows = [
    install('2026-12-01T10:00:00Z', 'a'), open('2026-12-02T09:00:00Z', 'a'), open('2026-12-03T09:00:00Z', 'a'), open('2026-12-08T09:00:00Z', 'a'), // all three
    install('2026-12-01T11:00:00Z', 'b'), open('2026-12-02T23:59:00Z', 'b'),                                                                   // day 1 only
    install('2026-12-01T12:00:00Z', 'c'), open('2026-12-01T13:00:00Z', 'c'), open('2026-12-05T13:00:00Z', 'c'),                                  // same-day and day 4: no return on 1, 2, 7
    install('2026-12-01T13:00:00Z', 'd'),                                                                                                      // never opened again
  ];
  const era = buildCohorts(rows, { now: NOW }).byEra.find((r) => r.era === 'nov24_dec1');
  assert.equal(era.installs, 4);
  assert.deepEqual([era.d1.returned, era.d1.eligible, era.d1.rate], [2, 4, 0.5]);
  assert.deepEqual([era.d2.returned, era.d2.eligible, era.d2.rate], [1, 4, 0.25]);
  assert.deepEqual([era.d7.returned, era.d7.eligible, era.d7.rate], [1, 4, 0.25]);
});

test('a day that has not finished yet is "not yet" (null), never 0%', () => {
  const now = at('2026-12-09T12:00:00Z');
  const rows = [install('2026-12-08T10:00:00Z', 'a'), install('2026-12-02T10:00:00Z', 'b'), open('2026-12-03T10:00:00Z', 'b')];
  const era = buildCohorts(rows, { now }).byEra.find((r) => r.era === 'dec2_on');
  // a installed yesterday: day 1 is today (not over). b installed a week ago: day 1 and 2 over, day 7 is not (Dec 9 is today).
  assert.equal(era.installs, 2);
  assert.deepEqual([era.d1.eligible, era.d1.returned], [1, 1]);
  assert.deepEqual([era.d2.eligible, era.d2.returned], [1, 0]);
  assert.equal(era.d7.eligible, 0);
  assert.equal(era.d7.rate, null);
  const young = buildCohorts([install('2026-12-09T01:00:00Z', 'z')], { now }).byEra.find((r) => r.era === 'dec2_on');
  assert.deepEqual([young.d1.rate, young.d2.rate, young.d7.rate], [null, null, null]);
});

test('installs are split into the three eras by install date, and the boundaries are inclusive at UTC midnight', () => {
  assert.equal(eraOf(at('2026-11-23T23:59:59Z')).id, 'before_nov24');
  assert.equal(eraOf(at('2026-11-24T00:00:00Z')).id, 'nov24_dec1');
  assert.equal(eraOf(at('2026-12-01T23:59:59Z')).id, 'nov24_dec1');
  assert.equal(eraOf(at('2026-12-02T00:00:00Z')).id, 'dec2_on');
  assert.deepEqual(ERAS.map((e) => e.id), ['before_nov24', 'nov24_dec1', 'dec2_on']);
  const rows = [install('2026-11-10T10:00:00Z', 'a'), install('2026-11-25T10:00:00Z', 'b'), install('2026-12-03T10:00:00Z', 'c'), install('2026-12-04T10:00:00Z', 'd')];
  const c = buildCohorts(rows, { now: NOW });
  assert.deepEqual(c.byEra.map((r) => [r.era, r.installs]), [['before_nov24', 1], ['nov24_dec1', 1], ['dec2_on', 2]]);
  assert.equal(c.installs, 4);
});

test('weeks start on Monday (UTC) and a week that crosses an era boundary becomes two rows', () => {
  assert.equal(weekStart(at('2026-11-23T00:00:00Z')), '2026-11-23'); // Monday
  assert.equal(weekStart(at('2026-11-29T23:00:00Z')), '2026-11-23'); // Sunday
  assert.equal(weekStart(at('2026-11-30T00:00:00Z')), '2026-11-30');
  const rows = [install('2026-11-23T10:00:00Z', 'a'), install('2026-11-24T10:00:00Z', 'b'), install('2026-11-26T10:00:00Z', 'c')];
  const wk = buildCohorts(rows, { now: NOW }).byWeek.filter((r) => r.label === '2026-11-23');
  assert.deepEqual(wk.map((r) => [r.era, r.installs]).sort(), [['before_nov24', 1], ['nov24_dec1', 2]]);
});

test('app version is the version of the install event, one row per version and era', () => {
  const rows = [install('2026-12-03T10:00:00Z', 'a', '58.33'), install('2026-12-03T11:00:00Z', 'b', '58.33'), install('2026-12-03T12:00:00Z', 'c', '58.37'),
    open('2026-12-04T10:00:00Z', 'a'), ev('session_start', '2026-12-04T10:00:00Z', 'c', { app_version: '58.37' })];
  const v = buildCohorts(rows, { now: NOW }).byVersion;
  assert.deepEqual(v.map((r) => [r.label, r.installs, r.d1.returned]), [['58.33', 2, 1], ['58.37', 1, 1]]);
});

test('the install id is the user; the account id is only a fallback; an id with no app_install is not a cohort member', () => {
  const rows = [
    install('2026-12-03T10:00:00Z', 'dev1'),
    // same install id, two different accounts (signed out and in again): still one person, and it returned on day 1
    { ...open('2026-12-04T10:00:00Z', 'dev1'), user_id: 'acct-other' },
    // no install id in event_data: falls back to the account id
    { event_name: 'app_install', created_at: '2026-12-03T10:00:00Z', user_id: 'acct-x', event_data: {} },
    { event_name: 'session_start', created_at: '2026-12-04T10:00:00Z', user_id: 'acct-x', event_data: {} },
    // opens from an id that never installed in the window
    open('2026-12-04T10:00:00Z', 'old-device'),
  ];
  const era = buildCohorts(rows, { now: NOW }).byEra.find((r) => r.era === 'dec2_on');
  assert.deepEqual([era.installs, era.d1.returned, era.d1.eligible], [2, 2, 2]);
});

test('app_open, app_launch and session_start all count as activity; other events do not', () => {
  const rows = [install('2026-12-03T10:00:00Z', 'a'), install('2026-12-03T10:00:00Z', 'b'), install('2026-12-03T10:00:00Z', 'c'), install('2026-12-03T10:00:00Z', 'd'),
    ev('app_open', '2026-12-04T10:00:00Z', 'a'), ev('app_launch', '2026-12-04T10:00:00Z', 'b'), ev('session_start', '2026-12-04T10:00:00Z', 'c'), ev('note_created', '2026-12-04T10:00:00Z', 'd')];
  const era = buildCohorts(rows, { now: NOW }).byEra.find((r) => r.era === 'dec2_on');
  assert.equal(era.d1.returned, 3);
});

test('clock-skewed rows (far future, before 2020, unparseable) are ignored and the first install event wins', () => {
  const rows = [install('2031-01-01T00:00:00Z', 'f'), install('2010-01-01T00:00:00Z', 'g'), { event_name: 'app_install', created_at: 'garbage', user_id: 'h', event_data: {} },
    install('2026-12-05T10:00:00Z', 'a'), install('2026-12-03T10:00:00Z', 'a')];
  const c = buildCohorts(rows, { now: NOW });
  assert.equal(c.installs, 1);
  assert.equal(c.byWeek[0].label, '2026-11-30');
});

test('no rows gives empty tables, not an error', () => {
  const c = buildCohorts([], { now: NOW });
  assert.deepEqual([c.byEra, c.byWeek, c.byVersion, c.installs], [[], [], [], 0]);
  assert.match(c.identity, /install id/);
});

// ------------------------------------------------------------------------------------------------ rt_ panels

test('with no rt_ events every known feature panel is present and empty', () => {
  const panels = buildFeaturePanels([], { now: NOW });
  assert.deepEqual(panels.map((p) => p.feature), ['follow', 'library', 'queue', 'share', 'digest', 'notification']);
  for (const p of panels) assert.deepEqual([p.events, p.outcomes, p.successRate, p.failuresByReason, p.lastEventAt], [0, 0, null, [], null]);
  assert.deepEqual(evaluate(panels), []);
});

test('success rate counts only events that carry ok; clicks and opens are never failures', () => {
  const t = new Date(NOW - 5 * 60_000).toISOString();
  const rows = [
    rt('rt_follow_added', t, { feature: 'follow', step: 'added', ok: true }), rt('rt_follow_added', t, { feature: 'follow', step: 'added', ok: true }), rt('rt_follow_added', t, { feature: 'follow', step: 'added', ok: true }),
    rt('rt_follow_added', t, { feature: 'follow', step: 'added', ok: false, error: 'http_500' }),
    rt('rt_follow_opened', t, { feature: 'follow', step: 'opened' }), rt('rt_follow_opened', t, { feature: 'follow', step: 'opened' }),
  ];
  const f = buildFeaturePanels(rows, { now: NOW }).find((p) => p.feature === 'follow');
  assert.deepEqual([f.events, f.outcomes, f.ok, f.failed, f.successRate], [6, 4, 3, 1, 0.75]);
  assert.deepEqual(f.failuresByReason, [{ name: 'http_500', count: 1 }]);
  assert.deepEqual(f.steps.map((s) => s.name).sort(), ['added', 'opened']);
  assert.equal(f.lastEventAt, t);
});

test('feature and step fall back to the event name, and unsafe names or reasons from a phone are neutralised', () => {
  assert.deepEqual(featureStep({ event_name: 'rt_digest_sent', event_data: {} }), { feature: 'digest', step: 'sent' });
  assert.deepEqual(featureStep({ event_name: 'rt_queue_saved', event_data: { properties: { feature: '<script>', step: 'x' } } }), { feature: 'queue', step: 'saved' });
  assert.equal(featureStep({ event_name: 'something_else', event_data: {} }), null);
  const t = new Date(NOW - 60_000).toISOString();
  const rows = [rt('rt_share_clicked', t, { feature: 'share', step: 'clicked', ok: false, error: 'https://evil.example/?a=b c' }), rt('rt_share_clicked', t, { feature: 'share', step: 'clicked', ok: false })];
  const f = buildFeaturePanels(rows, { now: NOW }).find((p) => p.feature === 'share');
  assert.deepEqual(f.failuresByReason.map((r) => r.name).sort(), ['other', 'unknown']);
});

test('notification denials are broken down by reason', () => {
  const t = new Date(NOW - 60_000).toISOString();
  const rows = ['quiet_hours', 'quiet_hours', 'daily_cap'].map((reason) => rt('rt_notification_denied', t, { feature: 'notification', step: 'denied', source: 'follow', reason }));
  const n = buildFeaturePanels(rows, { now: NOW }).find((p) => p.feature === 'notification');
  assert.deepEqual(n.deniedByReason, [{ name: 'quiet_hours', count: 2 }, { name: 'daily_cap', count: 1 }]);
  assert.equal(n.outcomes, 0); // a denial is not a failure
});

// ------------------------------------------------------------------------------------------------ alert

const outcomeRows = (feature, ok, failed, minutesAgo = 10, error = 'http_500', base = NOW) => [
  ...Array.from({ length: ok }, () => rt(`rt_${feature}_saved`, new Date(base - minutesAgo * 60_000).toISOString(), { feature, step: 'saved', ok: true })),
  ...Array.from({ length: failed }, () => rt(`rt_${feature}_saved`, new Date(base - minutesAgo * 60_000).toISOString(), { feature, step: 'saved', ok: false, error })),
];

test('alert: at least 10 outcomes in the last hour and at least 20 percent failed', () => {
  assert.deepEqual(CFG.minEvents, 10);
  assert.equal(CFG.maxFailRate, 0.2);
  const hit = evaluate(buildFeaturePanels(outcomeRows('queue', 8, 2), { now: NOW })); // 10 events, exactly 20 percent
  assert.deepEqual(hit.map((h) => [h.feature, h.total, h.failed, h.topReason]), [['queue', 10, 2, 'http_500']]);
  assert.deepEqual(evaluate(buildFeaturePanels(outcomeRows('queue', 9, 1), { now: NOW })), []);  // 10 percent
  assert.deepEqual(evaluate(buildFeaturePanels(outcomeRows('queue', 0, 9), { now: NOW })), []);  // only 9 events: too few
  assert.deepEqual(evaluate(buildFeaturePanels(outcomeRows('queue', 7, 5, 90), { now: NOW })), []); // older than an hour
});

test('alert: one report per feature per cooldown, through the existing reporter, with no user content', async () => {
  _resetForTests();
  const calls = [];
  let clock = NOW; // the rows are always "10 minutes ago" as seen from the current time
  const db = { from: () => ({ select: () => ({ like: () => ({ gte: () => ({ limit: async () => ({ data: [...outcomeRows('follow', 5, 10, 10, 'http_500', clock), ...outcomeRows('library', 30, 0, 10, 'x', clock)], error: null }) }) }) }) }) };
  const report = (flow, err, ctx) => { calls.push({ flow, message: err.message, ctx }); };
  const failing = await checkRetentionHealth({ db, now: NOW, report });
  assert.deepEqual(failing.map((f) => f.feature), ['follow']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].flow, 'retention_feature');
  assert.equal(calls[0].message, 'Retention feature failing: follow');
  assert.deepEqual(calls[0].ctx, { feature: 'follow', failed: '10', total: '15', failure_rate: '0.67', top_reason: 'http_500' });
  clock = NOW + 60_000;
  await checkRetentionHealth({ db, now: clock, report });          // within the cooldown: quiet
  assert.equal(calls.length, 1);
  clock = NOW + CFG.cooldownMs + 1;
  await checkRetentionHealth({ db, now: clock, report }); // after it: again
  assert.equal(calls.length, 2);
});

test('alert: a database error is not a report and does not throw', async () => {
  _resetForTests();
  const db = { from: () => ({ select: () => ({ like: () => ({ gte: () => ({ limit: async () => ({ data: null, error: { message: 'down' } }) }) }) }) }) };
  assert.equal(await checkRetentionHealth({ db, now: NOW, report: () => assert.fail('must not report') }), null);
});

// ------------------------------------------------------------------------------------------------ loading and routing

test('loadRetention builds both parts, and one failing query leaves the other intact', async () => {
  const tables = {
    cohort: [install('2026-12-03T10:00:00Z', 'a'), open('2026-12-04T10:00:00Z', 'a')],
    rt: outcomeRows('queue', 3, 0),
  };
  const fakeFetchAll = async (db, table, cols, apply) => {
    const probe = { in: () => probe, like: () => ({ gte: () => ({ order: () => 'rt' }) }), gte: () => probe, order: () => 'cohort' };
    const kind = apply(probe);
    return kind === 'rt' ? tables.rt : tables.cohort;
  };
  const out = await loadRetention({ db: {}, days: 42, now: NOW, fetchAll: fakeFetchAll });
  assert.deepEqual(out.errors, []);
  assert.equal(out.cohorts.installs, 1);
  assert.equal(out.features.find((f) => f.feature === 'queue').ok, 3);

  const broken = await loadRetention({ db: {}, days: 42, now: NOW, fetchAll: async (db, table, cols, apply) => { if (apply({ in: () => ({ gte: () => ({ order: () => 'x' }) }), like: () => ({ gte: () => ({ order: () => 'rt' }) }) }) === 'rt') return tables.rt; throw new Error('boom'); } });
  assert.equal(broken.cohorts, null);
  assert.deepEqual(broken.errors, ['Cohort data could not be loaded']);
  assert.equal(broken.features.find((f) => f.feature === 'queue').ok, 3);
});

test('loadRetention falls back to full rows when the JSON-path columns are not supported', async () => {
  const seen = [];
  const fakeFetchAll = async (db, table, cols, apply) => {
    seen.push(cols);
    if (cols.includes('iid:')) throw new Error('unsupported');
    return [install('2026-12-03T10:00:00Z', 'a')];
  };
  const out = await loadRetention({ db: {}, now: NOW, fetchAll: fakeFetchAll });
  assert.equal(out.cohorts.installs, 1);
  assert.ok(seen.some((c) => c.includes('iid:')) && seen.some((c) => c === 'event_name,created_at,user_id,event_data'));
});

test('fetchAll pages through the admin helper with a deterministic order (page size 1000)', async () => {
  const calls = [];
  const db = { from: () => ({ select: () => { const q = { in: () => q, gte: () => q, order: (c, o) => { calls.push(['order', c, o.ascending]); return q; }, range: async (a, b) => { calls.push(['range', a, b]); return { data: a === 0 ? new Array(1000).fill({}) : [{}], error: null }; } }; return q; } }) };
  const rows = await fetchAll(db, 'analytics_events', 'x', (q) => q.in().gte().order('created_at', { ascending: true }), { pageSize: 1000, maxRows: 5000 });
  assert.equal(rows.length, 1001);
  assert.deepEqual(calls.filter((c) => c[0] === 'range'), [['range', 0, 999], ['range', 1000, 1999]]);
});

test('the retention route sits behind sign-in and the admin allowlist, and the health check is started with the others', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'admin.js'), 'utf8');
  assert.ok(src.indexOf('router.use(authenticate, adminOnly)') > -1);
  assert.ok(src.indexOf("router.get('/retention'") > src.indexOf('router.use(authenticate, adminOnly)'));
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  assert.match(app, /retentionHealth'\)\.startRetentionHealth\(\)/);
});
