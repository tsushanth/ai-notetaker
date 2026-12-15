const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { resolvePriceId, planForPriceId, listPlanPrices, cleanSource, hasRunningSubscription } = require('../src/utils/stripeCheckout');
const { mapStripeStatus, stripePeriod, invoiceSubscriptionId } = require('../src/utils/stripeWebhook');

const PRICES = { monthly: 'price_m', yearly: 'price_y' };
const routes = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'subscriptions.js'), 'utf8');

function fakeStripe(byId) {
  const calls = [];
  return {
    calls,
    prices: {
      retrieve: async (id, opts) => {
        calls.push({ id, opts });
        const p = byId[id];
        if (!p) { const e = new Error('No such price'); e.code = 'resource_missing'; throw e; }
        return p;
      },
      list: async () => { throw new Error('the account-wide list must not be used'); },
    },
  };
}
const monthly = { id: 'price_m', active: true, unit_amount: 999, currency: 'usd', recurring: { interval: 'month', interval_count: 1 }, product: { name: 'Scribe AI Premium', description: 'Monthly' } };
const yearly = { id: 'price_y', active: true, unit_amount: 2999, currency: 'usd', recurring: { interval: 'year', interval_count: 1 }, product: { name: 'Scribe AI Premium', description: null } };

test('prices are read by configured id, so other products in the Stripe account cannot push them out of the answer', async () => {
  const s = fakeStripe({ price_m: monthly, price_y: yearly });
  const out = await listPlanPrices({ stripe: s, prices: PRICES });
  assert.deepEqual(s.calls.map((c) => c.id), ['price_m', 'price_y']);
  assert.deepEqual(out.map((p) => [p.plan, p.id, p.amount, p.currency, p.interval]), [
    ['monthly', 'price_m', 999, 'usd', 'month'],
    ['yearly', 'price_y', 2999, 'usd', 'year'],
  ]);
});

test('an archived or unreadable price is left out and reported, never shown with a made-up amount', async () => {
  const logs = [];
  const s = fakeStripe({ price_m: { ...monthly, active: false } });
  const out = await listPlanPrices({ stripe: s, prices: PRICES, log: (m, meta) => logs.push([m, meta.plan]) });
  assert.deepEqual(out, []);
  assert.deepEqual(logs.map((l) => l[1]), ['monthly', 'yearly']);
});

test('a product that was deleted or not expanded still gives a plan name', async () => {
  const s = fakeStripe({ price_m: { ...monthly, product: 'prod_1' }, price_y: { ...yearly, product: { deleted: true } } });
  const out = await listPlanPrices({ stripe: s, prices: PRICES });
  assert.deepEqual(out.map((p) => p.name), ['Monthly', 'Yearly']);
});

test('GET /stripe/prices uses the by-id reader, not stripe.prices.list', () => {
  const block = routes.slice(routes.indexOf("router.get('/stripe/prices'"), routes.indexOf("router.post('/track/web'"));
  assert.match(block, /listPlanPrices\(/);
  assert.doesNotMatch(block, /prices\.list\(/);
});

test('checkout charges only a configured ScribeAI price: an unknown client price id falls back to the plan', () => {
  assert.equal(resolvePriceId({ plan: 'yearly', priceId: undefined, prices: PRICES }), 'price_y');
  assert.equal(resolvePriceId({ plan: 'monthly', priceId: undefined, prices: PRICES }), 'price_m');
  assert.equal(resolvePriceId({ plan: undefined, priceId: undefined, prices: PRICES }), 'price_m');
  assert.equal(resolvePriceId({ plan: 'monthly', priceId: 'price_y', prices: PRICES }), 'price_y'); // the Settings page sends the id
  assert.equal(resolvePriceId({ plan: 'yearly', priceId: 'price_of_another_product', prices: PRICES }), 'price_y');
  assert.equal(resolvePriceId({ plan: 'monthly', priceId: 'price_stale', prices: PRICES }), 'price_m');
  assert.match(routes, /const selectedPriceId = resolvePriceId\(/);
  assert.doesNotMatch(routes, /selectedPriceId = priceId \|\|/);
});

test('planForPriceId names the plan of a configured price', () => {
  assert.equal(planForPriceId('price_y', PRICES), 'yearly');
  assert.equal(planForPriceId('price_m', PRICES), 'monthly');
  assert.equal(planForPriceId('price_x', PRICES), null);
  assert.equal(planForPriceId(undefined, PRICES), null);
});

test('a source tag is lower-cased and limited to a safe shape', () => {
  assert.equal(cleanSource('winback-email'), 'winback-email');
  assert.equal(cleanSource(' Winback_Email.2 '), 'winback_email.2');
  for (const bad of ['', ' ', '-x', 'a b', 'a/b', '<script>', 'x'.repeat(65), null, undefined, 5, {}]) assert.equal(cleanSource(bad), null);
});

test('every Stripe status becomes a value the subscriptions.status CHECK accepts', () => {
  const allowed = ['active', 'cancelled', 'expired', 'grace_period', 'pending'];
  const expected = {
    active: 'active', trialing: 'active', past_due: 'grace_period', incomplete: 'pending',
    canceled: 'expired', unpaid: 'expired', incomplete_expired: 'expired', paused: 'expired', something_new: 'expired',
  };
  for (const [stripeStatus, ours] of Object.entries(expected)) {
    assert.equal(mapStripeStatus(stripeStatus), ours, stripeStatus);
    assert.ok(allowed.includes(mapStripeStatus(stripeStatus)));
  }
  // The raw Stripe status must not reach the column any more.
  assert.doesNotMatch(routes.slice(routes.indexOf("router.post('/stripe/sync'")), /\? 'active' : (stripeSubscription|subscription)\.status/);
});

test('the paid period is read from the subscription, or from its item on newer Stripe API versions', () => {
  assert.deepEqual(stripePeriod({ current_period_start: 10, current_period_end: 20 }), { start: 10, end: 20 });
  assert.deepEqual(stripePeriod({ items: { data: [{ current_period_start: 11, current_period_end: 21 }] } }), { start: 11, end: 21 });
  assert.deepEqual(stripePeriod({ items: { data: [] } }), { start: null, end: null });
  assert.deepEqual(stripePeriod(null), { start: null, end: null });
});

test('an invoice names its subscription in the old and the new shape', () => {
  assert.equal(invoiceSubscriptionId({ subscription: 'sub_1' }), 'sub_1');
  assert.equal(invoiceSubscriptionId({ subscription: { id: 'sub_2' } }), 'sub_2');
  assert.equal(invoiceSubscriptionId({ parent: { subscription_details: { subscription: 'sub_3' } } }), 'sub_3');
  assert.equal(invoiceSubscriptionId({}), null);
});

test('the funnel is recorded with the source: visit (public route), checkout start, finished checkout, money collected', () => {
  const visit = routes.slice(routes.indexOf("router.post('/track/web'"), routes.indexOf('// Stripe Customer Portal'));
  assert.match(visit, /optionalAuth/);
  assert.match(visit, /body\.eventType !== 'paywall_viewed'/);
  assert.match(visit, /'paywall_viewed', 'web', cleanSource\(body\.source\)/);
  assert.match(routes, /'purchase_initiated', 'web', source,/);
  assert.match(routes, /'purchase_completed', 'web', cleanSource\(subscription\.metadata\?\.source\)/);
  assert.match(routes, /'subscription_renewed', 'web', cleanSource\(sub\.metadata\?\.source\)/);
  // the source travels on the Stripe subscription, which is what the signed webhook reads back
  assert.match(routes, /metadata: \{ userId, platform: 'web', \.\.\.\(source && \{ source \}\) \}/);
});

test('checkout is refused for an account that already has a running subscription, from any platform', () => {
  const now = Date.parse('2026-12-14T00:00:00Z');
  assert.equal(hasRunningSubscription({ status: 'active', platform: 'android', current_period_end: null }, now), true);
  assert.equal(hasRunningSubscription({ status: 'active', platform: 'ios', current_period_end: '2027-01-01T00:00:00Z' }, now), true);
  assert.equal(hasRunningSubscription({ status: 'active', platform: 'web', current_period_end: '2026-12-01T00:00:00Z' }, now), false);
  for (const status of ['expired', 'cancelled', 'pending', 'grace_period']) {
    assert.equal(hasRunningSubscription({ status, current_period_end: '2027-01-01T00:00:00Z' }, now), false, status);
  }
  assert.equal(hasRunningSubscription(null, now), false);
  const checkout = routes.slice(routes.indexOf("router.post('/stripe/checkout'"), routes.indexOf("router.get('/stripe/prices'"));
  assert.ok(checkout.indexOf('hasRunningSubscription(existingSubscription)') < checkout.indexOf('getOrCreateCustomer('), 'refused before anything is created in Stripe');
  assert.match(checkout, /status\(409\)[\s\S]{0,80}ALREADY_SUBSCRIBED/);
});
