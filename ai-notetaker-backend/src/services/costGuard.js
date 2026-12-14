'use strict';
/**
 * Durable cost guard: atomic per-identity and per-address caps, per-feature and global dollar bookings, a kill switch, and a ledger
 * of our own model spend. Everything is kept in the database (migration scripts/cost-guard-2026-11-30.sql), so it holds across
 * restarts, deploys and machines. Memory is only used by tests.
 *
 * Modes (COST_GUARD_MODE, LLM_LEDGER_MODE): off | report | enforce. Both default to REPORT: decisions are counted and logged and
 * nothing is refused (except the kill switch, which is an explicit operator action and applies in every mode). 0/false/no read as
 * off; any other unknown value reads as enforce, so a typo never switches protection off.
 *
 * Failure rules: a guarded action that spends model or vendor money (`failClosed`) is DENIED (503) in enforce mode when the store
 * cannot be asked. Free core paths (recording, notes, text-to-speech) fail open. In report mode nothing is ever denied.
 *
 * Who is counted: the signed-in identity (req.userId, proven by the auth middleware, never a client-sent id) and the client address
 * (Fly-Client-IP, see utils/clientIp.js). Anonymous sign-ins get a smaller identity quota.
 */
const { logger } = require('../utils/logger');
const { clientIp, ipLabel } = require('../utils/clientIp');

const MODES = ['off', 'report', 'enforce'];

function readMode(raw, dflt = 'report') {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return dflt;
  if (MODES.includes(v)) return v;
  if (['0', 'false', 'no'].includes(v)) return 'off';
  return 'enforce';
}
const guardMode = (env = process.env) => readMode(env.COST_GUARD_MODE);
const ledgerMode = (env = process.env) => readMode(env.LLM_LEDGER_MODE);
const killSwitchOn = (env = process.env) => {
  const v = String(env.COST_KILL_SWITCH ?? '').trim().toLowerCase();
  return !!v && !['0', 'false', 'no', 'off'].includes(v);
};

const num = (v, d) => { const n = Number(String(v ?? '').trim()); return String(v ?? '').trim() !== '' && Number.isFinite(n) && n >= 0 ? n : d; };
const utcDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
const micro = (usd) => Math.round(usd * 1e6);

// Booked list price per guarded action (USD). A booking, not metered spend; the ledger holds the metered spend.
const BOOKED_USD = { podcast: 0.15, infographic: 0.20, meeting_bot: 0.50, learning: 0.12, create: 0.10, compete: 0.08, formatting: 0.10, upload: 0.05, suggestions: 0.01, ai_generation: 0.03 };
// Daily booking ceiling per feature (USD). Unset features have none (the global ceiling still applies).
const FEATURE_USD_CAP = { podcast: 10, infographic: 10, meeting_bot: 15, learning: 8, create: 6, compete: 5 };
const GLOBAL_USD_CAP = 60; // below the breaker's hard level (75): the bookings stop first

function guardConfig(env = process.env) {
  return {
    mode: guardMode(env),
    addressFactor: Math.max(1, num(env.COST_ADDRESS_FACTOR, 4)),   // per-address daily cap = identity cap x this
    anonymousAiPerDay: Math.floor(num(env.COST_ANON_AI_PER_DAY, 15)),
    globalUsdCap: num(env.COST_GLOBAL_USD_CAP, GLOBAL_USD_CAP),
    featureUsdCap: (feature) => num(env[`COST_${String(feature).toUpperCase()}_USD_CAP`], FEATURE_USD_CAP[feature] ?? null),
    bookedUsd: (feature) => num(env[`COST_${String(feature).toUpperCase()}_BOOK_USD`], BOOKED_USD[feature] ?? 0.05),
  };
}

// ---------------------------------------------------------------- stores

class MemoryStore {
  constructor() { this.rows = new Map(); this.paused = false; this.down = false; this.calls = 0; }
  async take(day, keys, limits, amounts) {
    this.calls += 1;
    if (this.down) throw new Error('store down');
    if (this.paused) return { ok: false, reason: 'paused', failed: null, used: {} };
    const used = {}; let failed = null;
    keys.forEach((k, i) => { const n = this.rows.get(`${day}|${k}`) ?? 0; used[k] = n; if (failed === null && n + amounts[i] > limits[i]) failed = k; });
    if (failed) return { ok: false, reason: 'limit', failed, used };
    keys.forEach((k, i) => { this.rows.set(`${day}|${k}`, used[k] + amounts[i]); used[k] += amounts[i]; });
    return { ok: true, reason: null, failed: null, used };
  }
  async release(day, keys, amounts) { if (this.down) throw new Error('store down'); keys.forEach((k, i) => this.rows.set(`${day}|${k}`, Math.max(0, (this.rows.get(`${day}|${k}`) ?? 0) - amounts[i]))); }
  async get(day, prefix = '') { return [...this.rows].filter(([k]) => k.startsWith(`${day}|${prefix}`)).map(([k, n]) => ({ key: k.slice(day.length + 1), n })); }
  async spendAdd(day, row) { if (this.down) throw new Error('store down'); const k = `${day}|${row.product}|${row.kind}`; const cur = this.spend?.get(k) || { micro: 0, calls: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }; this.spend = this.spend || new Map(); for (const f of Object.keys(cur)) cur[f] += row[f] || 0; this.spend.set(k, cur); }
  async spendGet(day) { if (this.down) throw new Error('store down'); return [...(this.spend || [])].filter(([k]) => k.startsWith(`${day}|`)).map(([k, v]) => { const [, product, kind] = k.split('|'); return { product, kind, ...v }; }); }
}

class SupabaseStore {
  constructor(db) { this.db = db; }
  async rpc(fn, args) { const { data, error } = await this.db.rpc(fn, args); if (error) throw new Error(`${fn} failed: ${error.message}`); return data; }
  async take(day, keys, limits, amounts) {
    const d = await this.rpc('cost_take', { p_day: day, p_keys: keys, p_limits: limits, p_amounts: amounts });
    if (!d || typeof d.ok !== 'boolean') throw new Error('cost_take: malformed answer');
    return d;
  }
  async release(day, keys, amounts) { await this.rpc('cost_release', { p_day: day, p_keys: keys, p_amounts: amounts }); }
  async get(day, prefix = '') { return (await this.rpc('cost_get', { p_day: day, p_prefix: prefix })) || []; }
  async spendAdd(day, r) {
    await this.rpc('llm_spend_add', { p_day: day, p_product: r.product, p_kind: r.kind, p_micro: r.micro, p_calls: r.calls, p_in: r.input_tokens, p_out: r.output_tokens, p_cr: r.cache_read_tokens, p_cw: r.cache_write_tokens });
  }
  async spendGet(day) { return (await this.rpc('llm_spend_get', { p_day: day })) || []; }
}

let store = null;
function getStore() {
  if (store) return store;
  // `node --test` exports NODE_TEST_CONTEXT: tests never reach the real database through the guard.
  if (process.env.NODE_TEST_CONTEXT && !process.env.COST_GUARD_REAL_STORE) { store = new MemoryStore(); return store; }
  const { supabaseAdmin } = require('../config/supabase');
  store = new SupabaseStore(supabaseAdmin);
  return store;
}
const setStore = (s) => { store = s; };

// ---------------------------------------------------------------- counters shown to the admin page and tests

const stats = { allowed: 0, wouldDeny: 0, denied: 0, storeDown: 0, killed: 0, byReason: {} };
const bump = (reason) => { stats.byReason[reason] = (stats.byReason[reason] || 0) + 1; };
const resetStats = () => { stats.allowed = stats.wouldDeny = stats.denied = stats.storeDown = stats.killed = 0; stats.byReason = {}; };

function report(flow, message, context) {
  try { require('../utils/failureReporter').reportCounted(flow, message, context); } catch { /* never block */ }
}

// ---------------------------------------------------------------- admit

/**
 * Books one use of `feature` for this request. Returns { allowed, status, code, message, retryAfterSec, wouldDeny, reason }.
 * `identityLimit` is the most one signed-in identity may use per UTC day. `failClosed` marks actions that spend money.
 */
async function admit(req, feature, { identityLimit, failClosed = true, spends = true, monthly = null, env = process.env, now = Date.now() } = {}) {
  const cfg = guardConfig(env);
  const allow = { allowed: true, wouldDeny: false };

  if (spends && killSwitchOn(env)) {
    stats.killed += 1; bump('kill_switch');
    return { allowed: false, status: 503, code: 'TEMPORARILY_PAUSED', reason: 'kill_switch', retryAfterSec: 600,
      message: 'This feature is paused for a short while. Your notes and recordings are safe; please try again later.' };
  }
  if (cfg.mode === 'off') return allow;

  const userId = req.userId;
  const day = utcDay(now);
  const anon = req.user?.is_anonymous === true;
  const idLimit = anon && feature === 'ai_generation' ? Math.min(identityLimit, cfg.anonymousAiPerDay) : identityLimit;
  const addr = ipLabel(clientIp(req, env));
  const keys = [`id:${feature}:${userId}`, `ip:${feature}:${addr}`];
  const limits = [idLimit, Math.max(idLimit, Math.ceil(identityLimit * cfg.addressFactor))];
  const amounts = [1, 1];
  const usd = micro(cfg.bookedUsd(feature));
  if (spends && usd > 0) {
    const fcap = cfg.featureUsdCap(feature);
    if (fcap !== null) { keys.push(`usd:${feature}`); limits.push(micro(fcap)); amounts.push(usd); }
    keys.push('usd:all'); limits.push(micro(cfg.globalUsdCap)); amounts.push(usd);
  }

  let res;
  const monthDay = `${day.slice(0, 7)}-01`;
  const mKeys = monthly ? [`mo:${feature}:${userId}`] : null;
  try {
    if (monthly) {
      // The monthly counter lives on the first day of the month; it is taken first and handed back if the daily booking refuses.
      const m = await getStore().take(monthDay, mKeys, [monthly.limit], [monthly.amount]);
      if (!m.ok) res = { ok: false, reason: m.reason === 'paused' ? 'paused' : 'limit', failed: m.reason === 'paused' ? null : 'mo:' + feature, used: m.used };
    }
    if (!res) {
      res = await getStore().take(day, keys, limits, amounts);
      if (!res.ok && monthly) await getStore().release(monthDay, mKeys, [monthly.amount]).catch(() => {});
    }
  } catch (e) {
    stats.storeDown += 1; bump('store_down');
    logger.warn('cost guard store unavailable', { feature, mode: cfg.mode, error: e.message });
    report('cost_guard', 'Cost guard store unavailable', { feature: String(feature), mode: cfg.mode });
    if (cfg.mode === 'enforce' && failClosed) {
      stats.denied += 1;
      return { allowed: false, status: 503, code: 'BUDGET_UNAVAILABLE', reason: 'store_down', retryAfterSec: 60,
        message: 'This feature is temporarily unavailable. Your notes and recordings are safe; please try again in a minute.' };
    }
    return { allowed: true, wouldDeny: cfg.mode === 'report' && failClosed, reason: 'store_down' };
  }
  if (res.ok) { stats.allowed += 1; return allow; }

  const why = res.reason === 'paused' ? 'paused' : String(res.failed || '').startsWith('mo:') ? 'monthly_limit' : String(res.failed || '').split(':')[0] === 'usd' ? (res.failed === 'usd:all' ? 'global_budget' : 'feature_budget')
    : String(res.failed || '').startsWith('ip:') ? 'address_limit' : 'identity_limit';
  bump(`${cfg.mode}:${why}`);
  const retryAfterSec = Math.max(1, Math.ceil((Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate() + 1) - now) / 1000));
  const denial = {
    status: why === 'paused' ? 503 : 429,
    code: why === 'identity_limit' ? 'DAILY_LIMIT_REACHED' : why === 'monthly_limit' ? 'MONTHLY_LIMIT_REACHED' : why === 'address_limit' ? 'ADDRESS_LIMIT_REACHED' : why === 'paused' ? 'TEMPORARILY_PAUSED' : 'GLOBAL_DAILY_BUDGET_REACHED',
    reason: why, retryAfterSec,
    message: why === 'monthly_limit' ? 'You have reached this month\'s limit for this feature. It resets on the first of the month (UTC).'
      : why === 'identity_limit' ? `You have reached today's limit for this feature. It resets at midnight UTC.`
      : why === 'address_limit' ? 'Too many requests from this network today. Please try again tomorrow.'
        : why === 'paused' ? 'This feature is paused for a short while. Please try again later.'
          : 'ScribeAI has reached its daily limit for this feature. Your notes and recordings are safe; please try again tomorrow.',
  };
  if (cfg.mode === 'report') {
    stats.wouldDeny += 1;
    logger.info('cost guard would refuse (report mode)', { feature, reason: why, anonymous: anon });
    report('cost_guard_would_refuse', `Cost guard would refuse: ${why}`, { feature: String(feature), reason: why, anonymous: String(anon) });
    return { allowed: true, wouldDeny: true, reason: why };
  }
  stats.denied += 1;
  return { allowed: false, wouldDeny: false, ...denial };
}

/**
 * Per-address daily cap for a free core action that creates accounts or other rows (sign-up). Fails open (free core path); report
 * mode only counts. Returns { allowed, wouldDeny, ... } like admit().
 */
async function admitAddress(req, scope, { limit, env = process.env, now = Date.now() } = {}) {
  const cfg = guardConfig(env);
  if (cfg.mode === 'off') return { allowed: true, wouldDeny: false };
  const key = `ip:${scope}:${ipLabel(clientIp(req, env))}`;
  try {
    const res = await getStore().take(utcDay(now), [key], [limit], [1]);
    if (res.ok) return { allowed: true, wouldDeny: false };
    if (cfg.mode === 'report') {
      stats.wouldDeny += 1; bump(`report:${scope}_address_limit`);
      report('cost_guard_would_refuse', `Cost guard would refuse: ${scope}_address_limit`, { feature: String(scope), reason: 'address_limit' });
      return { allowed: true, wouldDeny: true, reason: 'address_limit' };
    }
    stats.denied += 1; bump(`enforce:${scope}_address_limit`);
    return { allowed: false, wouldDeny: false, status: 429, code: 'ADDRESS_LIMIT_REACHED', reason: 'address_limit', retryAfterSec: 3600,
      message: 'Too many sign-ups from this network today. Please try again tomorrow.' };
  } catch (e) {
    stats.storeDown += 1; bump('store_down');
    logger.warn('cost guard store unavailable (address)', { scope, error: e.message });
    return { allowed: true, wouldDeny: false, reason: 'store_down' };
  }
}

/** Sends a refusal from admit() as the 429/503 body the app already understands. */
function sendDenial(res, d) {
  if (d.retryAfterSec) res.set('Retry-After', String(d.retryAfterSec));
  return res.status(d.status).json({ success: false, error: d.message, code: d.code, retryable: d.status === 503, details: { scope: d.reason, upgradeRequired: false } });
}

/** Gives a booking back (the action was refused downstream before anything was spent). Never throws. */
async function releaseBooking(req, feature, { monthly = null, env = process.env, now = Date.now() } = {}) {
  try {
    const cfg = guardConfig(env);
    if (cfg.mode === 'off') return;
    const addr = ipLabel(clientIp(req, env));
    const keys = [`id:${feature}:${req.userId}`, `ip:${feature}:${addr}`]; const amounts = [1, 1];
    const usd = micro(cfg.bookedUsd(feature));
    if (usd > 0) { if (cfg.featureUsdCap(feature) !== null) { keys.push(`usd:${feature}`); amounts.push(usd); } keys.push('usd:all'); amounts.push(usd); }
    await getStore().release(utcDay(now), keys, amounts);
    if (monthly) await getStore().release(`${utcDay(now).slice(0, 7)}-01`, [`mo:${feature}:${req.userId}`], [monthly.amount]);
  } catch (e) { logger.warn('cost guard release failed', { feature, error: e.message }); }
}

/** Express middleware for one guarded feature. `limitFor(req)` returns the per-identity daily limit. */
function costGuard(feature, { limitFor, failClosed = true, spends = true, env } = {}) {
  return async (req, res, next) => {
    try {
      if (!req.userId) return res.status(401).json({ success: false, error: 'Authentication required' });
      const d = await admit(req, feature, { identityLimit: limitFor(req), failClosed, spends, env: env || process.env });
      if (!d.allowed) return sendDenial(res, d);
      return next();
    } catch (e) {
      logger.error('cost guard failed unexpectedly', { feature, error: e.message });
      return failClosed && guardMode(env || process.env) === 'enforce'
        ? sendDenial(res, { status: 503, code: 'BUDGET_UNAVAILABLE', reason: 'error', retryAfterSec: 60, message: 'This feature is temporarily unavailable. Please try again in a minute.' })
        : next();
    }
  };
}

// ---------------------------------------------------------------- ledger of our own model spend

const PRODUCT = 'scribeai';
const ledgerState = { pending: new Map(), timer: null, flushing: null, warned: false };

/** Feed from createLlmUsage({ onRecord }): one finished model call. Synchronous, never throws. */
function recordSpend({ model, feature, usage, ok = true, usd = 0 }, { env = process.env, now = Date.now() } = {}) {
  try {
    if (!ok || ledgerMode(env) === 'off') return;
    const u = usage || {};
    const cc = u.cache_creation || {};
    const day = utcDay(now);
    const kind = String(feature || '').slice(0, 60);
    const k = `${day}|${kind}`;
    const r = ledgerState.pending.get(k) || { day, product: PRODUCT, kind, micro: 0, calls: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 };
    const n0 = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
    r.micro += micro(Number.isFinite(usd) && usd > 0 ? usd : 0); r.calls += 1;
    r.input_tokens += n0(u.input_tokens); r.output_tokens += n0(u.output_tokens);
    r.cache_read_tokens += n0(u.cache_read_input_tokens);
    r.cache_write_tokens += cc.ephemeral_5m_input_tokens !== undefined ? n0(cc.ephemeral_5m_input_tokens) + n0(cc.ephemeral_1h_input_tokens) : n0(u.cache_creation_input_tokens);
    ledgerState.pending.set(k, r);
    scheduleFlush();
  } catch (e) { logger.warn('ledger record failed', { error: e.message }); }
}

function scheduleFlush(ms = 10_000) {
  if (ledgerState.timer) return;
  ledgerState.timer = setTimeout(() => { ledgerState.timer = null; void flushSpend(); }, ms);
  ledgerState.timer.unref?.();
}

/** Pushes the pending ledger rows. A failure keeps them for the next flush. */
function flushSpend() {
  if (ledgerState.flushing) return ledgerState.flushing;
  const rows = [...ledgerState.pending.values()]; ledgerState.pending = new Map();
  if (!rows.length) return Promise.resolve();
  ledgerState.flushing = (async () => {
    for (const r of rows) {
      try { await getStore().spendAdd(r.day, r); } catch (e) {
        if (!ledgerState.warned) { ledgerState.warned = true; logger.warn('spend ledger unavailable; keeping rows for retry', { error: e.message }); }
        const k = `${r.day}|${r.kind}`; const cur = ledgerState.pending.get(k);
        if (cur) for (const f of ['micro', 'calls', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens']) cur[f] += r[f]; else ledgerState.pending.set(k, r);
        scheduleFlush(60_000);
      }
    }
  })().finally(() => { ledgerState.flushing = null; });
  return ledgerState.flushing;
}

/** Today's metered spend from the ledger (USD), including rows this machine has not pushed yet. Throws if the store is unusable. */
async function ledgerToday({ now = Date.now() } = {}) {
  const day = utcDay(now);
  const rows = await getStore().spendGet(day);
  let usd = rows.reduce((s, r) => s + Number(r.micro || 0), 0) / 1e6;
  for (const r of ledgerState.pending.values()) if (r.day === day) usd += r.micro / 1e6;
  return { usd, rows };
}

// ---------------------------------------------------------------- shared limit that follows usage

const DAY_MS = 24 * 60 * 60 * 1000;
const FOLLOW_DAYS = 7;

/**
 * How far the shared breaker's levels may rise with usage. Each level becomes max(configured value, multiple x the average daily
 * spend of the previous 7 full UTC days), and never more than a ceiling. The ceiling is stated for the hard level; the soft and
 * alert ceilings keep the same proportion to it as the configured soft and alert values have to the configured hard value.
 * A multiple or a ceiling of 0 switches the rise off for that level (the configured value is then the level, as before).
 */
function followConfig(env = process.env) {
  return {
    alertMultiple: num(env.LLM_BUDGET_ALERT_MULTIPLE, 2),
    softMultiple: num(env.LLM_BUDGET_SOFT_MULTIPLE, 3),
    hardMultiple: num(env.LLM_BUDGET_HARD_MULTIPLE, 6),
    ceilingUsd: num(env.LLM_DAILY_BUDGET_CEILING_USD, 150),
  };
}

/**
 * Pure. `floors` = { alert, soft, hard } in USD (the configured values); `averageUsd` = trailing average daily spend, or null /
 * undefined / not a number when it is not known. Returns { alert, soft, hard, averageUsd, followed }. A level is never below its
 * floor, whatever the average, the multiples or the ceiling are; an unknown average returns the floors.
 */
function followingLimits(floors, averageUsd, env = process.env) {
  const out = { alert: floors.alert, soft: floors.soft, hard: floors.hard, averageUsd: null, followed: false };
  const avg = Number(averageUsd);
  if (averageUsd === null || averageUsd === undefined || !Number.isFinite(avg) || avg <= 0) return out;
  const f = followConfig(env);
  const share = (floor) => (floors.hard > 0 ? Math.min(1, floor / floors.hard) : 1);
  const level = (floor, multiple, ceiling) => Math.max(floor, Math.min(multiple * avg, ceiling));
  out.averageUsd = avg;
  out.hard = level(floors.hard, f.hardMultiple, f.ceilingUsd);
  out.soft = Math.min(level(floors.soft, f.softMultiple, f.ceilingUsd * share(floors.soft)), out.hard);
  out.alert = level(floors.alert, f.alertMultiple, f.ceilingUsd * share(floors.alert));
  out.followed = out.hard > floors.hard || out.soft > floors.soft || out.alert > floors.alert;
  return out;
}

/**
 * Average daily metered spend (USD) over the `days` full UTC days before today, from the same ledger ledgerToday() reads. Today is
 * left out, so a runaway day cannot raise its own limit. A day with no rows counts as zero (the sum is always divided by `days`),
 * which keeps a young or patchy ledger on the low side. Throws if the store cannot be asked.
 */
async function ledgerTrailingAverage({ now = Date.now(), days = FOLLOW_DAYS } = {}) {
  const dayList = Array.from({ length: days }, (_, i) => utcDay(now - (i + 1) * DAY_MS));
  const perDay = await Promise.all(dayList.map(async (day) => (await getStore().spendGet(day)).reduce((s, r) => s + Number(r.micro || 0), 0) / 1e6));
  const totalUsd = perDay.reduce((s, v) => s + v, 0);
  return { usd: totalUsd / days, totalUsd, days, daysWithSpend: perDay.filter((v) => v > 0).length, from: dayList[days - 1], to: dayList[0] };
}

module.exports = {
  followConfig, followingLimits, ledgerTrailingAverage, FOLLOW_DAYS,
  MODES, readMode, guardMode, ledgerMode, killSwitchOn, guardConfig, BOOKED_USD, FEATURE_USD_CAP, GLOBAL_USD_CAP,
  MemoryStore, SupabaseStore, getStore, setStore,
  admit, admitAddress, sendDenial, costGuard, releaseBooking, stats, resetStats,
  recordSpend, flushSpend, ledgerToday, ledgerState, utcDay,
};
