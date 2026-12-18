// The older Stripe webhook inside routes/subscriptions.js (router.post('/webhook/stripe')) must apply the same product check
// as handleStripeWebhook: one Stripe account serves every app, so another app's checkout, subscription or renewal must never
// touch a ScribeAI row. Events are signed with a made-up secret; Stripe is never called (subscriptions.retrieve is faked).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret_for_unit_tests_only';
const h = require('./helpers/routeHarness');
h.install();

// The router makes its own Stripe client at load: hand it a real one (for signature checks) whose subscriptions are fixtures.
const RealStripe = require('stripe');
const fixtures = {};
let retrieved = 0;
function FakeStripe(...args) {
  const s = new RealStripe(...args);
  s.subscriptions = { retrieve: async (id) => { retrieved++; return fixtures[id]; } };
  return s;
}
Object.assign(FakeStripe, RealStripe);
const stripePath = require.resolve('stripe');
require.cache[stripePath] = { id: stripePath, filename: stripePath, loaded: true, exports: FakeStripe };

const signals = require('../src/services/signals');
const otherApp = [];
const realCount = signals.count;
signals.count = (name, parts, ...rest) => { if (name === 'stripe_event_other_app') otherApp.push(parts[0]); return realCount(name, parts, ...rest); };

const { SCRIBEAI_PRODUCT } = require('../src/utils/stripeWebhook');
const router = require('../src/routes/subscriptions');
const express = require('express');

const signer = new RealStripe('sk_test_not_a_real_key');
const sub = (id, product, over = {}) => ({ id, customer: 'cus_shared', status: 'active', metadata: {}, items: { data: [{ price: { id: 'price_other', product } }] }, ...over });

async function withServer(fn) {
  const app = express();
  app.use('/api/subscriptions', router); // no JSON parser in front: the route reads the raw body like Stripe sends it
  const server = await new Promise((resolve) => { const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s)); });
  try { return await fn(async (type, object) => {
    const payload = JSON.stringify({ id: 'evt_test', object: 'event', type, data: { object } });
    const signature = signer.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET });
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/subscriptions/webhook/stripe`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature }, body: payload });
    return res.status;
  }); } finally { server.close(); }
}

test('older router webhook: another app\'s checkout, subscription, renewal or cancellation is skipped and leaves the table alone', async () => {
  h.resetDb(); otherApp.length = 0; retrieved = 0;
  h.db.subscriptions = [{ user_id: 'u1', stripe_subscription_id: 'sub_vibe', stripe_customer_id: 'cus_shared', status: 'active' }];
  const before = JSON.stringify(h.db.subscriptions);
  const vibe = sub('sub_vibe', 'prod_U5vpHSIsRxVExy', { status: 'trialing', metadata: { userId: 'u1' } }); // VibeCoder
  fixtures.sub_vibe = vibe;
  await withServer(async (post) => {
    assert.equal(await post('checkout.session.completed', { id: 'cs_vibe', mode: 'subscription', subscription: 'sub_vibe' }), 200);
    assert.equal(await post('customer.subscription.created', vibe), 200);
    assert.equal(await post('customer.subscription.updated', vibe), 200);
    assert.equal(await post('customer.subscription.deleted', vibe), 200);
    assert.equal(await post('invoice.payment_succeeded', { id: 'in_1', subscription: 'sub_vibe' }), 200);
  });
  assert.equal(retrieved, 2);
  assert.deepEqual(otherApp, ['checkout.session.completed', 'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted', 'invoice.payment_succeeded']);
  assert.equal(JSON.stringify(h.db.subscriptions), before);
});

test('older router webhook: ScribeAI\'s own checkout and cancellation are still handled', async () => {
  h.resetDb(); otherApp.length = 0;
  h.db.subscriptions = [{ user_id: 'u1', stripe_subscription_id: 'sub_ours', stripe_customer_id: 'cus_shared', status: 'active' }];
  const ours = sub('sub_ours', SCRIBEAI_PRODUCT, { metadata: { userId: 'u1' } });
  fixtures.sub_ours = ours;
  await withServer(async (post) => {
    assert.equal(await post('checkout.session.completed', { id: 'cs_ours', mode: 'subscription', subscription: 'sub_ours' }), 200);
    assert.equal(await post('customer.subscription.deleted', ours), 200);
  });
  assert.deepEqual(otherApp, []);
  assert.equal(h.db.subscriptions[0].status, 'cancelled');
});
