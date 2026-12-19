// Google Play purchase verification: /sync, Real-time developer notifications, the re-check, and the compatibility path.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const h = require('./helpers/routeHarness');
h.install();

// Google, as the tests want it to answer.
let verdict;
const asked = [];
const acked = [];
const full = require.resolve(path.join(__dirname, '..', 'src', 'utils', 'playVerify.js'));
const real = require(full);
require.cache[full].exports = {
  ...real,
  isConfigured: () => !!process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
  verifySubscription: async (q) => { asked.push(q); return typeof verdict === 'function' ? verdict(q) : verdict; },
  acknowledge: async (q) => { acked.push(q); return true; },
};

const pp = require('../src/services/playPurchases');
const { verifyPushRequest } = require('../src/utils/pubsubPushAuth');
const { tokenHash } = require('../src/utils/subscriptionTrust');
const { getSubscriptionStatus } = require('../src/middleware/subscription');
const app = h.makeApp({ '/api/subscriptions': require('../src/routes/subscriptions') });
let server;
test.before(async () => { server = await h.listen(app); });
test.after(() => server.close());

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const FUTURE = '2099-01-01T00:00:00.000Z';
const PAST = '2020-01-01T00:00:00.000Z';
const entitled = (over = {}) => ({ result: 'entitled', state: 'SUBSCRIPTION_STATE_ACTIVE', expiresAt: FUTURE, canceled: false, productId: 'scribe_ai_yearly', acknowledged: true, ...over });
const ended = (over = {}) => ({ result: 'not_entitled', state: 'SUBSCRIPTION_STATE_EXPIRED', expiresAt: PAST, canceled: false, productId: 'scribe_ai_yearly', acknowledged: true, ...over });

test.beforeEach(() => {
  h.resetDb();
  asked.length = 0; acked.length = 0;
  verdict = entitled();
  // Production settings after this change: auto + Android only, with the Play key present.
  process.env.SUBSCRIPTION_VERIFY_MODE = 'auto';
  process.env.SUBSCRIPTION_VERIFY_ENFORCE_PLATFORMS = 'android';
  process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = '{}';
});

const body = (over = {}) => ({ productId: 'scribe_ai_yearly', platform: 'android', status: 'active', ...over });
const sync = (user, b) => h.call(server, 'POST', '/api/subscriptions/sync', { user, body: b });
const subOf = (u) => (h.db.subscriptions || []).find((s) => s.user_id === u);
const purchase = (token) => (h.db.play_purchases || []).find((p) => p.token_hash === tokenHash(token));
const now = Date.now();
const deps = (over = {}) => ({ verify: async (q) => { asked.push(q); return typeof verdict === 'function' ? verdict(q) : verdict; }, acknowledge: async (q) => { acked.push(q); return true; }, now: () => now, ...over });

// ---------------------------------------------------------------- /sync

test('verify + grant: a token Google confirms gives Pro, is stored and linked to the account', async () => {
  const r = await sync(A, body({ purchaseToken: 'tok-1' }));
  assert.equal(r.status, 200);
  assert.deepEqual(asked, [{ purchaseToken: 'tok-1', productId: 'scribe_ai_yearly' }]);
  const s = subOf(A);
  assert.equal(s.status, 'active');
  assert.equal(s.current_period_end, null, 'a renewing subscription has no end date on our side');
  assert.equal(s.metadata.verified, true);
  const p = purchase('tok-1');
  assert.equal(p.user_id, A);
  assert.equal(p.purchase_token, 'tok-1');
  assert.equal(p.result, 'entitled');
  assert.equal(p.expires_at, FUTURE);
  assert.equal((await getSubscriptionStatus(A)).hasAccess, true);
});

test('Google\'s product wins over the app\'s guess', async () => {
  verdict = entitled({ productId: 'scribe_ai_monthly' });
  await sync(A, body({ purchaseToken: 'tok-1' }));
  assert.equal(subOf(A).product_id, 'scribe_ai_monthly');
});

test('cancelled at Google: Pro until Google\'s end date, auto-renew off', async () => {
  verdict = entitled({ state: 'SUBSCRIPTION_STATE_CANCELED', canceled: true });
  await sync(A, body({ purchaseToken: 'tok-1' }));
  assert.deepEqual([subOf(A).status, subOf(A).current_period_end, subOf(A).auto_renew_enabled], ['active', FUTURE, false]);
});

test('revoke: a token Google says has ended gives nothing, whatever status the app sends', async () => {
  h.db.subscriptions = [{ id: 's1', user_id: A, product_id: 'scribe_ai_yearly', platform: 'android', status: 'active', current_period_end: null, metadata: {} }];
  verdict = ended();
  const r = await sync(A, body({ purchaseToken: 'tok-1' }));
  assert.equal(r.status, 200);
  assert.equal(subOf(A).status, 'expired');
  assert.equal((await getSubscriptionStatus(A)).hasAccess, false);
});

test('the app saying "cancelled" does not outrank Google saying "paid"', async () => {
  await sync(A, body({ purchaseToken: 'tok-1', status: 'cancelled' }));
  assert.equal(subOf(A).status, 'active');
});

test('acknowledge: the server acknowledges a purchase Google still lists as unacknowledged', async () => {
  verdict = entitled({ acknowledged: false });
  await sync(A, body({ purchaseToken: 'tok-1' }));
  assert.deepEqual(acked, [{ purchaseToken: 'tok-1', productId: 'scribe_ai_yearly' }]);
  assert.equal(purchase('tok-1').acknowledged, true);
  acked.length = 0;
  verdict = entitled({ acknowledged: true });
  await sync(A, body({ purchaseToken: 'tok-1' }));
  assert.equal(acked.length, 0, 'not acknowledged twice');
});

test('token reuse: a second account presenting the same token is refused, and neither account changes', async () => {
  assert.equal((await sync(A, body({ purchaseToken: 'shared' }))).status, 200);
  const r = await sync(B, body({ purchaseToken: 'shared' }));
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'PURCHASE_LINKED_TO_OTHER_ACCOUNT');
  assert.equal(subOf(B), undefined, 'nothing written for the second account');
  assert.equal(subOf(A).status, 'active', 'the first account keeps its purchase');
  assert.equal(purchase('shared').user_id, A);
  assert.equal(asked.length, 1, 'Google is not even asked for the second account');
});

test('token reuse: a purchase that carries another account\'s id is refused', async () => {
  verdict = entitled({ accountId: B });
  const r = await sync(A, body({ purchaseToken: 'tok-b' }));
  assert.equal(r.status, 409);
  assert.equal(subOf(A), undefined);
  assert.equal(purchase('tok-b'), undefined);
});

test('a token Google rejects is refused and not stored', async () => {
  verdict = { result: 'invalid', reason: 'google_400' };
  const r = await sync(A, body({ purchaseToken: 'forged' }));
  assert.equal(r.status, 403);
  assert.equal(purchase('forged'), undefined);
  assert.equal(subOf(A), undefined, 'a false token is not even held as pending');
});

test('Google unreachable: a new claim is held as pending (no Pro) but the token is kept for the re-check', async () => {
  verdict = { result: 'unavailable', reason: 'google_503' };
  const r = await sync(A, body({ purchaseToken: 'tok-1' }));
  assert.equal(r.status, 403);
  assert.equal(subOf(A).status, 'pending');
  assert.equal(purchase('tok-1').user_id, A);
  assert.equal(purchase('tok-1').result, undefined);
  verdict = entitled();
  const counts = await pp.recheck(db(), deps());
  assert.equal(counts.granted, 1);
  assert.equal(subOf(A).status, 'active');
});

// ---------------------------------------------------------------- compatibility path

test('compatibility: an old app (no token) cannot create new Pro', async () => {
  const r = await sync(A, body({ transactionId: 'GPA.1' }));
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'PURCHASE_NOT_VERIFIED');
  assert.equal(subOf(A).status, 'pending');
  assert.equal((await getSubscriptionStatus(A)).hasAccess, false);
});

test('compatibility: an account that already has Pro keeps it unchanged when an old app syncs without a token', async () => {
  const bound = '2027-04-26T00:00:00.000Z';
  h.db.subscriptions = [{ id: 's1', user_id: A, product_id: 'scribe_ai_yearly', platform: 'android', status: 'active', current_period_end: bound, metadata: { legacy_unverified: true } }];
  const r = await sync(A, body({ expirationDate: '2099-12-31T00:00:00Z' }));
  assert.equal(r.status, 200);
  assert.equal(subOf(A).status, 'active');
  assert.equal(subOf(A).current_period_end, bound, 'the app cannot extend it');
  assert.equal(asked.length, 0);
});

test('compatibility: a verified account syncing without a token keeps what Google gave it', async () => {
  await sync(A, body({ purchaseToken: 'tok-1' }));
  const r = await sync(A, body({}));
  assert.equal(r.status, 200);
  assert.equal(subOf(A).status, 'active');
  assert.equal(subOf(A).metadata.verified, true);
});

test('compatibility: a legacy account converges once a current app sends its token', async () => {
  h.db.subscriptions = [{ id: 's1', user_id: A, product_id: 'scribe_ai_yearly', platform: 'android', status: 'active', current_period_end: '2027-04-26T00:00:00.000Z', metadata: { legacy_unverified: true } }];
  await sync(A, body({ purchaseToken: 'tok-1' }));
  assert.equal(subOf(A).current_period_end, null);
  assert.equal(subOf(A).metadata.verified, true);
});

test('iOS is not enforced by this change (stays as before)', async () => {
  const r = await sync(A, body({ platform: 'ios', productId: 'com.kreativekoala.scribeai.yearly' }));
  assert.equal(r.status, 200);
});

test('creator / partner Pro is a separate path: it survives a Play revocation', async () => {
  h.db.subscriptions = [{ id: 's1', user_id: A, product_id: 'scribe_ai_yearly', platform: 'android', status: 'active', current_period_end: null, metadata: {} }];
  h.db.creators = [{ id: 'c1', user_id: A, status: 'active', has_premium_access: true, created_at: new Date().toISOString() }];
  verdict = ended();
  await sync(A, body({ purchaseToken: 'tok-1' }));
  assert.equal(subOf(A).status, 'expired');
  const s = await getSubscriptionStatus(A);
  assert.equal(s.hasAccess, true);
  assert.equal(s.isCreator, true);
});

// ---------------------------------------------------------------- RTDN

const db = () => require('../src/config/supabase').supabaseAdmin;
const note = (type, token = 'tok-1', extra = {}) => ({ messageId: `m-${Math.random()}`, data: { packageName: real.PACKAGE_NAME, eventTimeMillis: String(now), subscriptionNotification: { version: '1.0', notificationType: type, purchaseToken: token, subscriptionId: 'scribe_ai_yearly' }, ...extra } });
const linked = async (token = 'tok-1', user = A) => { verdict = entitled(); await sync(user, body({ purchaseToken: token })); asked.length = 0; };

test('RTDN renewal / recovery / restart: re-verified and Pro continues', async () => {
  await linked();
  for (const type of [2, 1, 7]) {
    verdict = entitled();
    const out = await pp.handleNotification(db(), note(type), deps());
    assert.match(out.outcome, /:granted$/);
  }
  assert.equal(asked.length, 3, 'Google asked on every notification');
  assert.equal(subOf(A).status, 'active');
});

test('RTDN cancellation: Pro until the paid end date', async () => {
  await linked();
  verdict = entitled({ state: 'SUBSCRIPTION_STATE_CANCELED', canceled: true, expiresAt: FUTURE });
  await pp.handleNotification(db(), note(3), deps());
  assert.deepEqual([subOf(A).status, subOf(A).current_period_end], ['active', FUTURE]);
});

test('RTDN grace period keeps Pro; account hold, pause, expiry and revocation end it', async () => {
  for (const [type, state, result, has] of [
    [6, 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD', 'entitled', true],
    [5, 'SUBSCRIPTION_STATE_ON_HOLD', 'not_entitled', false],
    [10, 'SUBSCRIPTION_STATE_PAUSED', 'not_entitled', false],
    [13, 'SUBSCRIPTION_STATE_EXPIRED', 'not_entitled', false],
    [12, 'SUBSCRIPTION_STATE_EXPIRED', 'not_entitled', false],
  ]) {
    h.resetDb();
    await linked();
    verdict = result === 'entitled' ? entitled({ state }) : ended({ state });
    await pp.handleNotification(db(), note(type), deps());
    assert.equal((await getSubscriptionStatus(A)).hasAccess, has, `type ${type}`);
    assert.equal(purchase('tok-1').last_notification_type, type);
  }
});

test('RTDN refund (voided purchase): re-verified and Pro ends', async () => {
  await linked();
  verdict = ended({ state: 'SUBSCRIPTION_STATE_EXPIRED' });
  const out = await pp.handleNotification(db(), { messageId: 'v1', data: { packageName: real.PACKAGE_NAME, voidedPurchaseNotification: { purchaseToken: 'tok-1', orderId: 'GPA.x', productType: 1, refundType: 1 } } }, deps());
  assert.equal(out.kind, 'voided');
  assert.match(out.outcome, /revoked$/);
  assert.equal(subOf(A).status, 'expired');
});

// Play Console sends one-time products (scribe_ai_lifetime) once RTDN content includes them: acknowledged (2xx), nothing changes.
test('RTDN one-time product (lifetime) is acknowledged without asking Google and changes no account', async () => {
  await linked();
  const before = JSON.stringify(subOf(A));
  const out = await pp.handleNotification(db(), { messageId: 'o1', data: { packageName: real.PACKAGE_NAME, eventTimeMillis: String(now), oneTimeProductNotification: { version: '1.0', notificationType: 1, purchaseToken: 'life-1', sku: 'scribe_ai_lifetime' } } }, deps());
  assert.deepEqual(out, { kind: 'one_time', outcome: 'ignored' });
  assert.equal(asked.length, 0);
  assert.equal(JSON.stringify(subOf(A)), before);
  assert.equal(purchase('life-1'), undefined);
});

test('RTDN refund of a one-time product: Google does not know it as a subscription, so it is logged and nothing changes', async () => {
  await linked();
  verdict = { result: 'invalid', reason: 'google_400' };
  const out = await pp.handleNotification(db(), { messageId: 'v2', data: { packageName: real.PACKAGE_NAME, voidedPurchaseNotification: { purchaseToken: 'life-1', orderId: 'GPA.y', productType: 2, refundType: 1 } } }, deps());
  assert.deepEqual(out, { kind: 'voided', outcome: 'invalid:google_400' });
  assert.equal(subOf(A).status, 'active');
});

test('RTDN purchase from a current app version is linked by the account id it carries, and acknowledged', async () => {
  verdict = entitled({ accountId: A, acknowledged: false });
  const out = await pp.handleNotification(db(), note(4, 'fresh'), deps());
  assert.match(out.outcome, /PURCHASED:granted/);
  assert.equal(purchase('fresh').user_id, A);
  assert.equal(acked.length, 1);
  assert.equal(subOf(A).status, 'active');
});

test('RTDN for a token nobody presented yet is kept unlinked and grants nothing', async () => {
  const out = await pp.handleNotification(db(), note(4, 'orphan'), deps());
  assert.equal(out.outcome, 'unlinked:entitled');
  assert.equal(purchase('orphan').user_id, null);
  assert.equal((h.db.subscriptions || []).length, 0);
  // the app presents it later: linked then
  await sync(A, body({ purchaseToken: 'orphan' }));
  assert.equal(purchase('orphan').user_id, A);
});

test('RTDN: the first linked account wins over a different account id in the purchase', async () => {
  await linked();
  verdict = entitled({ accountId: B });
  await pp.handleNotification(db(), note(2), deps());
  assert.equal(purchase('tok-1').user_id, A);
  assert.equal(subOf(B), undefined);
});

test('RTDN: an older token ending never ends the newer purchase on the same account', async () => {
  await linked('old');
  await linked('new');
  verdict = ended();
  const out = await pp.handleNotification(db(), note(13, 'old'), deps());
  assert.match(out.outcome, /unchanged:other_token/);
  assert.equal(subOf(A).status, 'active');
});

test('RTDN leaves a web (Stripe) subscription alone', async () => {
  h.db.subscriptions = [{ id: 's1', user_id: A, product_id: 'price_x', platform: 'web', status: 'active', current_period_end: FUTURE, metadata: {} }];
  h.db.play_purchases = [{ token_hash: tokenHash('tok-1'), purchase_token: 'tok-1', user_id: A }];
  verdict = ended();
  const out = await pp.handleNotification(db(), note(13), deps());
  assert.match(out.outcome, /other_platform/);
  assert.equal(subOf(A).platform, 'web');
  assert.equal(subOf(A).status, 'active');
});

test('RTDN test notification and other apps are recorded and acknowledged, Google unreachable asks for a retry', async () => {
  assert.equal((await pp.handleNotification(db(), { messageId: 't1', data: { packageName: real.PACKAGE_NAME, testNotification: { version: '1.0' } } }, deps())).outcome, 'test');
  assert.equal((await pp.handleNotification(db(), { messageId: 'o1', data: { packageName: 'com.other', testNotification: {} } }, deps())).outcome, 'other_app');
  assert.deepEqual(h.db.play_rtdn_events.map((e) => [e.message_id, e.kind, e.outcome]), [['t1', 'test', 'test'], ['o1', 'other', 'other_app']]);
  verdict = { result: 'unavailable', reason: 'google_503' };
  await assert.rejects(pp.handleNotification(db(), note(2), deps()), pp.RetryLater);
});

test('RTDN endpoint: closed without configuration, refuses requests that are not from our push subscription', async () => {
  const post = (headers, b = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/subscriptions/webhook/play`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(b) });
  delete process.env.PLAY_RTDN_AUDIENCE; delete process.env.PLAY_RTDN_PUSH_SERVICE_ACCOUNT;
  assert.equal((await post({ Authorization: 'Bearer x' })).status, 503);
  process.env.PLAY_RTDN_AUDIENCE = 'https://x/api/subscriptions/webhook/play';
  process.env.PLAY_RTDN_PUSH_SERVICE_ACCOUNT = 'push@p.iam.gserviceaccount.com';
  assert.equal((await post({})).status, 401);
  assert.equal((await post({ Authorization: 'Bearer not-a-jwt' })).status, 401);
  assert.equal((h.db.subscriptions || []).length, 0);
});

test('push auth: only a valid token for our audience issued to our push account passes', async () => {
  const env = { PLAY_RTDN_AUDIENCE: 'aud', PLAY_RTDN_PUSH_SERVICE_ACCOUNT: 'push@p.iam.gserviceaccount.com' };
  const as = (payload) => async ({ audience }) => { assert.equal(audience, 'aud'); return { getPayload: () => payload }; };
  assert.equal((await verifyPushRequest('Bearer t', { env, verify: as({ email: 'push@p.iam.gserviceaccount.com', email_verified: true }) })).ok, true);
  assert.equal((await verifyPushRequest('Bearer t', { env, verify: as({ email: 'someone@else.com', email_verified: true }) })).code, 'WRONG_SENDER');
  assert.equal((await verifyPushRequest('Bearer t', { env, verify: as({ email: 'push@p.iam.gserviceaccount.com', email_verified: false }) })).code, 'WRONG_SENDER');
  assert.equal((await verifyPushRequest('Bearer t', { env, verify: async () => { throw new Error('bad sig'); } })).code, 'BAD_TOKEN');
  assert.equal((await verifyPushRequest('', { env })).code, 'MISSING_TOKEN');
  assert.equal((await verifyPushRequest('Bearer t', { env: {} })).code, 'NOT_CONFIGURED');
});

// ---------------------------------------------------------------- daily re-check

test('re-check: asks Google about linked purchases not checked for 20 h, and applies the answer', async () => {
  const old = new Date(now - 30 * 3600_000).toISOString();
  const fresh = new Date(now - 3600_000).toISOString();
  h.db.subscriptions = [
    { id: 's1', user_id: A, product_id: 'scribe_ai_yearly', platform: 'android', status: 'active', current_period_end: null, metadata: { purchase_token_sha256: tokenHash('a') } },
    { id: 's2', user_id: B, product_id: 'scribe_ai_yearly', platform: 'android', status: 'active', current_period_end: null, metadata: { purchase_token_sha256: tokenHash('b') } },
  ];
  h.db.play_purchases = [
    { token_hash: tokenHash('a'), purchase_token: 'a', user_id: A, product_id: 'scribe_ai_yearly', result: 'entitled', last_verified_at: old },
    { token_hash: tokenHash('b'), purchase_token: 'b', user_id: B, product_id: 'scribe_ai_yearly', result: 'entitled', last_verified_at: fresh },
    { token_hash: tokenHash('c'), purchase_token: 'c', user_id: null, result: 'entitled', last_verified_at: old },
    { token_hash: tokenHash('d'), purchase_token: 'd', user_id: A, result: 'not_entitled', expires_at: PAST, last_verified_at: old },
  ];
  verdict = ended({ state: 'SUBSCRIPTION_STATE_ON_HOLD' });
  const counts = await pp.recheck(db(), deps());
  assert.deepEqual(asked.map((q) => q.purchaseToken), ['a'], 'only the stale, linked, not long-ended purchase');
  assert.equal(counts.revoked, 1);
  assert.equal(subOf(A).status, 'expired');
  assert.equal(subOf(B).status, 'active');
});

// ---------------------------------------------------------------- reading Google's answer

test('readPurchase: line item for another of our products is used; acknowledgement, test and account id are read', () => {
  const v = real.readPurchase({
    subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE', acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING', testPurchase: {},
    externalAccountIdentifiers: { obfuscatedExternalAccountId: A }, linkedPurchaseToken: 'prev',
    lineItems: [{ productId: 'scribe_ai_monthly', expiryTime: FUTURE, autoRenewingPlan: { autoRenewEnabled: true } }],
  }, 'scribe_ai_yearly');
  assert.deepEqual([v.result, v.productId, v.acknowledged, v.testPurchase, v.accountId, v.autoRenewing, v.linkedPurchaseToken], ['entitled', 'scribe_ai_monthly', false, true, A, true, 'prev']);
  assert.equal(real.readPurchase({ subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE', lineItems: [{ productId: 'someone_elses' }] }, 'scribe_ai_yearly').result, 'invalid');
});

test('acknowledge posts to Google\'s acknowledge endpoint and reports failure as false', async () => {
  const calls = [];
  const env = { GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: '{}' };
  const ok = await real.acknowledge({ purchaseToken: 't/1', productId: 'scribe_ai_yearly' }, { env, getToken: async () => 'x', fetchImpl: async (url, o) => { calls.push([url, o.method]); return new Response('', { status: 200 }); } });
  assert.equal(ok, true);
  assert.match(calls[0][0], /purchases\/subscriptions\/scribe_ai_yearly\/tokens\/t%2F1:acknowledge$/);
  assert.equal(calls[0][1], 'POST');
  assert.equal(await real.acknowledge({ purchaseToken: 't', productId: 'p' }, { env, getToken: async () => 'x', fetchImpl: async () => new Response('', { status: 403 }) }), false);
});
