// One Stripe account serves every app, so ScribeAI's webhook receives VibeBuild's, Meeting Mind's ... events too. Only
// subscriptions to ScribeAI's own product may change a ScribeAI row (utils/stripeWebhook.js isScribeSubscription).
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers/routeHarness');
h.install();
const { isScribeSubscription, SCRIBEAI_PRODUCT } = require('../src/utils/stripeWebhook');
const { handleStripeWebhook } = require('../src/routes/subscriptions');

const sub = (product, over = {}) => ({ id: 'sub_x', customer: 'cus_shared', status: 'active', metadata: {}, items: { data: [{ price: { id: 'price_other', product } }] }, ...over });

test('ScribeAI product, as an id or an expanded object, counts as ScribeAI', () => {
  assert.equal(isScribeSubscription(sub(SCRIBEAI_PRODUCT)), true);
  assert.equal(isScribeSubscription(sub({ id: SCRIBEAI_PRODUCT, name: 'Scribe AI Premium' })), true);
});

test('another app\'s product, no items, or nothing at all is not ScribeAI', () => {
  assert.equal(isScribeSubscription(sub('prod_U5vpHSIsRxVExy')), false); // VibeCoder
  assert.equal(isScribeSubscription({ id: 's', items: { data: [] } }), false);
  assert.equal(isScribeSubscription({}), false);
  assert.equal(isScribeSubscription(null), false);
});

test('one of our configured prices counts even on another product; extra products come from STRIPE_SCRIBEAI_PRODUCTS', () => {
  const s = sub('prod_new', { items: { data: [{ price: { id: 'price_ours', product: 'prod_new' } }] } });
  assert.equal(isScribeSubscription(s, { prices: ['price_ours'] }), true);
  assert.equal(isScribeSubscription(s, { env: { STRIPE_SCRIBEAI_PRODUCTS: 'prod_a, prod_new' } }), true);
  assert.equal(isScribeSubscription(s, { env: {} }), false);
});

test('another app\'s cancellation does not touch a ScribeAI row, even with the same customer', async () => {
  h.resetDb();
  h.db.subscriptions = [{ user_id: 'u1', stripe_subscription_id: 'sub_x', stripe_customer_id: 'cus_shared', status: 'active' }];
  await handleStripeWebhook({ type: 'customer.subscription.deleted', data: { object: sub('prod_U5vpHSIsRxVExy') } }, {});
  assert.equal(h.db.subscriptions[0].status, 'active');
  await handleStripeWebhook({ type: 'customer.subscription.deleted', data: { object: sub(SCRIBEAI_PRODUCT) } }, {});
  assert.equal(h.db.subscriptions[0].status, 'cancelled');
});

test('another app\'s new subscription, checkout or renewal is skipped without touching the table', async () => {
  h.resetDb();
  h.db.subscriptions = [{ user_id: 'u1', stripe_subscription_id: 'sub_mine', stripe_customer_id: 'cus_shared', status: 'active' }];
  const before = JSON.stringify(h.db.subscriptions);
  const other = sub('prod_U5vpHSIsRxVExy', { id: 'sub_vibe', status: 'trialing', metadata: { userId: 'u1' } });
  let retrieved = 0;
  const stripe = { subscriptions: { retrieve: async () => { retrieved++; return other; } } };
  await handleStripeWebhook({ type: 'customer.subscription.created', data: { object: other } }, stripe);
  await handleStripeWebhook({ type: 'customer.subscription.updated', data: { object: other } }, stripe);
  await handleStripeWebhook({ type: 'checkout.session.completed', data: { object: { mode: 'subscription', subscription: 'sub_vibe' } } }, stripe);
  await handleStripeWebhook({ type: 'invoice.payment_succeeded', data: { object: { subscription: 'sub_vibe', amount_paid: 900 } } }, stripe);
  assert.equal(retrieved, 2);
  assert.equal(JSON.stringify(h.db.subscriptions), before);
});
