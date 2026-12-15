'use strict';
/**
 * Transcript credit watch: tells the owner before the Supadata credits run out. Every YouTube note costs at least one, and
 * when they are gone no YouTube video can be added. Asks the vendor for the balance (GET /v1/me) every hour and
 * reports under one flow per case, so each can be mailed or paged on its own:
 *   transcript_credits_low         70% of the billing cycle's credits are used (TRANSCRIPT_CREDIT_WARN_PERCENT)
 *   transcript_credits_critical    90% are used (TRANSCRIPT_CREDIT_CRITICAL_PERCENT); replaces the first one from there on
 *   transcript_credits_unreadable  no readable balance for 3 hours (TRANSCRIPT_CREDIT_UNREADABLE_HOURS)
 *   transcript_credits_exhausted   the vendor refused a live request for lack of credits, confirmed by the balance, or because
 *                                  the plan payment failed (reportCreditRefusal, at once)
 * The plan size is always the vendor's own `maxCredits`. First lines are fixed texts without numbers; the numbers are in the context.
 *
 * The first three are sent about once a day while they last. Two machines serve the app and each deploy restarts them, so the
 * day's report is claimed in public.cost_counters (key alert:<flow>, limit 1); if that cannot be asked the report goes out anyway.
 * A level is armed again once the used share falls well below it (new cycle, bigger plan). Small drops do not count: the vendor
 * charges a long job up front and corrects it afterwards.
 * TRANSCRIPT_CREDIT_WATCH_DISABLED=1 turns the hourly check off.
 */
const { logger } = require('../utils/logger');
const { reportFailure, reportCounted, heartbeat } = require('../utils/failureReporter');

const MIN = 60_000;
const HOUR = 60 * MIN;
const CFG = { intervalMs: HOUR, firstPassMs: 4 * MIN, repeatMs: 24 * HOUR, rearmShare: 0.8, refusalWindowMs: HOUR, confirmMs: MIN };
const FLOWS = { low: 'transcript_credits_low', critical: 'transcript_credits_critical', unreadable: 'transcript_credits_unreadable', exhausted: 'transcript_credits_exhausted' };
const MESSAGES = {
  low: 'Supadata transcript credits are running low for this billing cycle',
  critical: 'Supadata transcript credits are almost gone for this billing cycle',
  unreadable: 'Supadata credit balance cannot be read',
  exhausted: 'Supadata refused a YouTube transcript: the credit quota is used up',
  unpaid: 'Supadata refused a YouTube transcript: the last plan payment failed',
};

const within = (v, max, dflt) => (Number(v) > 0 && Number(v) <= max ? Number(v) : dflt);
const settings = (env = process.env) => ({
  low: within(env.TRANSCRIPT_CREDIT_WARN_PERCENT, 100, 70),
  critical: within(env.TRANSCRIPT_CREDIT_CRITICAL_PERCENT, 100, 90),
  unreadableMs: within(env.TRANSCRIPT_CREDIT_UNREADABLE_HOURS, 168, 3) * HOUR,
});

const told = new Map(); // case -> when it was last reported (by this machine, or found already reported by the other)
let unreadableSince = null;

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const claimKey = (name) => `alert:${FLOWS[name]}`;

/** True when this machine is the one to report `name` now. */
async function claim(name, store, now) {
  if (told.has(name) && now - told.get(name) < CFG.repeatMs) return false;
  told.set(name, now);
  try {
    const res = await store.take(utcDay(now), [claimKey(name)], [1], [1]);
    return res.ok || res.reason !== 'limit';
  } catch (e) {
    logger.warn('Transcript credit watch could not claim the report, sending it anyway', { error: e.message });
    return true;
  }
}

async function rearm(name, store, now) {
  if (!told.delete(name)) return;
  await store.release(utcDay(now), [claimKey(name)], [1]).catch((e) => logger.warn('Transcript credit watch could not clear the claim', { error: e.message }));
}

/** One pass. Returns { used, max, percent, reported } or null when the balance could not be read (no heartbeat then). */
async function checkTranscriptCredits({ supadata, store = require('./costGuard').getStore(), env = process.env, now = Date.now(), report = reportFailure, beat = heartbeat } = {}) {
  const cfg = settings(env);
  let balance; let problem = null;
  try {
    balance = await supadata.balance();
    if (!(balance.max > 0) || !(balance.used >= 0)) problem = 'bad-response';
  } catch (e) { problem = String(e.code || e.name || 'unknown'); }

  if (problem) {
    unreadableSince ??= now;
    logger.warn('Supadata credit balance could not be read', { code: problem });
    if (now - unreadableSince >= cfg.unreadableMs && await claim('unreadable', store, now)) {
      void report(FLOWS.unreadable, new Error(MESSAGES.unreadable), { code: problem, unreadable_hours: String(Math.round((now - unreadableSince) / HOUR)), effect: 'nobody is warned if the credits run out' });
    }
    return null;
  }
  unreadableSince = null;

  const { used, max, plan } = balance;
  const percent = (used / max) * 100;
  for (const name of ['low', 'critical']) if (percent < cfg[name] * CFG.rearmShare) await rearm(name, store, now);

  const level = percent >= cfg.critical ? 'critical' : percent >= cfg.low ? 'low' : null;
  let reported = null;
  if (level && await claim(level, store, now)) {
    reported = level;
    logger.warn('Supadata transcript credits', { level, used, max, plan });
    void report(FLOWS[level], new Error(MESSAGES[level]), {
      used: String(used), max: String(max), left: String(Math.max(0, max - used)), used_percent: String(Math.floor(percent)), level_percent: String(cfg[level]), plan: String(plan || 'unknown'),
      effect: 'at zero no YouTube video can be added; upgrade the plan or turn on Auto Recharge in the Supadata dashboard',
    });
  }
  void beat('transcript-credit-watch');
  return { used, max, percent, reported };
}

/**
 * The vendor answers 'limit-exceeded' (HTTP 429) both for too many requests and for a used-up monthly allowance
 * (https://docs.supadata.ai/errors/limit-exceeded). So the balance is read at that moment and "used up" is said only when it
 * shows no credits left. A burst of refusals shares one reading (CFG.confirmMs). If the balance cannot be read, the vendor's
 * own marker on the answer decides (upgradeUrl / "Plan usage limit", documented as never present on a rate limit): it is
 * better to report then than to stay quiet while the main feature is down.
 */
let reading = null; // { at, promise } of the last balance read for a refusal
function readForRefusal(supadata, now) {
  if (!reading || now - reading.at >= CFG.confirmMs) {
    reading = { at: now, promise: supadata.balance().then((b) => (b.max > 0 && b.used >= 0 ? b : null), () => null) };
  }
  return reading.promise;
}

const pending = new Set();
const track = (p) => { pending.add(p); p.finally(() => pending.delete(p)); return p; };

/**
 * A live request failed. When the reason is used-up credits (confirmed as above) or an unpaid plan (which the vendor answers
 * instead once the free allowance is gone), reports it under transcript_credits_exhausted, at most once an hour per machine
 * with the number refused since in the next report. Any other failure is left to the caller. Never throws or rejects; callers
 * do not wait for it. Resolves true when it was a credit refusal.
 */
function reportCreditRefusal(error, request, supadata, now = Date.now()) {
  const unpaid = error?.code === 'payment-failed';
  if (!unpaid && error?.code !== 'limit-exceeded') return Promise.resolve(false);
  const send = (message, ctx) => {
    logger.error('Supadata refused a request: no credits', { request, code: error.code, ...ctx });
    reportCounted(FLOWS.exhausted, message, { code: error.code, request, ...ctx, effect: 'YouTube videos cannot be added until this is fixed in the Supadata dashboard' }, CFG.refusalWindowMs);
    return true;
  };
  if (unpaid) return Promise.resolve(send(MESSAGES.unpaid, {}));
  const bodySays = !!error.creditsUsedUp;
  if (!supadata?.balance) return Promise.resolve(bodySays && send(MESSAGES.exhausted, { balance: 'not asked', basis: 'vendor answer' }));
  return track(readForRefusal(supadata, now).then((b) => {
    if (!b) return bodySays && send(MESSAGES.exhausted, { balance: 'unreadable', basis: 'vendor answer' });
    if (b.used >= b.max) return send(MESSAGES.exhausted, { used: String(b.used), max: String(b.max), basis: 'balance' });
    logger.warn('Supadata limit-exceeded while credits are left: a rate limit, or a request larger than what is left', { request, used: b.used, max: b.max, bodySaysUsedUp: bodySays });
    return false;
  }).catch(() => false));
}

let timer = null;
function startTranscriptCreditWatch(env = process.env) {
  if (timer || !env.SUPADATA_API_KEY || env.TRANSCRIPT_CREDIT_WATCH_DISABLED === '1' || env.NODE_ENV === 'test' || env.NODE_ENV === 'development' || env.NODE_TEST_CONTEXT) return false;
  const supadata = require('./supadataClient').createSupadataClient({ apiKey: env.SUPADATA_API_KEY });
  const run = () => { checkTranscriptCredits({ supadata, env }).catch((e) => logger.error('Transcript credit watch threw', { error: e.message })); };
  setTimeout(run, CFG.firstPassMs).unref();
  timer = setInterval(run, CFG.intervalMs);
  timer.unref();
  return true;
}

function _resetForTests() { told.clear(); unreadableSince = null; reading = null; }
const _settled = () => Promise.all([...pending]);

module.exports = { checkTranscriptCredits, reportCreditRefusal, startTranscriptCreditWatch, FLOWS, MESSAGES, CFG, _resetForTests, _settled };
