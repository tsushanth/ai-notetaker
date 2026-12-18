'use strict';
/**
 * Signals: things that are fine once and a problem when they keep happening (a Haiku call that fell back to the default model,
 * an AI result that failed a sanity check, a rejected Stripe webhook).
 *
 * Each signal does up to three things:
 *   count()  adds one to a daily counter in public.cost_counters under the key `sig:<name>:<part>:<part>` (the table and its
 *            atomic add already exist for the spend guard; GET /api/admin/cost?prefix=sig: and the daily summary read them).
 *            Query: select key, n from cost_counters where day = current_date and key like 'sig:%' order by n desc;
 *   reportCounted()  (utils/failureReporter) emails the first event of a class at once, then stays quiet for 24 hours.
 *   burst()  emails again when `threshold` events of one signal arrive within `windowMs`, at most once per `cooldownMs`, with
 *            a breakdown of what they were. This is what makes a sustained run loud after the first email has gone out.
 *            The run is reported under its own flow name (`flow`, e.g. haiku_fallback_sustained), apart from the single event,
 *            so the failure reporter can page for "it keeps happening" and only mail "it happened once".
 *
 * Counters hold names and numbers only: never user content, never user ids. Counting never throws and never delays a request.
 * Burst counts are per process (two machines serve the app), like reportCounted's.
 */
const { logger } = require('../utils/logger');
const { reportCounted, reportFailure } = require('../utils/failureReporter');

const HOUR = 3600_000;
const NO_LIMIT = 1_000_000_000_000;
const MAX_KEYS_PER_CALL = 12; // cost_take refuses more
const clean = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'unknown';
const keyOf = (name, parts = []) => ['sig', clean(name), ...parts.map(clean)].join(':').slice(0, 120);
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

const state = { pending: new Map(), timer: null, flushing: null, warned: false, bursts: new Map() };

/** Adds one to today's counter for this signal. Buffered; written within about ten seconds. */
function count(name, parts = [], { now = Date.now() } = {}) {
  try {
    const k = `${utcDay(now)}|${keyOf(name, parts)}`;
    state.pending.set(k, (state.pending.get(k) || 0) + 1);
    if (state.pending.size > 500) state.pending.delete(state.pending.keys().next().value); // never grow without bound
    if (!state.timer) { state.timer = setTimeout(() => { state.timer = null; void flush(); }, 10_000); state.timer.unref?.(); }
  } catch { /* counting must never break a request */ }
}

/** Writes the buffered counts. A failed write keeps them for the next flush. `store` defaults to the spend guard's store. */
function flush({ store } = {}) {
  if (state.flushing) return state.flushing;
  const entries = [...state.pending.entries()]; state.pending = new Map();
  if (!entries.length) return Promise.resolve();
  state.flushing = (async () => {
    const byDay = new Map();
    for (const [k, n] of entries) { const [day, key] = k.split('|'); (byDay.get(day) || byDay.set(day, []).get(day)).push([key, n]); }
    for (const [day, list] of byDay) {
      for (let i = 0; i < list.length; i += MAX_KEYS_PER_CALL) {
        const chunk = list.slice(i, i + MAX_KEYS_PER_CALL);
        try {
          const s = store || require('./costGuard').getStore();
          await s.take(day, chunk.map(([key]) => key), chunk.map(() => NO_LIMIT), chunk.map(([, n]) => n));
        } catch (e) {
          if (!state.warned) { state.warned = true; logger.warn('signal counters unavailable; keeping counts for retry', { error: e.message }); }
          for (const [key, n] of chunk) { const k = `${day}|${key}`; state.pending.set(k, (state.pending.get(k) || 0) + n); }
        }
      }
    }
  })().finally(() => { state.flushing = null; });
  return state.flushing;
}

/**
 * Records one event of `name` and reports when `threshold` of them fell inside `windowMs` (then not again for `cooldownMs`).
 * `detail` is a short fixed label ("formatting/http-400"); the report carries the count and the labels with their counts.
 * `message(topDetail)` must return a fixed string per class. `flow` is the flow name of the report (default: `name`); the
 * events are still counted together under `name`. Returns true when a report was sent.
 */
function burst(name, detail, { threshold = 3, windowMs = HOUR, cooldownMs = HOUR, message, context = {}, now = Date.now(), report = reportFailure, flow = name } = {}) {
  try {
    const b = state.bursts.get(name) || { events: [], reportedAt: null };
    b.events.push({ t: now, detail: String(detail) });
    b.events = b.events.filter((e) => now - e.t < windowMs).slice(-200);
    state.bursts.set(name, b);
    if (b.events.length < threshold || (b.reportedAt !== null && now - b.reportedAt < cooldownMs)) return false;
    b.reportedAt = now;
    const tally = {};
    for (const e of b.events) tally[e.detail] = (tally[e.detail] || 0) + 1;
    const top = Object.entries(tally).sort((x, y) => y[1] - x[1]);
    void report(flow, new Error(message ? message(top[0][0]) : `${name}: repeated`), {
      ...context, count: String(b.events.length), window_min: String(Math.round(windowMs / 60_000)), breakdown: top.slice(0, 8).map(([k, n]) => `${k}=${n}`).join(' '),
    });
    return true;
  } catch { return false; }
}

/**
 * Flow names of the "it keeps happening" reports (3 within an hour). The failure reporter Worker pages on exactly these names
 * (app-failure-reporter worker/wrangler.toml, STATE_RULES and PAGE_RULES): renaming one here silently stops its page.
 * The single-event reports keep the plain names (haiku_fallback, formatting_failed) and are mailed, never paged.
 */
const SUSTAINED_FLOWS = { haikuFallback: 'haiku_fallback_sustained', formattingFailed: 'formatting_failed_sustained' };

const HAIKU_REASONS = {
  'http-400': 'the API rejected the request parameters: every request of this feature now runs on the default model at about 20 times the cost. Set HAIKU_FEATURES=none (or drop the feature from the list) until the request is fixed.',
  'http-401': 'the API key was refused',
  'http-403': 'the API key may not use this model',
  'http-404': 'the model name is not known to the API',
  'http-429': 'rate limited',
  'http-529': 'the provider is overloaded',
  refusal: 'the model declined the request',
  'no-text': 'the reply had no text (the whole budget may have gone to thinking)',
};

/**
 * A feature that runs on Haiku 5.5 (utils/cheapModel.js) answered from the default model instead. Never pass content.
 * `model` is set for the one use that asks another model first (parts of a long note).
 */
function haikuFallback({ feature, reason, model }, opts = {}) {
  const name = model || 'Haiku 5.5';
  const meaning = (model && reason === 'http-400' ? 'the API rejected the request parameters: every request of this kind now runs on the default model' : HAIKU_REASONS[reason]) || (/^http-5/.test(String(reason)) ? 'the provider failed' : 'see the reason');
  logger.warn(`${name} call fell back to the default model`, { feature, reason });
  count('haiku_fallback', [feature, reason], opts);
  // The reason is part of the message, so a new reason for a feature is emailed at once instead of hiding behind an earlier one.
  (opts.reportCounted || reportCounted)('haiku_fallback', `${name} fell back to the default model (${feature}, ${reason})`, { feature, reason, meaning });
  return burst('haiku_fallback', `${feature}/${reason}`, {
    ...opts,
    flow: SUSTAINED_FLOWS.haikuFallback,
    context: { meaning },
    message: (top) => `${name} keeps falling back to the default model (most: ${top})`,
  });
}

/** An AI result failed a cheap check before it was stored or shown. `code` is a fixed word (empty, refusal, too_short, unusable, partial). */
function outputSanity(feature, code, context = {}, opts = {}) {
  logger.warn('AI output failed a sanity check', { feature, code, ...context });
  count('output_sanity', [feature, code], opts);
  const ctx = Object.fromEntries(Object.entries(context).map(([k, v]) => [k, String(v)]));
  (opts.reportCounted || reportCounted)('output_sanity', `AI output failed a sanity check (${feature}: ${code})`, { feature, code, ...ctx });
  return burst('output_sanity', `${feature}/${code}`, { ...opts, message: (top) => `AI output keeps failing sanity checks (most: ${top})` });
}

function _resetForTests() {
  if (state.timer) clearTimeout(state.timer);
  state.pending = new Map(); state.timer = null; state.flushing = null; state.warned = false; state.bursts = new Map();
}

/** Note formatting failed on both models and the basic format was used. `cause` is a fixed word ("http-400", an error name). Never pass content. */
function formattingFailed({ cause, sourceType }, opts = {}) {
  count('formatting_failed', [cause], opts);
  (opts.reportCounted || reportCounted)('formatting_failed', `Note formatting failed, basic format used (${cause})`, { cause, source_type: String(sourceType) });
  return burst('formatting_failed', cause, { ...opts, flow: SUSTAINED_FLOWS.formattingFailed, message: (top) => `Note formatting keeps failing, basic format used (most: ${top})` });
}

module.exports = { count, flush, burst, haikuFallback, formattingFailed, outputSanity, keyOf, HAIKU_REASONS, SUSTAINED_FLOWS, _resetForTests, _state: state };
