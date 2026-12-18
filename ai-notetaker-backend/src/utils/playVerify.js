/**
 * Ask Google Play what a purchase token is really worth (purchases.subscriptionsv2.get), and acknowledge it.
 *
 * Credentials: GOOGLE_PLAY_SERVICE_ACCOUNT_JSON (the JSON key of a service account that Play Console lets view this
 * app's financial data and manage its orders and subscriptions). Without it every answer is
 * { result: 'unavailable', reason: 'not_configured' }.
 */
const { GoogleAuth } = require('google-auth-library');

const PACKAGE_NAME = 'com.kreativekoala.scribeai';
const PRODUCT_IDS = ['scribe_ai_monthly', 'scribe_ai_yearly'];
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE_NAME}`;
const TIMEOUT_MS = 10_000;
// CANCELED = auto-renew turned off: still paid until expiryTime. ON_HOLD, PAUSED, PENDING and EXPIRED give nothing.
const ENTITLED = new Set(['SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD', 'SUBSCRIPTION_STATE_CANCELED']);

const isConfigured = (env = process.env) => !!env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;

let cached = null;
async function accessToken(env) {
  if (!cached) cached = new GoogleAuth({ credentials: JSON.parse(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON), scopes: [SCOPE] });
  return cached.getAccessToken();
}

/**
 * Pure reading of a SubscriptionPurchaseV2 resource. `productId` is what the app said it bought; Google's line item wins
 * when the token is for another ScribeAI product (the app can name the wrong one of the two after a plan change), and
 * the answer is 'invalid' only when the token holds none of ours.
 */
function readPurchase(json, productId, now = Date.now()) {
  const items = Array.isArray(json?.lineItems) ? json.lineItems : [];
  const latest = (list) => list.slice().sort((a, b) => (Date.parse(b.expiryTime) || 0) - (Date.parse(a.expiryTime) || 0))[0];
  const item = items.find((i) => i.productId === productId) || latest(items.filter((i) => PRODUCT_IDS.includes(i.productId)));
  if (!item) return { result: 'invalid', reason: 'product_mismatch' };
  const state = String(json.subscriptionState || '');
  const expiresAt = Number.isFinite(Date.parse(item.expiryTime)) ? new Date(item.expiryTime).toISOString() : null;
  const entitled = ENTITLED.has(state) && (!expiresAt || Date.parse(expiresAt) > now);
  return {
    result: entitled ? 'entitled' : 'not_entitled',
    state,
    expiresAt,
    canceled: state === 'SUBSCRIPTION_STATE_CANCELED',
    productId: item.productId,
    acknowledged: json.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
    autoRenewing: !!item.autoRenewingPlan?.autoRenewEnabled,
    testPurchase: !!json.testPurchase,
    linkedPurchaseToken: json.linkedPurchaseToken || null,
    latestOrderId: json.latestOrderId || item.latestSuccessfulOrderId || null,
    accountId: json.externalAccountIdentifiers?.obfuscatedExternalAccountId || null,
    // The offer the purchase was made with (null for the base plan), e.g. 'winback14'.
    offerId: item.offerDetails?.offerId || null,
  };
}

/**
 * { result: 'entitled' | 'not_entitled' | 'invalid' | 'unavailable', ... }
 * 'invalid' only when Google says the token is not a purchase of ours. Anything that could be our own
 * misconfiguration or Google's outage is 'unavailable', so it never counts against the user.
 */
async function verifySubscription({ purchaseToken, productId }, { env = process.env, fetchImpl = fetch, getToken = accessToken, now = Date.now() } = {}) {
  if (!isConfigured(env)) return { result: 'unavailable', reason: 'not_configured' };
  try {
    const token = await getToken(env);
    const url = `${API}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`;
    const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 400 || res.status === 404) return { result: 'invalid', reason: `google_${res.status}` };
    // 410: the purchase expired too long ago to be returned.
    if (res.status === 410) return { result: 'not_entitled', state: 'EXPIRED_LONG_AGO', expiresAt: null, productId: productId || null, acknowledged: true };
    if (!res.ok) return { result: 'unavailable', reason: `google_${res.status}` };
    return readPurchase(await res.json(), productId, now);
  } catch (e) {
    return { result: 'unavailable', reason: e.name || 'error' };
  }
}

/**
 * Acknowledge a subscription purchase (Google refunds one that stays unacknowledged for 3 days). The app acknowledges
 * too; doing it here as well covers an app that was closed or offline. true when Google accepted it.
 */
async function acknowledge({ purchaseToken, productId }, { env = process.env, fetchImpl = fetch, getToken = accessToken } = {}) {
  if (!isConfigured(env) || !productId) return false;
  try {
    const token = await getToken(env);
    const url = `${API}/purchases/subscriptions/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`;
    const res = await fetchImpl(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Order lookup (Orders API): the purchase token behind a GPA order id, or null. Used by the one-off backfill. */
async function tokenForOrder(orderId, { env = process.env, fetchImpl = fetch, getToken = accessToken } = {}) {
  if (!isConfigured(env)) return null;
  const token = await getToken(env);
  const res = await fetchImpl(`${API}/orders/${encodeURIComponent(orderId)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) return null;
  const json = await res.json();
  return json.purchaseToken || null;
}

module.exports = { verifySubscription, readPurchase, acknowledge, tokenForOrder, isConfigured, PACKAGE_NAME, PRODUCT_IDS };
