// Moving Pro verification from log mode to enforcement without locking out real buyers, and seeing who would be affected first.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const h = require('./helpers/routeHarness');
h.install();

let verdict = { result: 'unavailable', reason: 'not_configured' };
const full = require.resolve(path.join(__dirname, '..', 'src', 'utils', 'playVerify.js'));
const real = require(full);
require.cache[full].exports = { ...real, verifySubscription: async () => verdict };

const { effectiveConfig, trustConfig, wouldRefuse } = require('../src/utils/subscriptionTrust');
const app = h.makeApp({ '/api/subscriptions': require('../src/routes/subscriptions') });
let server;
test.before(async () => { server = await h.listen(app); });
test.after(() => server.close());
test.beforeEach(() => { h.resetDb(); verdict = { result: 'unavailable', reason: 'not_configured' }; delete process.env.SUBSCRIPTION_VERIFY_MODE; delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON; });

const U = '22222222-2222-2222-2222-222222222222';
const body = (over = {}) => ({ productId: 'scribe_ai_yearly', platform: 'android', status: 'active', ...over });
const sync = (b) => h.call(server, 'POST', '/api/subscriptions/sync', { user: U, body: b });

test('auto mode before the Play key exists: a real Android purchase is accepted (not held), and the wait is counted', async () => {
  process.env.SUBSCRIPTION_VERIFY_MODE = 'auto';
  const r = await sync(body({ purchaseToken: 'real-token' }));
  assert.equal(r.status, 200);
  assert.equal(h.db.subscriptions[0].status, 'active');
  assert.equal(h.db.subscriptions[0].metadata.would_refuse, true, 'visible in the data as a claim enforcement would have held');
});

test('auto mode once the Play key exists: enforcement applies (an unverifiable claim is held as pending)', async () => {
  process.env.SUBSCRIPTION_VERIFY_MODE = 'auto';
  process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = '{}';
  const r = await sync(body({ purchaseToken: 'x' }));
  assert.equal(r.status, 403); assert.equal(r.body.code, 'PURCHASE_NOT_VERIFIED');
  assert.equal(h.db.subscriptions[0].status, 'pending');
});

test('the default (unset) and explicit enforce are unchanged: enforcement does not wait for the key', async () => {
  assert.equal((await sync(body())).status, 403);
  process.env.SUBSCRIPTION_VERIFY_MODE = 'enforce';
  assert.equal(effectiveConfig(trustConfig(process.env), { playConfigured: false }).downgraded, null);
  assert.equal((await sync(body())).status, 403);
});

test('log mode records on the row, per account, that enforcement would have refused; a verified claim does not carry the flag', async () => {
  process.env.SUBSCRIPTION_VERIFY_MODE = 'log';
  assert.equal((await sync(body())).status, 200);
  const m = h.db.subscriptions[0].metadata;
  assert.equal(m.would_refuse, true); assert.equal(m.would_refuse_reason, 'no_token'); assert.ok(m.would_refuse_at);
  h.resetDb();
  verdict = { result: 'entitled', state: 'SUBSCRIPTION_STATE_ACTIVE', expiresAt: '2027-01-01T00:00:00.000Z', canceled: false };
  assert.equal((await sync(body({ purchaseToken: 'ok' }))).status, 200);
  assert.equal(h.db.subscriptions[0].metadata.would_refuse, undefined);
  assert.equal(h.db.subscriptions[0].metadata.verified, true);
});

test('wouldRefuse: an existing identical subscription would not be refused; a new unproven one would', () => {
  const existing = { platform: 'android', product_id: 'p', status: 'active', current_period_end: null };
  assert.equal(wouldRefuse({ platform: 'android', status: 'active', productId: 'p', existing, verification: null }), false);
  assert.equal(wouldRefuse({ platform: 'android', status: 'active', productId: 'p', existing: null, verification: null }), true);
});
