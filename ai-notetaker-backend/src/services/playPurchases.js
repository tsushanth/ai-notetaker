/**
 * Google Play subscriptions on the server: Google's answer is the only thing that grants or ends Android Pro.
 *
 *   POST /api/subscriptions/sync          the app presents its purchase token: verified, stored, linked to the account
 *   POST /api/subscriptions/webhook/play  Real-time developer notifications (Pub/Sub push): re-verified on each one
 *   recheck (every 6 h in process)        every linked purchase not verified for 20 h is asked again (backstop)
 *
 * One purchase, one account: the first account that presents a token owns it (play_purchases.token_hash is the primary
 * key). Another account presenting it is refused; nothing is moved. A purchase made by a version of the app that sets
 * obfuscatedAccountId carries the buyer's account id, and a different account cannot claim it either.
 *
 * Tables: play_purchases, play_rtdn_events (scripts/play-purchases-2026-12-18.sql). Everything takes `db` (a Supabase
 * client) and `deps` ({ verify, acknowledge, now }) so it can be tested without the network.
 */
const { tokenHash } = require('../utils/subscriptionTrust');
const { logger } = require('../utils/logger');
const { reportCounted } = require('../utils/failureReporter');

const RECHECK_AFTER_MS = 20 * 3600_000;
const FORGET_ENDED_AFTER_MS = 35 * 86400_000; // an ended purchase is asked again for this long (a resubscribe reuses no token, but a recovered hold does)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// RTDN subscriptionNotification.notificationType
const TYPES = {
  1: 'RECOVERED', 2: 'RENEWED', 3: 'CANCELED', 4: 'PURCHASED', 5: 'ON_HOLD', 6: 'IN_GRACE_PERIOD', 7: 'RESTARTED',
  8: 'PRICE_CHANGE_CONFIRMED', 9: 'DEFERRED', 10: 'PAUSED', 11: 'PAUSE_SCHEDULE_CHANGED', 12: 'REVOKED', 13: 'EXPIRED',
  17: 'ITEMS_CHANGED', 18: 'CANCELLATION_SCHEDULED', 19: 'PRICE_CHANGE_UPDATED', 20: 'PENDING_PURCHASE_CANCELED',
};

const defaults = () => {
  const play = require('../utils/playVerify');
  return { verify: play.verifySubscription, acknowledge: play.acknowledge, now: () => Date.now() };
};

const isAccountId = (s) => typeof s === 'string' && UUID.test(s);

/** The account a purchase token belongs to, or null. */
async function ownerOf(db, hash) {
  const { data } = await db.from('play_purchases').select('user_id').eq('token_hash', hash).maybeSingle();
  return data?.user_id || null;
}

/**
 * Store what Google said about a token, linking it to `userId` when it has no account yet.
 * Returns { owner, conflict }: conflict when the token already belongs to a different account (nothing is changed then).
 */
async function remember(db, { token, userId = null, verification: v, source, notificationType = null }, now = Date.now()) {
  const hash = tokenHash(token);
  const at = new Date(now).toISOString();
  const { data: existing } = await db.from('play_purchases').select('*').eq('token_hash', hash).maybeSingle();
  if (existing?.user_id && userId && existing.user_id !== userId) return { owner: existing.user_id, conflict: true };
  const known = v && v.result !== 'unavailable';
  const fields = {
    updated_at: at,
    source,
    ...(known && {
      product_id: v.productId ?? existing?.product_id ?? null,
      state: v.state ?? null,
      result: v.result,
      expires_at: v.expiresAt ?? null,
      auto_renewing: v.autoRenewing ?? null,
      acknowledged: v.acknowledged ?? null,
      test_purchase: !!v.testPurchase,
      linked_token_hash: v.linkedPurchaseToken ? tokenHash(v.linkedPurchaseToken) : null,
      latest_order_id: v.latestOrderId ?? null,
      last_verified_at: at,
    }),
    ...(notificationType != null && { last_notification_type: notificationType, last_notification_at: at }),
  };
  const owner = existing?.user_id || userId || null;
  if (existing) {
    const { error } = await db.from('play_purchases').update({ ...fields, user_id: owner }).eq('token_hash', hash);
    if (error) throw new Error(`play_purchases update failed: ${error.message}`);
    await noteOffer(db, owner, v, now);
    return { owner, conflict: false };
  }
  const { error } = await db.from('play_purchases').insert({ token_hash: hash, purchase_token: token, user_id: owner, created_at: at, ...fields });
  if (error?.code === '23505') return remember(db, { token, userId, verification: v, source, notificationType }, now); // raced another request
  if (error?.code === '23503' && owner) {
    // The account id Google carries is not one of ours (or was deleted): keep the purchase, unlinked.
    const retry = await db.from('play_purchases').insert({ token_hash: hash, purchase_token: token, user_id: null, created_at: at, ...fields });
    if (retry.error) throw new Error(`play_purchases insert failed: ${retry.error.message}`);
    return { owner: null, conflict: false };
  }
  if (error) throw new Error(`play_purchases insert failed: ${error.message}`);
  await noteOffer(db, owner, v, now);
  return { owner, conflict: false };
}

/** A purchase Google says was made with the win-back offer marks that offer as used for its account (services/winbackOffer.js). */
async function noteOffer(db, owner, v, now) {
  if (!owner || !v?.offerId) return;
  await require('./winbackOffer').recordOfferStarted(owner, v.productId, v.offerId, { db, now: new Date(now) });
}

/** The columns of a `subscriptions` row that follow from Google's answer (the same reading as subscriptionTrust.decide). */
function accountPatch(v, hash, existingMetadata, now = Date.now()) {
  const at = new Date(now).toISOString();
  const metadata = { ...existingMetadata, verified: true, verified_at: at, purchase_token_sha256: hash, play_state: v.state, play_expires_at: v.expiresAt ?? null };
  delete metadata.would_refuse; delete metadata.would_refuse_at; delete metadata.would_refuse_reason;
  const base = { platform: 'android', updated_at: at, metadata, ...(v.productId && { product_id: v.productId }) };
  if (v.result === 'entitled') {
    // A cancelled subscription stays usable until its end date. A renewing one has no end date on our side: Google's
    // notifications and the re-check end it, and a paying user must not lapse because a notification was late.
    return v.canceled
      ? { ...base, status: 'active', current_period_end: v.expiresAt, auto_renew_enabled: false }
      : { ...base, status: 'active', current_period_end: null, auto_renew_enabled: true };
  }
  return { ...base, status: 'expired', current_period_end: v.expiresAt ?? null, auto_renew_enabled: false };
}

const grantsNow = (row, now) => !!row && (row.status === 'active' || ['cancelled', 'grace_period'].includes(row.status))
  && (row.current_period_end == null ? row.status === 'active' : Date.parse(row.current_period_end) > now);

/**
 * Apply Google's answer about one token to the account's `subscriptions` row.
 * - An active web or iOS subscription is left alone (Stripe and Apple own those rows).
 * - A row held by another Play token is only replaced by a token that is entitled now (a resubscribe); an old token
 *   ending never ends the newer one.
 * Returns 'granted' | 'revoked' | 'unchanged:<why>'.
 */
async function applyToAccount(db, userId, token, v, now = Date.now()) {
  if (!userId || !v || !['entitled', 'not_entitled'].includes(v.result)) return 'unchanged:no_answer';
  const hash = tokenHash(token);
  const { data: row } = await db.from('subscriptions').select('*').eq('user_id', userId).maybeSingle();
  if (row && row.platform !== 'android' && grantsNow(row, now)) return 'unchanged:other_platform';
  const heldBy = row?.metadata?.purchase_token_sha256;
  if (row && heldBy && heldBy !== hash && v.result !== 'entitled') return 'unchanged:other_token';
  if (!row && v.result !== 'entitled') return 'unchanged:nothing_to_end';
  const patch = accountPatch(v, hash, row?.metadata, now);
  const { error } = row
    ? await db.from('subscriptions').update(patch).eq('user_id', userId)
    : await db.from('subscriptions').insert({ user_id: userId, created_at: patch.updated_at, current_period_start: patch.updated_at, price_currency: 'USD', ...patch });
  if (error) throw new Error(`subscriptions write failed: ${error.message}`);
  const before = grantsNow(row, now);
  const after = grantsNow(patch, now);
  if (before && !after) {
    logger.info('Play subscription ended by Google', { userId, state: v.state });
    reportCounted('play_subscription', 'Play subscription ended by Google', { state: String(v.state) });
  }
  return after ? 'granted' : 'revoked';
}

/** Acknowledge when Google says it is not acknowledged yet. Never throws. */
async function ensureAcknowledged(db, token, v, deps) {
  if (!v || v.result !== 'entitled' || v.acknowledged !== false) return false;
  const ok = await deps.acknowledge({ purchaseToken: token, productId: v.productId });
  if (ok) await db.from('play_purchases').update({ acknowledged: true }).eq('token_hash', tokenHash(token));
  else reportCounted('play_subscription', 'Play purchase acknowledgement failed', {});
  return ok;
}

class RetryLater extends Error {}

/**
 * One RTDN message: { messageId, data } where data is the decoded DeveloperNotification JSON.
 * Throws RetryLater when Google could not be asked (the route answers 503 so Pub/Sub redelivers).
 */
async function handleNotification(db, { messageId, data }, deps = defaults(), packageName = require('../utils/playVerify').PACKAGE_NAME) {
  const now = deps.now();
  const event = { message_id: String(messageId || `no-id-${now}`).slice(0, 200), kind: 'other', notification_type: null, token_hash: null,
    event_time: Number.isFinite(Number(data?.eventTimeMillis)) ? new Date(Number(data.eventTimeMillis)).toISOString() : null, outcome: null };
  const finish = async (outcome) => {
    event.outcome = outcome;
    const { data: seen } = await db.from('play_rtdn_events').select('message_id').eq('message_id', event.message_id).maybeSingle();
    const { error } = seen
      ? await db.from('play_rtdn_events').update({ outcome, received_at: new Date(now).toISOString() }).eq('message_id', event.message_id)
      : await db.from('play_rtdn_events').insert({ ...event, received_at: new Date(now).toISOString() });
    if (error) logger.warn('Could not record a Play notification', { error: error.message });
    return { kind: event.kind, outcome };
  };

  if (!data || data.packageName !== packageName) return finish('other_app');
  if (data.testNotification) { event.kind = 'test'; logger.info('Play test notification received'); return finish('test'); }

  let token; let productId = null; let type = null;
  if (data.subscriptionNotification) {
    event.kind = 'subscription';
    token = data.subscriptionNotification.purchaseToken;
    productId = data.subscriptionNotification.subscriptionId || null;
    type = Number(data.subscriptionNotification.notificationType) || null;
  } else if (data.voidedPurchaseNotification) {
    event.kind = 'voided';
    token = data.voidedPurchaseNotification.purchaseToken;
    reportCounted('play_refund', 'Play purchase refunded or revoked', { refund_type: String(data.voidedPurchaseNotification.refundType ?? 'unknown') });
  } else {
    event.kind = data.oneTimeProductNotification ? 'one_time' : 'other';
    return finish('ignored');
  }
  if (typeof token !== 'string' || !token) return finish('no_token');
  event.notification_type = type;
  event.token_hash = tokenHash(token);

  const v = await deps.verify({ purchaseToken: token, productId });
  if (v.result === 'unavailable') throw new RetryLater(`play verify unavailable: ${v.reason}`);
  if (v.result === 'invalid') return finish(`invalid:${v.reason}`);

  // The account: whoever the token is already linked to, else the account id the purchase carries (newer app versions).
  const linkedTo = await ownerOf(db, event.token_hash);
  const claimed = isAccountId(v.accountId) ? v.accountId : null;
  if (linkedTo && claimed && claimed !== linkedTo) reportCounted('play_subscription', 'Play purchase account id differs from its linked account', {});
  const { owner } = await remember(db, { token, userId: linkedTo || claimed, verification: v, source: 'rtdn', notificationType: type }, now);
  await ensureAcknowledged(db, token, v, deps);
  if (!owner) return finish(`unlinked:${v.result}`);
  const applied = await applyToAccount(db, owner, token, v, now);
  logger.info('Play notification applied', { type: TYPES[type] || type, kind: event.kind, result: v.result, applied });
  return finish(`${TYPES[type] || event.kind}:${applied}`);
}

/** Ask Google again about every linked purchase not verified for RECHECK_AFTER_MS. Returns counts. */
async function recheck(db, deps = defaults()) {
  const now = deps.now();
  const { data, error } = await db.from('play_purchases').select('token_hash, purchase_token, user_id, product_id, result, expires_at, last_verified_at').not('user_id', 'is', null);
  if (error) throw new Error(`play_purchases read failed: ${error.message}`);
  const due = (data || []).filter((r) => r.user_id
    && !(r.last_verified_at && now - Date.parse(r.last_verified_at) < RECHECK_AFTER_MS)
    && !(r.result === 'not_entitled' && (!r.expires_at || now - Date.parse(r.expires_at) > FORGET_ENDED_AFTER_MS)));
  const counts = { due: due.length, granted: 0, revoked: 0, unchanged: 0, unavailable: 0, invalid: 0 };
  for (const r of due) {
    const v = await deps.verify({ purchaseToken: r.purchase_token, productId: r.product_id });
    if (v.result === 'unavailable') { counts.unavailable++; continue; }
    if (v.result === 'invalid') { counts.invalid++; await db.from('play_purchases').update({ result: 'invalid', last_verified_at: new Date(now).toISOString() }).eq('token_hash', r.token_hash); continue; }
    await remember(db, { token: r.purchase_token, userId: r.user_id, verification: v, source: 'recheck' }, now);
    await ensureAcknowledged(db, r.purchase_token, v, deps);
    const applied = await applyToAccount(db, r.user_id, r.purchase_token, v, now);
    counts[applied.startsWith('unchanged') ? 'unchanged' : applied]++;
  }
  if (counts.unavailable) reportCounted('play_subscription', 'Play re-check could not reach Google', { unavailable: String(counts.unavailable) });
  logger.info('Play re-check done', counts);
  return counts;
}

let timer = null;
function startPlayRecheck(env = process.env) {
  if (timer || !env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || env.PLAY_RECHECK_DISABLED === '1' || env.NODE_ENV === 'test' || env.NODE_TEST_CONTEXT) return false;
  const run = () => { recheck(require('../config/supabase').supabaseAdmin).catch((e) => logger.warn('Play re-check failed', { error: e.message })); };
  setTimeout(run, 5 * 60_000).unref();
  timer = setInterval(run, 6 * 3600_000);
  timer.unref();
  return true;
}

module.exports = { ownerOf, remember, accountPatch, applyToAccount, ensureAcknowledged, handleNotification, recheck, startPlayRecheck, RetryLater, isAccountId, TYPES };
