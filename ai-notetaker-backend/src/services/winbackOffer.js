'use strict';
/**
 * Win-back offer: Google Play's developer-determined offer "winback14" on scribe_ai_monthly and scribe_ai_yearly (14 days
 * free, then the normal price, card required, renews unless cancelled). Google Play returns that offer to every app that
 * asks, but it is offered only when GET /api/offers/winback answers eligible: true. Scored here, on request: no job.
 *
 * Tag rule (owner decisions D1-D8, 2026-12-18, ScribeAI):
 *   frequency   active on 3 or more distinct UTC days in the last 28 days (any app event or a note created)
 *   depth       10 or more notes in the last 28 days, OR saw the Pro paywall (paywall_viewed) in the last 28 days
 *   experience  at most 1 processing_error in the last 28 days
 * Never offered to: anyone who pays or ever paid or had a trial (a subscriptions row or a Play purchase), our own accounts
 * (ADMIN_EMAILS), accounts younger than 7 days, anyone who already took the offer, or anyone first shown it more than 30
 * days ago (once per account). At most 10 accounts are shown it for the first time per UTC day.
 * Holdout (D7): 25% of tagged accounts, by a hash of the account id, get a grant row with arm 'holdout' and an offer_events
 * 'holdout' row, but eligible: false, so the natural purchase rate can be compared later.
 * Usage and errors only (D8): no rating or check-in answer is read.
 *
 * Switch: WINBACK_OFFER=off turns it off for everyone (default on). Without the tables (scripts/winback-offer-2026-12-18.sql)
 * nobody is eligible.
 */
const { createHash } = require('node:crypto');
const { createClient } = require('@supabase/supabase-js');
const { logger } = require('../utils/logger');

const WINBACK_TAG = 'winback14';
const WINBACK_OFFER_ID = 'winback14';
const HOLDOUT_PERCENT = 25;
const MIN_ACTIVE_DAYS = 3;
const MIN_NOTES = 10;
const MAX_ERRORS = 1;
const MIN_ACCOUNT_AGE_DAYS = 7;
const SHOW_WINDOW_DAYS = 30;
const DAILY_NEW_OFFER_CAP = 10;
const WINDOW_DAYS = 28;
const DAY_MS = 86_400_000;
const CLIENT_EVENTS = Object.freeze(['offer_shown', 'offer_clicked', 'offer_accepted', 'offer_dismissed', 'purchase_failed']);

let client = null;
const defaultDb = () => (client = client || createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY));

function winbackEnabled(env = process.env) {
  return !['off', 'false', '0', 'no'].includes(String(env.WINBACK_OFFER ?? '').trim().toLowerCase());
}

/** Deterministic: the same account is always in the same arm. */
function holdoutArm(userId) {
  const n = parseInt(createHash('sha256').update(`${userId}:${WINBACK_TAG}`).digest('hex').slice(0, 8), 16);
  return n % 100 < HOLDOUT_PERCENT ? 'holdout' : 'offer';
}

const adminEmails = (env = process.env) => (env.ADMIN_EMAILS || 't.sushanth@gmail.com').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

/**
 * Pure decision. signals: { activeDays, notes, sawPaywall, errors, everPaid, accountAgeDays, internal }.
 * grant: the offer_grants row or null. newShowsToday: accounts in the offer arm first shown the offer today.
 * Returns { eligible, tagged, arm, reason }; tagged = passed the rule (a grant row is kept for it).
 */
function decide(userId, s, grant, newShowsToday, now = new Date(), enabled = true) {
  const arm = grant?.arm || holdoutArm(userId);
  const no = (reason, tagged = false) => ({ eligible: false, tagged, arm, reason });
  if (!enabled) return no('off');
  if (s.everPaid) return no('paid');
  if (grant?.accepted_at || grant?.purchase_offer_id) return no('offer_used', true);
  if (grant?.first_shown_at && now.getTime() - Date.parse(grant.first_shown_at) > SHOW_WINDOW_DAYS * DAY_MS) return no('already_offered', true);
  // A test account forced by hand skips the score and the holdout, never the paid rule above.
  if (grant?.force_eligible) return { eligible: true, tagged: true, arm: 'offer', reason: 'eligible' };
  if (s.internal) return no('internal');
  if (s.accountAgeDays == null || s.accountAgeDays < MIN_ACCOUNT_AGE_DAYS) return no('account_too_new');
  if (s.activeDays < MIN_ACTIVE_DAYS) return no('not_frequent');
  if (s.notes < MIN_NOTES && !s.sawPaywall) return no('not_deep');
  if (s.errors > MAX_ERRORS) return no('errors');
  if (arm === 'holdout') return no('holdout', true);
  if (!grant?.first_shown_at && newShowsToday >= DAILY_NEW_OFFER_CAP) return no('daily_cap', true);
  return { eligible: true, tagged: true, arm, reason: 'eligible' };
}

const tableMissing = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205');
const utcDay = (iso) => String(iso).slice(0, 10);
const must = (r, what) => { if (r.error) throw new Error(`${what} lookup failed: ${r.error.code || r.error.message || 'unknown'}`); return r.data || []; };

async function defaultGetUser(db, userId) {
  const { data, error } = await db.auth.admin.getUserById(userId);
  if (error) throw new Error(`account lookup failed: ${error.message}`);
  return data?.user || null;
}

async function loadSignals(userId, { db = defaultDb(), getUser = defaultGetUser, now = new Date(), env = process.env } = {}) {
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY_MS).toISOString();
  const [events, notes, sub, play, user] = await Promise.all([
    db.from('analytics_events').select('event_name, created_at').eq('user_id', userId).gte('created_at', since).limit(5000),
    db.from('notes').select('created_at').eq('user_id', userId).gte('created_at', since).limit(5000),
    db.from('subscriptions').select('user_id').eq('user_id', userId).limit(1),
    db.from('play_purchases').select('token_hash').eq('user_id', userId).limit(1),
    getUser(db, userId),
  ]);
  const ev = must(events, 'analytics_events');
  const nt = must(notes, 'notes');
  const days = new Set([...ev.map((r) => utcDay(r.created_at)), ...nt.map((r) => utcDay(r.created_at))]);
  const created = user?.created_at ? Date.parse(user.created_at) : NaN;
  return {
    activeDays: days.size,
    notes: nt.length,
    sawPaywall: ev.some((r) => r.event_name === 'paywall_viewed'),
    errors: ev.filter((r) => r.event_name === 'processing_error').length,
    everPaid: must(sub, 'subscriptions').length > 0 || (!tableMissing(play.error) && must(play, 'play_purchases').length > 0),
    accountAgeDays: Number.isFinite(created) ? (now.getTime() - created) / DAY_MS : null,
    internal: !!user?.email && adminEmails(env).includes(String(user.email).toLowerCase()),
  };
}

async function readGrant(db, userId) {
  const { data, error } = await db.from('offer_grants')
    .select('arm, first_shown_at, accepted_at, purchase_offer_id, force_eligible, shown_count')
    .eq('user_id', userId).eq('offer_tag', WINBACK_TAG).maybeSingle();
  if (tableMissing(error)) return 'missing';
  if (error) throw new Error(`offer_grants lookup failed: ${error.code || 'unknown'}`);
  return data || null;
}

async function newShowsToday(db, now) {
  const { data, error } = await db.from('offer_grants').select('user_id')
    .eq('offer_tag', WINBACK_TAG).eq('arm', 'offer').gte('first_shown_at', `${utcDay(now.toISOString())}T00:00:00.000Z`).limit(1000);
  if (error) throw new Error(`offer_grants count failed: ${error.code || 'unknown'}`);
  return (data || []).length;
}

async function logEvent(db, userId, arm, event, metadata = {}) {
  const { error } = await db.from('offer_events').insert({ user_id: userId, offer_tag: WINBACK_TAG, arm, event, metadata });
  if (error) logger.warn('Winback: could not store an event', { code: error.code });
}

/** Scores the account now, keeps the grant row of a tagged account, and logs the holdout once. Never throws. */
async function winbackEligibility(userId, { db = defaultDb(), getUser = defaultGetUser, now = new Date(), env = process.env } = {}) {
  const fallback = (reason) => ({ eligible: false, offerTag: WINBACK_TAG, arm: holdoutArm(userId), reason });
  if (!winbackEnabled(env)) return fallback('off');
  try {
    const grant = await readGrant(db, userId);
    if (grant === 'missing') return fallback('off');
    const signals = await loadSignals(userId, { db, getUser, now, env });
    const d = decide(userId, signals, grant, grant?.first_shown_at ? 0 : await newShowsToday(db, now), now);
    if (d.tagged && !grant) {
      const { error } = await db.from('offer_grants').insert({ user_id: userId, offer_tag: WINBACK_TAG, arm: d.arm, first_scored_at: now.toISOString() });
      if (!error && d.arm === 'holdout') {
        await logEvent(db, userId, 'holdout', 'holdout', { active_days: signals.activeDays, notes: signals.notes, saw_paywall: signals.sawPaywall });
      } else if (error && error.code !== '23505') { // 23505: a parallel request stored it (and logged the holdout) first
        logger.warn('Winback: could not store a grant', { code: error.code });
        return fallback('unknown_usage');
      }
    }
    return { eligible: d.eligible, offerTag: WINBACK_TAG, arm: d.arm, reason: d.reason };
  } catch (e) {
    logger.warn('Winback: eligibility check failed', { error: e.message });
    return fallback('unknown_usage');
  }
}

/** A step the app reports. Only for an account with a grant row; anything else is ignored (returns false). */
async function recordClientEvent(userId, event, metadata = {}, { db = defaultDb(), now = new Date() } = {}) {
  if (!CLIENT_EVENTS.includes(event)) return false;
  const g = await readGrant(db, userId).catch(() => null);
  if (!g || g === 'missing') return false;
  const at = now.toISOString();
  const patch = { updated_at: at };
  if (event === 'offer_shown') {
    patch.last_shown_at = at;
    patch.shown_count = (g.shown_count || 0) + 1;
    if (!g.first_shown_at) patch.first_shown_at = at;
  }
  if (event === 'offer_accepted') patch.accepted_at = at;
  await db.from('offer_grants').update(patch).eq('user_id', userId).eq('offer_tag', WINBACK_TAG);
  await logEvent(db, userId, g.arm, event, metadata);
  return true;
}

/**
 * Google Play's answer showed a purchase made with the win-back offer: the offer is used, whatever the app said.
 * Called for every verification of a token (sync, notification, re-check): it records the start once.
 */
async function recordOfferStarted(userId, productId, offerId, { db = defaultDb(), now = new Date() } = {}) {
  if (!userId || offerId !== WINBACK_OFFER_ID) return;
  try {
    const g = await readGrant(db, userId);
    if (g === 'missing' || g?.purchase_offer_id) return;
    const arm = g?.arm || holdoutArm(userId);
    const at = now.toISOString();
    if (g) {
      await db.from('offer_grants').update({ accepted_at: g.accepted_at || at, purchase_offer_id: offerId, updated_at: at }).eq('user_id', userId).eq('offer_tag', WINBACK_TAG);
    } else {
      // Bought with the offer without being scored (an older app version picked it): recorded so it counts and is never re-offered.
      await db.from('offer_grants').insert({ user_id: userId, offer_tag: WINBACK_TAG, arm, accepted_at: at, purchase_offer_id: offerId });
    }
    await logEvent(db, userId, arm, 'offer_started', { product: productId, scored: !!g });
  } catch (e) {
    logger.warn('Winback: could not record a started offer', { error: e.message });
  }
}

module.exports = {
  WINBACK_TAG, WINBACK_OFFER_ID, HOLDOUT_PERCENT, MIN_ACTIVE_DAYS, MIN_NOTES, MAX_ERRORS, MIN_ACCOUNT_AGE_DAYS,
  SHOW_WINDOW_DAYS, DAILY_NEW_OFFER_CAP, CLIENT_EVENTS,
  winbackEnabled, holdoutArm, decide, loadSignals, winbackEligibility, recordClientEvent, recordOfferStarted,
};
