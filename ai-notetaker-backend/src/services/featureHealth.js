/**
 * The one scheduled check over public.feature_health: for every feature, did the people who tried it get what they asked
 * for? Hourly; one report per failing feature per day. Limits, paywalls and sign-in refusals are not counted as attempts.
 * It also judges volume (a feature that lost most of its use, or went silent while the rest of the app is used) and the
 * most recent requests of each feature: see evaluateVolume and evaluateRecent.
 */
const { logger } = require('../utils/logger');
const { reportFailure, heartbeat } = require('../utils/failureReporter');

const HOUR = 3600_000;
const CFG = { intervalMs: HOUR, firstPassMs: 5 * 60_000, cooldownMs: 24 * HOUR, minWeek: 3, minDay: 5, minDayOkRate: 0.5,
  dropMinDailyUsers: 5, dropRatio: 0.25,
  failingRun: 3, failingFreshMs: 6 * HOUR,
  quietMinWeek: 20, quietWindowsH: [6, 24], quietMinExpected: 20, quietMinUsers: 3,
  recordingMinWeek: 200, recordingQuietMs: 6 * HOUR };

/** rows: the feature_health view. Returns [{feature, code, attempts, ok}]. */
function evaluate(rows) {
  const out = [];
  for (const r of rows || []) {
    const week = { attempts: Number(r.attempts_7d) || 0, ok: Number(r.ok_7d) || 0 };
    const day = { attempts: Number(r.attempts_24h) || 0, ok: Number(r.ok_24h) || 0 };
    if (week.attempts >= CFG.minWeek && week.ok === 0) out.push({ feature: r.feature, code: 'NO_SUCCESS_7D', ...week });
    else if (day.attempts >= CFG.minDay && day.ok / day.attempts < CFG.minDayOkRate) out.push({ feature: r.feature, code: 'LOW_SUCCESS_24H', ...day });
  }
  return out;
}

const DAY = 24 * HOUR;
const parsed = (rows, now) => (rows || []).map((r) => ({ ...r, t: Date.parse(r.ts) })).filter((r) => Number.isFinite(r.t) && r.t <= now + 60_000).sort((a, b) => b.t - a.t);

/**
 * Use against the feature's own week, counted in people and not in requests (a handful of heavy users make request counts
 * swing several-fold from day to day; the number of people is steadier). `rows` = the last 7 days of outcome rows, test
 * accounts removed. Reported when the people who got a feature to work in the last 24 hours are fewer than a quarter of the
 * daily average of the six days before, for features that average 5 people a day or more, and for the app as a whole
 * ("all features"). Requests without an account (sign-in, webhooks) are not judged here.
 * Back-tested hourly on production rows of 2026-12-08..15: one episode (12-12, one person made a YouTube note in 24 hours
 * against six a day before).
 */
function evaluateVolume(rows, now = Date.now()) {
  const days = new Map(); // feature -> 7 sets of user ids, [0] = the last 24 hours
  const add = (feature, d, user) => { const sets = days.get(feature) || days.set(feature, Array.from({ length: 7 }, () => new Set())).get(feature); sets[d].add(user); };
  for (const r of parsed(rows, now)) {
    if (!r.user_id || r.outcome !== 'ok') continue;
    const d = Math.floor((now - r.t) / DAY);
    if (d < 0 || d > 6) continue;
    add(r.feature, d, r.user_id); add('all features', d, r.user_id);
  }
  const out = [];
  for (const [feature, sets] of days) {
    const prior = sets.slice(1).reduce((a, x) => a + x.size, 0) / 6;
    if (prior >= CFG.dropMinDailyUsers && sets[0].size < prior * CFG.dropRatio) out.push({ feature, code: 'VOLUME_DROP_24H', attempts: sets[0].size, ok: sets[0].size, expected: Math.round(prior * 10) / 10 });
  }
  return out;
}

const FAILED = new Set(['server_error', 'abandoned']);
const ATTEMPT = new Set(['ok', 'client_error', 'server_error', 'abandoned']);

/**
 * Checks on the single rows (`rows`: the last 7 days, [{ts, feature, outcome, user_id}], test accounts removed):
 *   FAILING_NOW   the last 3 attempts of a feature all failed (server error, or the caller gave up waiting), the newest within
 *                 6 hours, from at least 2 accounts. The 24-hour rate above needs as many failures as there were successes
 *                 in the day before it moves; this one fires on the third failed request.
 *   WENT_QUIET    a feature had no successful request in the last 6 (or 24) hours while the rest of the app was in use by
 *                 3 or more people: from the others' traffic in that time and this feature's share of the week, 20 or more
 *                 were expected. It follows the day's rhythm (a quiet night is quiet for every feature) and also catches a
 *                 feature whose requests are all being refused (limit, paywall, sign-in). Signed-in requests only, so the
 *                 uptime probe's sign-ins do not count as "the app is in use". Back-tested hourly on production rows of
 *                 2026-12-08..15: no finding at 20 expected (14 hours of findings at 8, 3 at 12: too jumpy at this traffic).
 *   NOT_RECORDING no outcome rows at all for 6 hours although the week has traffic: the recording itself is broken.
 */
function evaluateRecent(rows7d, now = Date.now(), { newestAny } = {}) {
  const out = [];
  const rows = parsed(rows7d, now);
  const byFeature = new Map();
  for (const r of rows) { if (now - r.t <= DAY) (byFeature.get(r.feature) || byFeature.set(r.feature, []).get(r.feature)).push(r); }

  for (const [feature, list] of byFeature) {
    const attempts = list.filter((r) => ATTEMPT.has(r.outcome)).slice(0, CFG.failingRun);
    if (attempts.length < CFG.failingRun || !attempts.every((r) => FAILED.has(r.outcome))) continue;
    if (now - attempts[0].t > CFG.failingFreshMs) continue;
    if (new Set(attempts.map((r) => r.user_id || 'unknown')).size < 2) continue;
    out.push({ feature, code: 'FAILING_NOW', attempts: attempts.length, ok: 0 });
  }

  const signedInOk = rows.filter((r) => r.user_id && r.outcome === 'ok');
  const weekOk = new Map();      // feature -> successes in the week
  const byPerson = new Map();    // feature -> Map(user -> successes)
  const personTotal = new Map(); // user -> successes in the week, all features
  for (const r of signedInOk) {
    weekOk.set(r.feature, (weekOk.get(r.feature) || 0) + 1);
    const m = byPerson.get(r.feature) || byPerson.set(r.feature, new Map()).get(r.feature);
    m.set(r.user_id, (m.get(r.user_id) || 0) + 1);
    personTotal.set(r.user_id, (personTotal.get(r.user_id) || 0) + 1);
  }
  const totalWeekOk = signedInOk.length;
  for (const [feature, rawOk7] of weekOk) {
    // The feature's share of the week is taken without its single heaviest user (from the feature and from the total):
    // one person's burst (2026-12-19: one account made 50 of chat's 78 successes in an hour) made the share several times
    // its usual size, and the next ordinary quiet day was then reported as WENT_QUIET.
    let heavy = null;
    for (const [u, n] of byPerson.get(feature)) if (!heavy || n > heavy.n) heavy = { u, n };
    const ok7 = rawOk7 - heavy.n;
    const total = totalWeekOk - personTotal.get(heavy.u);
    if (ok7 < CFG.quietMinWeek || total <= ok7) continue;
    const share = ok7 / total;
    for (const hours of CFG.quietWindowsH) {
      const inWindow = signedInOk.filter((r) => now - r.t <= hours * HOUR);
      if (inWindow.some((r) => r.feature === feature)) break; // seen in the shorter window: seen in the longer one too
      const expected = inWindow.length * share / (1 - share);
      if (expected >= CFG.quietMinExpected && new Set(inWindow.map((r) => r.user_id)).size >= CFG.quietMinUsers) { out.push({ feature, code: 'WENT_QUIET', attempts: 0, ok: 0, expected: Math.round(expected), hours }); break; }
    }
  }

  // Judged on every row, test accounts and the uptime probe included: the question is whether rows are being written at all.
  const newest = newestAny !== undefined ? newestAny : (rows[0] ? rows[0].t : null);
  if (rows.length >= CFG.recordingMinWeek && (newest === null || now - newest > CFG.recordingQuietMs)) out.push({ feature: 'all features', code: 'NOT_RECORDING', attempts: 0, ok: 0 });
  return out;
}

/** The last 7 days of outcome rows (newest first, 30,000 at most) without our own test accounts, and the time of the newest row of any account. Null when they cannot be read (the checks that need them are skipped). */
async function loadRecent(client, now) {
  try {
    const from = new Date(now - 7 * DAY).toISOString();
    const rows = [];
    for (let at = 0; at < 30000; at += 1000) {
      const { data, error } = await client.from('feature_outcomes').select('ts,feature,outcome,user_id').gte('ts', from).order('ts', { ascending: false }).range(at, at + 999);
      if (error) throw new Error(error.message);
      rows.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    let testIds = new Set();
    try {
      const { data } = await client.rpc('monitoring_test_user_ids');
      testIds = new Set((data || []).map((x) => (typeof x === 'string' ? x : x && (x.monitoring_test_user_ids || x.id))).filter(Boolean));
    } catch { /* without the list the test accounts are simply counted */ }
    const newestAny = rows.length ? Date.parse(rows[0].ts) : null;
    return { rows: rows.filter((r) => !r.user_id || !testIds.has(r.user_id)), newestAny };
  } catch (e) {
    logger.warn('Feature health check could not read feature_outcomes', { error: e.message });
    return null;
  }
}

const lastReported = new Map();

async function checkFeatureHealth({ db, now = Date.now() } = {}) {
  try {
    const client = db || require('../config/supabase').supabaseAdmin;
    const { data, error } = await client.from('feature_health').select('*');
    if (error) { logger.warn('Feature health check could not read feature_health', { error: error.message }); return null; }
    const recent = await loadRecent(client, now);
    const failing = [...evaluate(data), ...(recent ? [...evaluateVolume(recent.rows, now), ...evaluateRecent(recent.rows, now, { newestAny: recent.newestAny })] : [])];
    for (const f of failing) {
      const key = `${f.feature}|${f.code}`;
      if (lastReported.has(key) && now - lastReported.get(key) < CFG.cooldownMs) continue;
      lastReported.set(key, now);
      void reportFailure('feature_health', new Error(`Feature failing (${f.code}): ${f.feature}`), {
        code: f.code, attempts: String(f.attempts), ok: String(f.ok),
        ...(f.expected !== undefined && { expected: String(f.expected) }), ...(f.hours !== undefined && { hours: String(f.hours) }),
      });
    }
    heartbeat('feature-health');
    return failing;
  } catch (e) {
    logger.error('Feature health check threw', { error: e.message });
    return null;
  }
}

let timer = null;
function startFeatureHealth(env = process.env) {
  if (timer || env.FEATURE_HEALTH_DISABLED === '1' || env.NODE_ENV === 'test' || env.NODE_ENV === 'development') return false;
  setTimeout(() => { void checkFeatureHealth(); }, CFG.firstPassMs).unref();
  timer = setInterval(() => { void checkFeatureHealth(); }, CFG.intervalMs);
  timer.unref();
  return true;
}

module.exports = { evaluate, evaluateVolume, evaluateRecent, checkFeatureHealth, startFeatureHealth, CFG };
