'use strict';
/**
 * Web checkout watch: a checkout that Stripe shows as completed must have an active web subscription row here.
 *
 * The row is written by the Stripe webhook (POST /api/subscriptions/webhook/stripe). If the webhook does not arrive (wrong
 * address or secret in the Stripe dashboard), is rejected, or its write fails, the customer has paid (or saved a card for the
 * trial) and has no access, and nothing in this backend would know. This asks Stripe every ten minutes for the checkout
 * sessions completed in the last six hours and reports each one that still has no row a few minutes after it was first seen
 * missing. Read-only on both sides: one Stripe list call per pass, one select per completed session.
 *
 * One Stripe account serves every app, so the list holds VibeBuild's, Meeting Mind's ... checkouts too. Only checkouts whose
 * subscription is ScribeAI's (utils/stripeWebhook.js isOwnScribeSubscription, the same check the webhook uses) are looked at;
 * the others are skipped without a report. The list expands each session's subscription so the check costs no extra call.
 *
 * Each report's first line ends with the case it is about, "[case cs_...]" (the Stripe checkout session id: an identifier to
 * look the payment up in Stripe, not a secret). The failure reporter keeps one open item per distinct first line, so without
 * it a second customer in the same state would be counted under the first one's item and nobody would be told. Never an
 * email address, a name or a card detail; the customer id stays in the log. One report per session per process.
 * WEB_CHECKOUT_WATCH_DISABLED=1 turns it off; without STRIPE_SECRET_KEY it does not start.
 */
const { logger } = require('../utils/logger');
const { reportFailure, heartbeat } = require('../utils/failureReporter');
const { caseTag, isOwnScribeSubscription } = require('../utils/stripeWebhook');

const MIN = 60_000;
const CFG = { intervalMs: 10 * MIN, firstPassMs: 3 * MIN, lookbackMs: 6 * 60 * MIN, graceMs: 5 * MIN };
// A row that says 'pending' grants nothing after a completed checkout. 'expired' means the webhook worked and the customer
// cancelled since: not a fault.
const recorded = (row) => !!row && row.status !== 'pending';

const firstMissing = new Map(); // session id -> when this process first saw it without a row
const reported = new Set();

/**
 * One pass. `stripe` = Stripe client; `db` = Supabase admin client. Returns { completed, missing, reported } or null when
 * Stripe or the database could not be asked (no beat then, so a watch that cannot see goes quiet at the reporter).
 */
async function checkWebCheckouts({ stripe, db, now = Date.now(), report = reportFailure, beat = heartbeat } = {}) {
  try {
    const list = await stripe.checkout.sessions.list({ created: { gte: Math.floor((now - CFG.lookbackMs) / 1000) }, status: 'complete', limit: 100, expand: ['data.subscription'] });
    const sessions = []; // ScribeAI's own completed subscription checkouts
    for (const s of (list?.data || [])) {
      if (!s || s.mode !== 'subscription' || !s.subscription) continue;
      // Not expanded (should not happen): ask for it, rather than skip a ScribeAI customer unseen.
      const sub = typeof s.subscription === 'string' ? await stripe.subscriptions.retrieve(s.subscription) : s.subscription;
      if (isOwnScribeSubscription(sub)) sessions.push(s); // another app's checkout: not ours, no report
    }
    let missing = 0; let sent = 0;
    for (const s of sessions) {
      const subId = typeof s.subscription === 'string' ? s.subscription : s.subscription.id;
      const { data, error } = await db.from('subscriptions').select('status,platform').eq('stripe_subscription_id', subId).limit(1);
      if (error) throw new Error(`subscriptions: ${error.message}`);
      const row = data && data[0];
      if (recorded(row)) { firstMissing.delete(s.id); continue; }
      missing += 1;
      if (!firstMissing.has(s.id)) firstMissing.set(s.id, now);
      if (now - firstMissing.get(s.id) < CFG.graceMs || reported.has(s.id)) continue;
      reported.add(s.id);
      sent += 1;
      const ageMin = Math.round((now - (Number(s.created) || 0) * 1000) / MIN);
      logger.error('Completed Stripe checkout has no active web subscription row', { sessionId: s.id, subscriptionId: subId, rowStatus: row ? row.status : 'none', ageMin });
      void report('web_checkout', new Error(`Stripe checkout completed but no active web subscription was recorded${caseTag(s.id)}`), {
        row: row ? `status ${row.status}` : 'none', session_age_min: String(ageMin), completed_last_6h: String(sessions.length),
        likely: row ? 'the webhook wrote a status that grants no access' : 'the Stripe webhook did not arrive, was rejected, or its write failed',
      });
    }
    for (const id of firstMissing.keys()) if (!sessions.some((s) => s.id === id)) firstMissing.delete(id); // left the lookback
    void beat('web-checkout-watch');
    return { completed: sessions.length, missing, reported: sent };
  } catch (e) {
    logger.warn('Web checkout watch could not run', { error: e.message });
    return null;
  }
}

let timer = null;
function startWebCheckoutWatch(env = process.env) {
  if (timer || !env.STRIPE_SECRET_KEY || env.WEB_CHECKOUT_WATCH_DISABLED === '1' || env.NODE_ENV === 'test' || env.NODE_ENV === 'development' || env.NODE_TEST_CONTEXT) return false;
  const Stripe = require('stripe');
  const stripe = new Stripe(env.STRIPE_SECRET_KEY);
  const run = () => { void checkWebCheckouts({ stripe, db: require('../config/supabase').supabaseAdmin }); };
  setTimeout(run, CFG.firstPassMs).unref();
  timer = setInterval(run, CFG.intervalMs);
  timer.unref();
  return true;
}

function _resetForTests() { firstMissing.clear(); reported.clear(); }

module.exports = { checkWebCheckouts, startWebCheckoutWatch, CFG, _resetForTests };
