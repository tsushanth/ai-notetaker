'use strict';
/**
 * Retention numbers for the admin page: cohort return table and per-feature panels for the `rt_` events.
 * Pure functions over plain rows (so they are tested without a database); loadRetention() is the only part that does I/O.
 *
 * WHO IS A USER: the install id, `event_data.user_id` (a random id the Android app makes at first launch and keeps until
 * uninstall; it survives sign-in and sign-up, so an anonymous person who later creates an account is still one person).
 * A row without it falls back to the account id (`analytics_events.user_id`). One reinstall = one new user.
 *
 * COHORT = installs, anchored on each install id's earliest `app_install` event. An id with no `app_install` in the window is not
 * counted (we do not know when it started). Installs are grouped by UTC install week (Monday) and by the app version of the
 * install event, and by "era" (see ERAS) so the redesign effect is visible.
 *
 * RETURN: day N = the id was active on exactly the Nth UTC calendar day after its install day. Active = any `session_start`,
 * `app_open` or `app_launch` event. Day N is counted only for installs whose day N has fully passed (UTC), so a young cohort
 * shows "not yet" (null) and never a misleading 0%.
 */
const DAY = 86_400_000;
const ACTIVITY_EVENTS = ['session_start', 'app_open', 'app_launch'];
const INSTALL_EVENT = 'app_install';
const RETURN_DAYS = [1, 2, 7];

/** Install-date eras. `from` is inclusive, UTC midnight. Order matters: first match from the end wins. */
const ERAS = [
  { id: 'before_nov24', label: 'Before Nov 24 (old home)', from: '1970-01-01' },
  { id: 'nov24_dec1', label: 'Nov 24 to Dec 1 (YouTube front door)', from: '2026-11-24' },
  { id: 'dec2_on', label: 'Dec 2 on (new YouTube home)', from: '2026-12-02' },
];

const dayIndex = (ms) => Math.floor(ms / DAY);
const isoDay = (idx) => new Date(idx * DAY).toISOString().slice(0, 10);
const eraOf = (ms) => { let e = ERAS[0]; for (const x of ERAS) if (ms >= Date.parse(`${x.from}T00:00:00Z`)) e = x; return e; };
/** Monday of the UTC week containing ms, as an ISO date. */
const weekStart = (ms) => { const d = dayIndex(ms); const dow = (d + 3) % 7; /* 1970-01-01 was a Thursday; 0 = Monday */ return isoDay(d - dow); };

const props = (r) => (r.event_data && typeof r.event_data === 'object' && r.event_data.properties) || {};
/** Rows may be the full event_data or the narrow columns (iid, ver) selected by loadRetention. */
const identity = (r) => r.iid || r.event_data?.user_id || r.user_id || null;
const version = (r) => r.ver || r.event_data?.app_version || 'unknown';
const tsOf = (r, now) => {
  const t = Date.parse(r.created_at);
  // a phone with a wrong clock must not create installs in the future or before the app existed
  if (!Number.isFinite(t) || t > now + DAY || t < Date.parse('2020-01-01T00:00:00Z')) return null;
  return t;
};

function emptyRow(key, label, era) {
  return { key, label, era, installs: 0, ...Object.fromEntries(RETURN_DAYS.map((n) => [`d${n}`, { returned: 0, eligible: 0, rate: null }])) };
}

/**
 * rows: installs and activity events ({event_name, created_at, user_id, event_data | iid, ver}).
 * Returns { byEra, byWeek, byVersion, installs, eras, identity, definition }.
 */
function buildCohorts(rows, { now = Date.now() } = {}) {
  const installs = new Map(); // id -> { ms, ver }
  const active = new Map();   // id -> Set(dayIndex)
  for (const r of rows || []) {
    const id = identity(r);
    const t = tsOf(r, now);
    if (!id || t == null) continue;
    if (r.event_name === INSTALL_EVENT) {
      const cur = installs.get(id);
      if (!cur || t < cur.ms) installs.set(id, { ms: t, ver: version(r) });
    } else if (ACTIVITY_EVENTS.includes(r.event_name)) {
      let s = active.get(id); if (!s) active.set(id, (s = new Set()));
      s.add(dayIndex(t));
    }
  }

  const today = dayIndex(now);
  const groups = { byEra: new Map(), byWeek: new Map(), byVersion: new Map() };
  const add = (map, key, label, era, id, inst) => {
    let row = map.get(key); if (!row) map.set(key, (row = emptyRow(key, label, era)));
    row.installs += 1;
    const base = dayIndex(inst.ms);
    const days = active.get(id);
    for (const n of RETURN_DAYS) {
      if (base + n >= today) continue; // day N is not over yet
      const d = row[`d${n}`];
      d.eligible += 1;
      if (days && days.has(base + n)) d.returned += 1;
    }
  };
  for (const [id, inst] of installs) {
    const era = eraOf(inst.ms);
    add(groups.byEra, era.id, era.label, era.id, id, inst);
    // a week that straddles an era boundary is split into one row per era, so a row never mixes old and new home
    const wk = weekStart(inst.ms);
    add(groups.byWeek, `${wk}|${era.id}`, wk, era.id, id, inst);
    add(groups.byVersion, `${inst.ver}|${era.id}`, inst.ver, era.id, id, inst);
  }
  const finish = (map, order) => [...map.values()].map((row) => {
    for (const n of RETURN_DAYS) { const d = row[`d${n}`]; d.rate = d.eligible ? d.returned / d.eligible : null; }
    return row;
  }).sort(order);
  const eraOrder = (a, b) => ERAS.findIndex((e) => e.id === a.era) - ERAS.findIndex((e) => e.id === b.era);
  return {
    byEra: finish(groups.byEra, eraOrder),
    byWeek: finish(groups.byWeek, (a, b) => (a.label < b.label ? 1 : a.label > b.label ? -1 : eraOrder(b, a))), // newest week first
    byVersion: finish(groups.byVersion, (a, b) => b.installs - a.installs),
    installs: installs.size,
    eras: ERAS.map(({ id, label, from }) => ({ id, label, from })),
    identity: 'install id (event_data.user_id), falling back to account id',
    definition: 'Day N = active on exactly the Nth UTC calendar day after the install day. Active = session_start, app_open or app_launch. Day N is counted only once that day has ended.',
  };
}

// ---------------------------------------------------------------------------------------------- rt_ feature panels

/** Features the four retention builds will report. Always listed (zeros while their flag is off). */
const KNOWN_FEATURES = ['follow', 'library', 'queue', 'share', 'digest', 'notification'];

/** { feature, step } for an rt_ row: from the properties the app sends, else from the event name rt_<feature>_<step>. */
function featureStep(r) {
  const p = props(r);
  // Names come from the phone, so only plain codes are accepted (they end up in the page and in alert mail).
  if (typeof p.feature === 'string' && typeof p.step === 'string' && IDENT.test(p.feature) && IDENT.test(p.step)) return { feature: p.feature, step: p.step };
  const m = /^rt_([a-z0-9]+)_([a-z0-9_]+)$/.exec(r.event_name || '');
  return m ? { feature: m[1], step: m[2] } : null;
}
const IDENT = /^[a-z0-9_]{1,64}$/;
const CODE = /^[a-z0-9_.:-]{1,64}$/;
const safeCode = (s) => (typeof s === 'string' && CODE.test(s) ? s : s == null || s === '' ? 'unknown' : 'other');

const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const topN = (o, n = 8) => Object.entries(o).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, n);

/**
 * Per feature: events per step, outcomes (events that carry a boolean `ok`: ok / failed / success rate), failures by reason, and
 * the same outcome counts for the last hour (what the alert looks at). Events without `ok` are never counted as failures.
 */
function buildFeaturePanels(rows, { now = Date.now() } = {}) {
  const feats = new Map(KNOWN_FEATURES.map((f) => [f, { feature: f, events: 0, steps: {}, ok: 0, failed: 0, reasons: {}, lastHour: { ok: 0, failed: 0 }, lastEventAt: null, denies: {} }]));
  for (const r of rows || []) {
    const fs = featureStep(r);
    if (!fs) continue;
    const t = Date.parse(r.created_at);
    let f = feats.get(fs.feature); if (!f) feats.set(fs.feature, (f = { feature: fs.feature, events: 0, steps: {}, ok: 0, failed: 0, reasons: {}, lastHour: { ok: 0, failed: 0 }, lastEventAt: null, denies: {} }));
    f.events += 1;
    bump(f.steps, fs.step);
    if (Number.isFinite(t) && (!f.lastEventAt || t > Date.parse(f.lastEventAt))) f.lastEventAt = new Date(t).toISOString();
    const p = props(r);
    if (typeof p.ok === 'boolean') {
      const recent = Number.isFinite(t) && t >= now - 3_600_000;
      if (p.ok) { f.ok += 1; if (recent) f.lastHour.ok += 1; }
      else { f.failed += 1; bump(f.reasons, safeCode(p.error)); if (recent) f.lastHour.failed += 1; }
    }
    if (fs.feature === 'notification' && fs.step === 'denied') bump(f.denies, safeCode(p.reason));
  }
  return [...feats.values()].map((f) => {
    const outcomes = f.ok + f.failed;
    return {
      feature: f.feature, events: f.events, steps: topN(f.steps, 20), outcomes, ok: f.ok, failed: f.failed,
      successRate: outcomes ? f.ok / outcomes : null,
      failuresByReason: topN(f.reasons), lastHour: f.lastHour, lastEventAt: f.lastEventAt,
      ...(f.feature === 'notification' ? { deniedByReason: topN(f.denies) } : {}),
    };
  }).sort((a, b) => KNOWN_FEATURES.indexOf(a.feature) - KNOWN_FEATURES.indexOf(b.feature) || a.feature.localeCompare(b.feature));
}

// ---------------------------------------------------------------------------------------------- loading

const COHORT_COLS = 'event_name,created_at,user_id,iid:event_data->>user_id,ver:event_data->>app_version';

async function loadRetention({ db, days = 42, now = Date.now(), fetchAll }) {
  const since = new Date(now - days * DAY).toISOString();
  const cohortRows = async () => {
    const q = (cols) => fetchAll(db, 'analytics_events', cols, (x) => x.in('event_name', [INSTALL_EVENT, ...ACTIVITY_EVENTS]).gte('created_at', since).order('created_at', { ascending: true }), { pageSize: 1000, maxRows: 150000 });
    try { return await q(COHORT_COLS); } catch (e) { return q('event_name,created_at,user_id,event_data'); } // older PostgREST: no JSON-path columns
  };
  const [cohorts, rt] = await Promise.allSettled([
    cohortRows(),
    fetchAll(db, 'analytics_events', 'event_name,created_at,event_data', (x) => x.like('event_name', 'rt\\_%').gte('created_at', since).order('created_at', { ascending: true }), { pageSize: 1000, maxRows: 100000 }),
  ]);
  const errors = [];
  if (cohorts.status !== 'fulfilled') errors.push('Cohort data could not be loaded');
  if (rt.status !== 'fulfilled') errors.push('rt_ events could not be loaded');
  return {
    generatedAt: new Date(now).toISOString(), days, errors,
    cohorts: cohorts.status === 'fulfilled' ? { ...buildCohorts(cohorts.value, { now }), truncated: cohorts.value.length >= 150000 } : null,
    features: rt.status === 'fulfilled' ? buildFeaturePanels(rt.value, { now }) : [],
  };
}

module.exports = { buildCohorts, buildFeaturePanels, loadRetention, featureStep, eraOf, weekStart, ERAS, KNOWN_FEATURES, ACTIVITY_EVENTS, RETURN_DAYS };
