/**
 * Abuse backstops for the free STT + AI generation features.
 *
 * - transcriptionGuard: runs before POST /api/recordings/transcribe
 * - aiDailyLimit(): runs in front of every AI generation route (via checkUsageLimits)
 * - featureDailyCap(feature): podcast, infographic, Learn, Create, Compete, formatting, uploads, TTS (FEATURE_CAPS)
 * - meetingBotGuard(): runs before POST /api/meetings (Recall.ai bot sessions and hours)
 * - llmSpendBreaker(): global rolling-24h LLM spend breaker (429 for everyone above a budget)
 *
 * Both count against a rolling 24 hours, using data that already exists (recordings, usage_tracking) plus an
 * in-process window as a second layer (catches retries and anything the tables miss; resets on restart and is per
 * machine). Over the limit -> HTTP 429 (never 403: released mobile apps parse the 429 body) with a clear message.
 * FREE_DAILY_ALLOWANCE=on (default off, utils/freeTierPolicy.js): a NON-paying user who has used the free allowance (new sources,
 * AI actions) also gets the upgrade fields the Pro-feature gate returns (details.upgradeRequired true, details.feature,
 * details.reason) and a message that offers Pro; status and `code` stay the same, so older apps keep showing their plain
 * daily-limit text. A paying user at the higher cap, and anyone at a pure abuse cap, never gets an upgrade prompt.
 * New sources under the allowance are counted by result: every attempt is still written and still counts against the abuse cap
 * (10 free / 50 paid, and the cost guard's bookings), but an attempt that ends without a note gives its allowance slot back
 * (the usage row is marked metadata.outcome "released"; see sourceSlot below). With the switch off nothing is marked or read.
 * A lookup that fails never blocks the user (fail open, logged): these are backstops, not the product gate.
 */
const { logger } = require('../utils/logger');
const { randomUUID } = require('node:crypto');
const costGuard = require('../services/costGuard');
const {
  AI_FEATURE_TYPES, FEATURE_CAPS, UNINSTRUMENTED_UNIT_COST_USD, DAY_MS, getFreeTierConfig, effectiveLimit, isOverLimit, freeLimit, allowanceCovers,
  OUTCOME_RELEASED, isReleasedAttempt
} = require('../utils/freeTierPolicy');

class SlidingWindow {
  constructor() { this.hits = new Map(); this.calls = 0; }
  prune(arr, now) { while (arr.length && now - arr[0] >= DAY_MS) arr.shift(); }
  /** Would one more hit stay within `limit`? Returns { allowed, retryAfterSec }. Does not record. */
  peek(key, limit, now = Date.now()) {
    const arr = this.hits.get(key) || [];
    this.prune(arr, now);
    if (arr.length < limit) return { allowed: true, used: arr.length };
    return { allowed: false, used: arr.length, retryAfterSec: Math.max(1, Math.ceil((arr[0] + DAY_MS - now) / 1000)) };
  }
  /** When this window will have room under `limit` again (ms), or null if it has room now. */
  freeAt(key, limit, now = Date.now()) {
    const arr = this.hits.get(key) || [];
    this.prune(arr, now);
    return arr.length >= limit ? arr[arr.length - limit] + DAY_MS : null;
  }
  record(key, now = Date.now()) {
    const arr = this.hits.get(key) || [];
    this.prune(arr, now);
    arr.push(now);
    this.hits.set(key, arr);
    if (++this.calls % 500 === 0) this.sweep(now);
  }
  /** Takes back one hit recorded at `at` (an attempt that produced nothing). */
  remove(key, at) {
    const arr = this.hits.get(key);
    const i = arr ? arr.lastIndexOf(at) : -1;
    if (i >= 0) arr.splice(i, 1);
  }
  sweep(now = Date.now()) {
    for (const [k, arr] of this.hits) { this.prune(arr, now); if (!arr.length) this.hits.delete(k); }
  }
}

// One window per scope for the whole process, so every AI route shares the same per-user count.
const sharedAiWindow = new SlidingWindow();
const sharedSttWindow = new SlidingWindow();
const sharedFeatureWindows = new Map();
const featureWindow = (name) => {
  if (!sharedFeatureWindows.has(name)) sharedFeatureWindows.set(name, new SlidingWindow());
  return sharedFeatureWindows.get(name);
};
// Global spend lookups are cached for a minute so the breaker costs one query per minute per machine, not one per request.
const BUDGET_CACHE_MS = 60 * 1000;
const sharedBudgetCache = { at: 0, usd: 0, has: false, inflight: null };
// The trailing average the shared limit follows only changes at UTC midnight: read it at most once an hour (a failed read is
// retried after a minute), and only when spend has reached the configured alert level, so a normal day costs no extra query.
const BASELINE_CACHE_MS = 60 * 60 * 1000;
const USAGE_ROWS_MAX = 500; // far above any per-user daily cap (50 uploads for a paying user)
const LLM_CALLS_PAGE = 1000;
const LLM_CALLS_MAX_PAGES = 20; // reading more than this many rows returns Infinity, which the breaker treats as unknown

function limitResponse(res, { scope, message, code = 'DAILY_LIMIT_REACHED', status = 429, limit, used, retryAfterSec, upgrade = null }) {
  // Counted (first per scope per day emails, the rest only bump a counter): with a handful of users a limit hit is news.
  try { require('../utils/failureReporter').reportCounted('free_tier_limit', `Free-tier limit reached: ${String(scope)}`, { scope: String(scope), limit: String(limit), code: String(code) }); } catch { /* never block the response */ }
  if (retryAfterSec) res.set('Retry-After', String(retryAfterSec));
  return res.status(status).json({
    success: false,
    error: message,
    code,
    // `upgrade` (non-paying user at the free daily allowance): same fields as the Pro-feature gate (subscription.js requireProFeature).
    details: upgrade
      ? { scope, limit, used, retryAfterSeconds: retryAfterSec || null, upgradeRequired: true, feature: scope, reason: UPGRADE_REASON, proLimit: upgrade.proLimit }
      : { scope, limit, used, retryAfterSeconds: retryAfterSec || null, upgradeRequired: false }
  });
}

const UPGRADE_REASON = 'daily_allowance_reached';
/** Message for a non-paying user who has used the free daily allowance. Must stay free of the words the old iOS YouTube screen misreads (see test). */
function upgradeMessage(limit, label, retryAfterSec) {
  return `You have used today's ${limit} free ${label}. Upgrade to Pro for more, or come back ${retryAfterSec ? `in ${waitText(retryAfterSec)}` : 'tomorrow'}.`;
}

const positiveNumberEnv = (raw, dflt) => { const n = Number.parseFloat(String(raw ?? '').trim()); return Number.isFinite(n) && n > 0 ? n : dflt; };
const sinceIso = (now) => new Date(now - DAY_MS).toISOString();

/** Default dependencies: real Supabase. Required lazily so tests can inject fakes without any env. */
function defaultDeps() {
  const { supabaseAdmin } = require('../config/supabase');
  return {
    now: () => Date.now(),
    async isPaid(userId) {
      const { getSubscriptionStatus, isProStatus } = require('./subscription');
      return isProStatus(await getSubscriptionStatus(userId));
    },
    async countAiUsage(userId, since) {
      const { count, error } = await supabaseAdmin
        .from('usage_tracking')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', userId)
        .in('feature_type', AI_FEATURE_TYPES)
        .gte('created_at', since);
      if (error) throw new Error(error.message);
      return count || 0;
    },
    async countUsage(userId, types, since) {
      const { count, error } = await supabaseAdmin
        .from('usage_tracking')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', userId)
        .in('feature_type', types)
        .gte('created_at', since);
      if (error) throw new Error(error.message);
      return count || 0;
    },
    /** created_at of the row at position `index` (oldest first) inside the window, or null. */
    async usageAt(userId, types, since, index) {
      const { data, error } = await supabaseAdmin
        .from('usage_tracking')
        .select('created_at')
        .eq('user_id', userId)
        .in('feature_type', types)
        .gte('created_at', since)
        .order('created_at', { ascending: true })
        .range(index, index);
      if (error) throw new Error(error.message);
      return data?.[0]?.created_at || null;
    },
    async recordUsage(userId, featureType, metadata, opts) {
      const { recordUsage } = require('./subscription');
      return recordUsage(userId, featureType, metadata, opts);
    },
    /** Every counted row in the window, oldest first: created_at and metadata (which carries the outcome of an upload attempt). */
    async usageRows(userId, types, since) {
      const { data, error } = await supabaseAdmin
        .from('usage_tracking')
        .select('created_at, metadata')
        .eq('user_id', userId)
        .in('feature_type', types)
        .gte('created_at', since)
        .order('created_at', { ascending: true })
        .limit(USAGE_ROWS_MAX);
      if (error) throw new Error(error.message);
      return data || [];
    },
    /** Marks one usage row (by the id it was written with) as an attempt that produced no note. */
    async releaseUsage(userId, rowId, reason) {
      const { error } = await supabaseAdmin
        .from('usage_tracking')
        .update({ metadata: { via: 'daily_cap', outcome: OUTCOME_RELEASED, reason: String(reason || 'failed').slice(0, 60) } })
        .eq('id', rowId)
        .eq('user_id', userId);
      if (error) throw new Error(error.message);
    },
    async recentMeetings(userId, since) {
      const { data, error } = await supabaseAdmin
        .from('meetings')
        .select('status, duration_seconds')
        .eq('user_id', userId)
        .gte('created_at', since)
        .limit(500);
      if (error) throw new Error(error.message);
      return data || [];
    },
    /** Estimated global LLM spend since `since`: llm_calls rows priced from tokens + per-call estimates for uninstrumented types. */
    async llmSpendUsd(since) {
      const { costOf } = require('../utils/llmUsage');
      let usd = 0;
      for (let page = 0; ; page++) {
        if (page >= LLM_CALLS_MAX_PAGES) return Number.POSITIVE_INFINITY;
        const { data, error } = await supabaseAdmin
          .from('llm_calls')
          .select(process.env.LLM_CALLS_CACHE_COLUMNS === '1' ? 'model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens' : 'model, input_tokens, output_tokens')
          .eq('source', 'live')
          .eq('ok', true)
          .gte('ts', since)
          .order('ts', { ascending: true })
          .range(page * LLM_CALLS_PAGE, (page + 1) * LLM_CALLS_PAGE - 1);
        if (error) throw new Error(error.message);
        for (const r of data || []) usd += costOf(r.model, { input_tokens: r.input_tokens, output_tokens: r.output_tokens, cache_read_input_tokens: r.cache_read_tokens, cache_creation_input_tokens: r.cache_write_tokens }).usd;
        if (!data || data.length < LLM_CALLS_PAGE) break;
      }
      for (const [type, unit] of Object.entries(UNINSTRUMENTED_UNIT_COST_USD)) {
        const { count, error } = await supabaseAdmin
          .from('usage_tracking')
          .select('*', { count: 'exact', head: true })
          .eq('feature_type', type)
          .gte('created_at', since);
        if (error) throw new Error(error.message);
        usd += (count || 0) * unit;
      }
      return usd;
    },
    async getRecording(userId, recordingId) {
      const { data, error } = await supabaseAdmin
        .from('recordings')
        .select('id, status, duration, file_size')
        .eq('id', recordingId)
        .eq('user_id', userId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data || null;
    },
    async recentRecordings(userId, since) {
      const { data, error } = await supabaseAdmin
        .from('recordings')
        .select('duration, status')
        .eq('user_id', userId)
        .gte('created_at', since)
        .in('status', ['processing', 'completed', 'failed'])
        .limit(1000);
      if (error) throw new Error(error.message);
      return data || [];
    }
  };
}

async function safe(label, userId, fn, fallback) {
  try { return await fn(); } catch (e) {
    logger.warn(`free-tier limit lookup failed (${label}); allowing`, { userId, error: e.message });
    return fallback;
  }
}

/**
 * Daily cap on AI generations (summary, quiz, flashcards, chat, mindmap, diagram) per user.
 * `deps`/`window` are injectable for tests.
 */
function aiDailyLimit({ deps, window = sharedAiWindow, env = process.env } = {}) {
  return async (req, res, next) => {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ success: false, error: 'Authentication required' });
    const d = deps || defaultDeps();
    const cfg = getFreeTierConfig(env);
    const now = d.now();
    const base = cfg.aiGenerationsPerDay;

    // Durable layer (atomic, per identity and per address, anonymous sign-ins get a smaller quota). Report mode only counts.
    const durable = await costGuard.admit(req, 'ai_generation', { identityLimit: effectiveLimit(base, true, cfg), env, now });
    if (!durable.allowed) return costGuard.sendDenial(res, durable);

    const used = await safe('ai-usage', userId, () => d.countAiUsage(userId, sinceIso(now)), 0);
    const mem = window.peek(`ai:${userId}`, effectiveLimit(base, true, cfg), now);
    const freeBase = freeLimit('aiGenerationsPerDay', cfg, env); // the allowance when FREE_DAILY_ALLOWANCE is on, else `base`
    const proLimit = effectiveLimit(base, true, cfg);
    let blocked = isOverLimit(used, freeBase) || mem.used >= freeBase;
    let limit = freeBase;
    let paid = false;
    if (blocked && await safe('tier', userId, () => d.isPaid(userId), false)) {
      paid = true;
      limit = proLimit;
      blocked = isOverLimit(used, limit) || !mem.allowed;
    }
    if (blocked) {
      await costGuard.releaseBooking(req, 'ai_generation', { env, now });
      logger.info('AI daily limit reached', { userId, used: Math.max(used, mem.used), limit, paid });
      if (!paid && proLimit > limit && allowanceCovers('aiGenerationsPerDay', env)) {
        // Room opens when the oldest counted use is 24 hours old (in the table and in this process).
        let freeAt = window.freeAt(`ai:${userId}`, limit, now) || 0;
        if (used >= limit && d.usageAt) {
          const at = await safe('ai-reset', userId, () => d.usageAt(userId, AI_FEATURE_TYPES, sinceIso(now), used - limit), null);
          if (at) freeAt = Math.max(freeAt, Date.parse(at) + DAY_MS);
        }
        const wait = freeAt > now ? Math.ceil((freeAt - now) / 1000) : null;
        return limitResponse(res, {
          scope: 'ai_generations', message: upgradeMessage(limit, 'AI actions', wait),
          limit, used: Math.max(used, mem.used), retryAfterSec: wait || 3600, upgrade: { proLimit }
        });
      }
      return limitResponse(res, {
        scope: 'ai_generations',
        message: `You have reached today's limit of ${limit} AI generations. It resets on a rolling 24-hour basis, so please try again later.`,
        limit, used: Math.max(used, mem.used), retryAfterSec: mem.retryAfterSec || 3600
      });
    }
    window.record(`ai:${userId}`, now);
    next();
  };
}

/**
 * Guard for POST /api/recordings/transcribe: daily transcription count, daily audio minutes, and the longest
 * single recording. An already-completed recording is returned from the database at no cost, so it is never limited.
 */
function transcriptionGuard({ deps, window = sharedSttWindow, env = process.env } = {}) {
  return async (req, res, next) => {
    const userId = req.userId;
    const recordingId = req.body && req.body.recording_id;
    if (!userId || !recordingId) return next(); // the route answers 401/400 itself
    const d = deps || defaultDeps();
    const cfg = getFreeTierConfig(env);
    const now = d.now();

    const recording = await safe('recording', userId, () => d.getRecording(userId, recordingId), null);
    if (recording && recording.status === 'completed') return next();

    const paidLimits = (base) => effectiveLimit(base, true, cfg);
    let paid = null;
    const isPaid = async () => (paid === null ? (paid = await safe('tier', userId, () => d.isPaid(userId), false)) : paid);

    // 1. Longest single recording (only known if the row carries a duration).
    const durSec = Number(recording && recording.duration);
    if (Number.isFinite(durSec) && durSec > cfg.maxAudioMinutes * 60) {
      const limit = (await isPaid()) ? paidLimits(cfg.maxAudioMinutes) : cfg.maxAudioMinutes;
      if (durSec > limit * 60) {
        return limitResponse(res, {
          scope: 'audio_length', code: 'AUDIO_TOO_LONG', status: 422,
          message: `This recording is longer than the ${limit}-minute limit for transcription. Please split it into shorter recordings.`,
          limit, used: Math.round(durSec / 60)
        });
      }
    }

    // 2. Daily count and daily audio minutes.
    const rows = await safe('recent-recordings', userId, () => d.recentRecordings(userId, sinceIso(now)), []);
    const usedCount = rows.length;
    const usedMinutes = Math.round(rows.reduce((s, r) => s + (Number(r.duration) || 0), 0) / 60);
    const mem = window.peek(`stt:${userId}`, paidLimits(cfg.transcriptionsPerDay), now);

    const check = (paidUser) => {
      const cLimit = paidUser ? paidLimits(cfg.transcriptionsPerDay) : cfg.transcriptionsPerDay;
      const mLimit = paidUser ? paidLimits(cfg.audioMinutesPerDay) : cfg.audioMinutesPerDay;
      if (isOverLimit(Math.max(usedCount, mem.used), cLimit)) {
        return { scope: 'transcriptions', limit: cLimit, used: Math.max(usedCount, mem.used),
          message: `You have reached today's limit of ${cLimit} voice transcriptions. It resets on a rolling 24-hour basis, so please try again later.` };
      }
      if (isOverLimit(usedMinutes, mLimit)) {
        return { scope: 'audio_minutes', limit: mLimit, used: usedMinutes,
          message: `You have reached today's limit of ${mLimit} minutes of transcribed audio. It resets on a rolling 24-hour basis, so please try again later.` };
      }
      return null;
    };

    let hit = check(false);
    if (hit && (await isPaid())) hit = check(true);
    if (hit) {
      logger.info('Transcription daily limit reached', { userId, scope: hit.scope, used: hit.used, limit: hit.limit });
      return limitResponse(res, { ...hit, retryAfterSec: mem.retryAfterSec || 3600 });
    }
    window.record(`stt:${userId}`, now);
    next();
  };
}

/** "about 5 hours" / "about 20 minutes" for a limit message. */
function waitText(seconds) {
  if (seconds < 3600) { const m = Math.max(1, Math.ceil(seconds / 60)); return `about ${m} minute${m === 1 ? '' : 's'}`; }
  const h = Math.ceil(seconds / 3600);
  return `about ${h} hour${h === 1 ? '' : 's'}`;
}

/** Shared by every per-feature cap: the 429 body for "you used today's allowance". */
function capBlock(scope, message, limit, used, retryAfterSec, upgrade = null) {
  return { scope, message, limit, used, retryAfterSec: retryAfterSec || 3600, ...(upgrade ? { upgrade } : {}) };
}

/** Trailing average daily spend (USD) for the shared limit, cached on the breaker's cache object. null when it cannot be read. */
async function trailingAverageUsd(userId, d, now, cache) {
  const day = costGuard.utcDay(now);
  const b = cache.baseline;
  if (b && b.day === day && now >= b.at && now - b.at < (b.usd === null ? BUDGET_CACHE_MS : BASELINE_CACHE_MS)) return b.usd;
  if (!cache.baselineInflight) {
    cache.baselineInflight = (async () => {
      const usd = await safe('llm-trailing-average', userId, async () => (await (d.ledgerAverageUsd ? d.ledgerAverageUsd(now) : costGuard.ledgerTrailingAverage({ now }))).usd, null);
      cache.baseline = { day, at: now, usd: Number.isFinite(usd) ? usd : null };
    })().finally(() => { cache.baselineInflight = null; });
  }
  await cache.baselineInflight;
  return cache.baseline ? cache.baseline.usd : null;
}

/**
 * Global LLM spend breaker. Returns null when the call may go ahead, else a block descriptor.
 * Spend is an estimate over the last 24 hours (see defaultDeps.llmSpendUsd). Above the alert level the owner is emailed
 * (once a day); above the soft level only paying users continue; above the hard level nobody does.
 *
 * The lookup is shared and cached for a minute: concurrent callers wait for one in-flight query (single flight), and a lookup
 * that fails, or that finds too many rows to read, is remembered as "unknown" for the same minute instead of being retried on
 * every request. Unknown means fail open (never block on a broken backstop) plus an alert; the per-user caps still apply.
 */
async function evaluateLlmBudget(userId, { deps, env = process.env, cache = sharedBudgetCache } = {}) {
  const d = deps || defaultDeps();
  const cfg = getFreeTierConfig(env);
  const now = d.now();
  const ledgerOn = costGuard.ledgerMode(env) === 'enforce';
  if (costGuard.killSwitchOn(env)) {
    return { code: 'TEMPORARILY_PAUSED', scope: 'kill_switch', limit: null, used: null, retryAfterSec: 600,
      message: 'This feature is paused for a short while. Your notes and recordings are safe; please try again later.' };
  }
  if (!cache.has || now - cache.at >= BUDGET_CACHE_MS) {
    if (!cache.inflight) {
      cache.inflight = (async () => {
        let usd;
        if (ledgerOn) {
          // Our own ledger (one small read per minute per machine, no paging). It does not depend on how many calls were made.
          usd = await safe('llm-ledger', userId, async () => (await (d.ledgerUsd ? d.ledgerUsd(now) : costGuard.ledgerToday({ now }))).usd, null);
        } else {
          usd = await safe('llm-spend', userId, () => d.llmSpendUsd(sinceIso(now)), null);
          if (usd !== null && !Number.isFinite(usd)) {
            // Too many calls to total up. Not a verdict either way: alert, and treat as unknown.
            try { require('../utils/failureReporter').reportCounted('llm_budget', 'LLM spend could not be totalled (too many calls in the last 24h)', {}); } catch { /* never block */ }
            usd = null;
          }
        }
        cache.at = now; cache.usd = usd; cache.has = true;
      })().finally(() => { cache.inflight = null; });
    }
    await cache.inflight;
  }
  const usd = cache.usd;
  if (usd === null || usd === undefined) {
    // Unknown spend. Report/old behaviour: fail open (the per-user caps still apply). Ledger enforce mode: the paid LLM call is refused.
    if (ledgerOn) {
      return { code: 'BUDGET_UNAVAILABLE', scope: 'global_llm_budget', status: 503, limit: null, used: null, retryAfterSec: 60,
        message: 'This feature is temporarily unavailable. Your notes and recordings are safe; please try again in a minute.' };
    }
    return null;
  }
  // Account-wide cap: the provider's account spend is not readable through its API for this organisation, so the owner states the
  // account's daily ceiling and a standing estimate of what the other products use; this product's hard level shrinks to fit.
  const accountCap = Number(env.ACCOUNT_DAILY_BUDGET_USD);
  const others = Number(env.ACCOUNT_OTHER_PRODUCTS_USD) || 0;
  const accountRoom = Number.isFinite(accountCap) && accountCap > 0 ? Math.max(0, accountCap - others) : Infinity;
  // The shared limit follows usage: each level is the configured value or a multiple of the trailing 7-day average daily spend,
  // whichever is higher, up to a ceiling (costGuard.followingLimits). It can only raise a level. Unknown average = configured values.
  const floors = { alert: cfg.llmBudgetAlertUsd, soft: cfg.llmBudgetSoftUsd, hard: cfg.llmBudgetHardUsd };
  const lim = usd >= floors.alert ? costGuard.followingLimits(floors, await trailingAverageUsd(userId, d, now, cache), env) : floors;
  const hard = Math.min(lim.hard, accountRoom);
  const soft = Math.min(lim.soft, hard);
  if (usd >= lim.alert) {
    try { require('../utils/failureReporter').reportCounted('llm_budget', 'LLM spend over the daily alert level (last 24h)', { usd: usd.toFixed(2), alert: String(lim.alert), soft: String(soft), hard: String(hard) }); } catch { /* never block */ }
  }
  let blocked = usd >= hard;
  if (!blocked && usd >= soft) blocked = !(await safe('tier', userId, () => d.isPaid(userId), false));
  if (!blocked) return null;
  logger.warn('Global LLM daily budget reached', { userId, usd: usd.toFixed(2) });
  return { code: 'GLOBAL_DAILY_BUDGET_REACHED', scope: 'global_llm_budget', limit: null, used: null, retryAfterSec: 3600,
    message: 'ScribeAI has reached its daily limit for AI features. Your notes and recordings are safe; please try again later today or tomorrow.' };
}

/**
 * One feature's per-user daily cap. Returns null when allowed (the attempt is recorded in the in-process window and, for
 * record:true features, in usage_tracking), else a block descriptor. Attempts count, so a failing request cannot be retried
 * in a loop to burn money. Paid users get the 5x multiplier.
 */
async function evaluateFeatureCap(feature, userId, opts = {}) {
  return (await admitFeatureCap(feature, userId, opts)).block;
}

/**
 * The check behind evaluateFeatureCap. Returns { block, slot }: `block` as above; `slot` only for an admitted attempt of a
 * feature the free daily allowance counts by result (new sources): slot.giveBack(reason) takes the attempt out of the allowance
 * count when it ends without a note. It stays in the abuse-cap count either way.
 *
 * Two counts while the allowance is on (it is one count, exactly as before, when the switch is off):
 *   - attempts: every usage row and every hit in the in-process window. Compared with the abuse cap (free) or the paid limit.
 *   - results: the same rows and hits minus the ones given back. Compared with the allowance.
 * An attempt still in flight counts as a result until it is known to have failed, so a burst cannot get past the allowance.
 */
async function admitFeatureCap(feature, userId, { deps, window, env = process.env } = {}) {
  const spec = FEATURE_CAPS[feature];
  if (!spec) throw new Error(`unknown capped feature: ${feature}`);
  const d = deps || defaultDeps();
  const cfg = getFreeTierConfig(env);
  const now = d.now();
  const abuseLimit = cfg[spec.limitKey];
  const base = freeLimit(spec.limitKey, cfg, env); // non-paying limit: the allowance when FREE_DAILY_ALLOWANCE is on and covers this cap
  // Pro users: an explicit Pro number where the feature has one (podcast 10, infographic 15), else the paid multiplier (of the abuse cap, never of the allowance).
  const proLimit = spec.proLimitKey ? cfg[spec.proLimitKey] : effectiveLimit(abuseLimit, true, cfg);
  const win = window || featureWindow(feature);
  const key = `${feature}:${userId}`;
  // Count by result only where the allowance really is the lower number, and only for a cap whose rows this middleware writes.
  const byResult = spec.record && base < abuseLimit && allowanceCovers(spec.limitKey, env) && typeof d.usageRows === 'function';
  const okKey = `${feature}:ok:${userId}`;

  let used; // attempts in the table
  let okRows = null; // rows that still hold an allowance slot (byResult only)
  if (byResult) {
    const rows = await safe(`${feature}-usage`, userId, () => d.usageRows(userId, spec.types, sinceIso(now)), []);
    used = rows.length;
    okRows = rows.filter((r) => !isReleasedAttempt(r));
  } else {
    used = await safe(`${feature}-usage`, userId, () => d.countUsage(userId, spec.types, sinceIso(now)), 0);
  }
  const mem = win.peek(key, Math.max(abuseLimit, proLimit), now);
  const okUsed = byResult ? okRows.length : used;
  const okMemUsed = byResult ? win.peek(okKey, base, now).used : mem.used;

  // `hit` = the count that stopped a non-paying user: the allowance (results) first, else the abuse cap (attempts).
  let hit = null;
  if (isOverLimit(okUsed, base) || okMemUsed >= base) hit = { limit: base, used: okUsed, memUsed: okMemUsed, memKey: byResult ? okKey : key, allowance: true };
  else if (byResult && (isOverLimit(used, abuseLimit) || mem.used >= abuseLimit)) hit = { limit: abuseLimit, used, memUsed: mem.used, memKey: key, allowance: false };
  let paid = false;
  if (hit && await safe('tier', userId, () => d.isPaid(userId), false)) {
    paid = true;
    hit = isOverLimit(used, proLimit) || mem.used >= proLimit ? { limit: proLimit, used, memUsed: mem.used, memKey: key, allowance: false } : null;
  }
  if (hit) {
    const { limit } = hit;
    const shown = Math.max(hit.used, hit.memUsed);
    logger.info('Feature daily limit reached', { userId, feature, used: shown, limit, paid, attempts: Math.max(used, mem.used) });
    // Room opens when enough of the oldest uses are 24 hours old, in the table and in this process.
    let freeAt = win.freeAt(hit.memKey, limit, now) || 0;
    if (hit.used >= limit) {
      const at = byResult && hit.allowance
        ? (okRows[hit.used - limit] || {}).created_at || null
        : d.usageAt ? await safe(`${feature}-reset`, userId, () => d.usageAt(userId, spec.types, sinceIso(now), hit.used - limit), null) : null;
      if (at) freeAt = Math.max(freeAt, Date.parse(at) + DAY_MS);
    }
    const retryAfterSec = freeAt > now ? Math.ceil((freeAt - now) / 1000) : null;
    if (!paid && hit.allowance && proLimit > limit && allowanceCovers(spec.limitKey, env)) {
      return { block: capBlock(feature, upgradeMessage(limit, spec.freeLabel || spec.label, retryAfterSec), limit, shown, retryAfterSec, { proLimit }), slot: null };
    }
    const when = retryAfterSec ? `You can try again in ${waitText(retryAfterSec)}.` : 'It resets on a rolling 24-hour basis, so please try again later.';
    return { block: capBlock(feature, `You have reached today's limit of ${limit} ${spec.label}. ${when}`, limit, shown, retryAfterSec), slot: null };
  }
  win.record(key, now);
  if (!byResult) {
    if (spec.record) await safe(`${feature}-record`, userId, () => d.recordUsage(userId, spec.types[0], { via: 'daily_cap' }), null);
    return { block: null, slot: null };
  }
  win.record(okKey, now);
  const rowId = randomUUID();
  const written = await safe(`${feature}-record`, userId, () => d.recordUsage(userId, spec.types[0], { via: 'daily_cap' }, { id: rowId }), null);
  return { block: null, slot: sourceSlot({ d, win, okKey, at: now, userId, feature, rowId: written === false ? null : rowId }) };
}

/**
 * The allowance slot one admitted attempt holds. giveBack(reason) is called when the attempt is known to have produced no note:
 * the hit leaves the in-process results window and the usage row is marked released, so neither is counted against the allowance
 * any more. Both stay in the attempt counts (abuse cap). Safe to call more than once; never throws. If the row cannot be marked,
 * the slot stays used in the table (the behaviour before this existed) and it is logged.
 */
function sourceSlot({ d, win, okKey, at, userId, feature, rowId }) {
  let released = false;
  return {
    get released() { return released; },
    async giveBack(reason) {
      if (released) return;
      released = true;
      win.remove(okKey, at);
      logger.info('Allowance slot given back', { userId, feature, reason: String(reason) });
      if (!rowId || typeof d.releaseUsage !== 'function') return;
      try { await d.releaseUsage(userId, rowId, reason); } catch (e) {
        logger.warn('Allowance slot could not be given back in the table', { userId, feature, error: e.message });
      }
    }
  };
}

/**
 * Gives the slot back when the response shows that the request ended without a note: any 4xx/5xx answer (a refused link, a file
 * that could not be read, a transcript that could not be fetched, a failure after the paid work), or a held connection that was
 * cut after a failure (utils/holdOpen.js sets res.locals.outcome). Kept: a 2xx answer, "still writing the transcript" (the route
 * settles that one itself), and a connection the client dropped before the server knew the outcome.
 */
function releaseSlotOnFailure(res, slot) {
  if (!slot || typeof res.once !== 'function') return;
  res.once('close', () => {
    const outcome = res.locals && res.locals.outcome;
    if (outcome === 'pending') return;
    if (outcome === 'client_error' || outcome === 'server_error') return void slot.giveBack(outcome);
    if (res.writableFinished && res.statusCode >= 400) void slot.giveBack(`http_${res.statusCode}`);
  });
}

function sendBlock(res, block, defaultCode = 'DAILY_LIMIT_REACHED') {
  return limitResponse(res, { scope: block.scope, message: block.message, code: block.code || defaultCode, status: block.status || 429, limit: block.limit, used: block.used, retryAfterSec: block.retryAfterSec, upgrade: block.upgrade || null });
}

/** Middleware: global LLM budget only. `cache` is injectable for tests. */
function llmSpendBreaker({ deps, env = process.env, cache } = {}) {
  return async (req, res, next) => {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ success: false, error: 'Authentication required' });
    const block = await evaluateLlmBudget(userId, { deps, env, cache });
    if (block) return sendBlock(res, block);
    next();
  };
}

/**
 * Middleware: daily cap for `feature` (a key of FEATURE_CAPS). LLM features also pass through the global breaker first,
 * so a tripped breaker does not use up a user's own allowance.
 */
function featureDailyCap(feature, { deps, window, env = process.env, cache } = {}) {
  if (!FEATURE_CAPS[feature]) throw new Error(`unknown capped feature: ${feature}`);
  return async (req, res, next) => {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ success: false, error: 'Authentication required' });
    if (FEATURE_CAPS[feature].llm) {
      const budget = await evaluateLlmBudget(userId, { deps, env, cache });
      if (budget) return sendBlock(res, budget);
    }
    // Durable layer: an atomic booking per identity and per address, a per-feature and a global dollar booking, the kill switch.
    // LLM features fail closed (enforce mode) when the store cannot be asked; text-to-speech fails open.
    const spec = FEATURE_CAPS[feature];
    const cfg = getFreeTierConfig(env);
    const identityLimit = spec.proLimitKey ? cfg[spec.proLimitKey] : effectiveLimit(cfg[spec.limitKey], true, cfg);
    const durable = await costGuard.admit(req, feature, { identityLimit, failClosed: !!spec.llm, spends: !!spec.llm, env, now: deps ? deps.now() : Date.now() });
    if (!durable.allowed) return costGuard.sendDenial(res, durable);
    const { block, slot } = await admitFeatureCap(feature, userId, { deps, window, env });
    if (block) { await costGuard.releaseBooking(req, feature, { env, now: deps ? deps.now() : Date.now() }); return sendBlock(res, block); }
    // Free daily allowance, new sources: the route (or the response status) gives the slot back if no note comes out of this.
    if (slot) { req.sourceSlot = slot; releaseSlotOnFailure(res, slot); }
    next();
  };
}

/** Same check as featureDailyCap for code that is not an Express middleware. Sends the 429 and returns false when blocked. */
async function admitFeature(feature, req, res, opts = {}) {
  let allowed = false;
  await featureDailyCap(feature, opts)(req, res, () => { allowed = true; });
  return allowed;
}

/**
 * Background formatting after note creation is not a request, so it cannot answer 429: it is simply skipped when the user is
 * over the formatting cap or the global budget is tripped (the note is saved unformatted and can be formatted manually later).
 */
async function admitAutoFormatting(userId, { deps, window, env = process.env, cache } = {}) {
  try {
    if (await evaluateLlmBudget(userId, { deps, env, cache })) return false;
    return (await evaluateFeatureCap('formatting', userId, { deps, window, env })) === null;
  } catch (e) {
    logger.warn('auto-format cap check failed; allowing', { userId, error: e.message });
    return true;
  }
}

/**
 * Guard for POST /api/meetings (Recall.ai bot): meeting sessions per day and meeting hours per day. Finished meetings count
 * their real length, meetings of unknown length count `meetingAssumedHours`. Failed and cancelled meetings are not counted.
 */
function meetingBotGuard({ deps, window = featureWindow('meeting'), env = process.env } = {}) {
  return async (req, res, next) => {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ success: false, error: 'Authentication required' });
    const d = deps || defaultDeps();
    const cfg = getFreeTierConfig(env);
    const now = d.now();
    // Durable layer: sessions per identity and per address, the day's dollar bookings, and a monthly cap on hours per person (the
    // bot costs about $0.50 per hour; the daily numbers alone allow 10 hours a day, about 300 hours a month, for one account).
    const monthlyHours = positiveNumberEnv(env.PRO_MEETING_HOURS_PER_MONTH, 100);
    const monthly = { limit: Math.round(monthlyHours * 1000), amount: Math.round(cfg.meetingAssumedHours * 1000) };
    const durable = await costGuard.admit(req, 'meeting_bot', { identityLimit: cfg.meetingSessionsPerDayPro, failClosed: true, spends: true, env, monthly, now });
    if (!durable.allowed) return costGuard.sendDenial(res, durable);
    const rows = await safe('meetings', userId, () => d.recentMeetings(userId, sinceIso(now)), []);
    const live = rows.filter((r) => !['failed', 'cancelled'].includes(String(r.status)));
    const sessions = live.length;
    const hours = live.reduce((s, r) => s + (Number(r.duration_seconds) > 0 ? Number(r.duration_seconds) / 3600 : cfg.meetingAssumedHours), 0);
    const key = `meeting:${userId}`;
    const mem = window.peek(key, Math.max(cfg.meetingSessionsPerDay, cfg.meetingSessionsPerDayPro), now);

    const check = (paidUser) => {
      const sLimit = paidUser ? cfg.meetingSessionsPerDayPro : cfg.meetingSessionsPerDay;
      const hLimit = paidUser ? cfg.meetingHoursPerDayPro : cfg.meetingHoursPerDay;
      if (isOverLimit(Math.max(sessions, mem.used), sLimit)) {
        return capBlock('meeting_sessions', `You have reached today's limit of ${sLimit} meeting-bot sessions. It resets on a rolling 24-hour basis, so please try again later.`, sLimit, Math.max(sessions, mem.used), mem.retryAfterSec);
      }
      if (hours >= hLimit) {
        return capBlock('meeting_hours', `You have reached today's limit of ${hLimit} hours of meeting-bot recording. It resets on a rolling 24-hour basis, so please try again later.`, hLimit, Math.round(hours * 10) / 10, mem.retryAfterSec);
      }
      return null;
    };
    let hit = check(false);
    if (hit && await safe('tier', userId, () => d.isPaid(userId), false)) hit = check(true);
    if (hit) {
      await costGuard.releaseBooking(req, 'meeting_bot', { env, monthly, now });
      logger.info('Meeting bot daily limit reached', { userId, scope: hit.scope, used: hit.used, limit: hit.limit });
      return sendBlock(res, hit);
    }
    window.record(key, now);
    next();
  };
}

module.exports = {
  waitText,
  SlidingWindow, aiDailyLimit, transcriptionGuard, defaultDeps,
  featureDailyCap, admitFeature, admitAutoFormatting, meetingBotGuard, llmSpendBreaker,
  evaluateFeatureCap, admitFeatureCap, evaluateLlmBudget, sendBlock, capBlock,
  _resetBudgetCacheForTests() { sharedBudgetCache.has = false; sharedBudgetCache.at = 0; sharedBudgetCache.usd = 0; sharedBudgetCache.inflight = null; sharedBudgetCache.baseline = null; sharedBudgetCache.baselineInflight = null; }
};
