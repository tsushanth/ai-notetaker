// Win-back offer: the tag rule, the holdout, the route, and Google Play's answer marking the offer as used.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers/routeHarness');
h.install();

const w = require('../src/services/winbackOffer');
const pp = require('../src/services/playPurchases');
const { readPurchase } = require('../src/utils/playVerify');

const NOW = new Date('2026-12-18T12:00:00.000Z');
const ago = (days) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const good = (over = {}) => ({ activeDays: 3, notes: 10, sawPaywall: false, errors: 0, everPaid: false, accountAgeDays: 30, internal: false, ...over });

// Fixed ids, one in each arm (holdoutArm is a pure hash, checked below).
const ids = Array.from({ length: 200 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`);
const OFFER = ids.find((id) => w.holdoutArm(id) === 'offer');
const HOLD = ids.find((id) => w.holdoutArm(id) === 'holdout');

test('holdout is deterministic and close to 25%', () => {
  for (const id of ids) assert.equal(w.holdoutArm(id), w.holdoutArm(id));
  const many = Array.from({ length: 4000 }, (_, i) => `user-${i}`);
  const share = many.filter((id) => w.holdoutArm(id) === 'holdout').length / many.length;
  assert.ok(share > 0.22 && share < 0.28, `holdout share ${share}`);
});

test('tag rule: 3+ active days AND (10+ notes OR saw the paywall), at most 1 error', () => {
  assert.equal(w.decide(OFFER, good(), null, 0, NOW).eligible, true);
  assert.equal(w.decide(OFFER, good({ notes: 0, sawPaywall: true }), null, 0, NOW).eligible, true);
  assert.equal(w.decide(OFFER, good({ errors: 1 }), null, 0, NOW).eligible, true);
  assert.equal(w.decide(OFFER, good({ activeDays: 2 }), null, 0, NOW).reason, 'not_frequent');
  assert.equal(w.decide(OFFER, good({ notes: 9 }), null, 0, NOW).reason, 'not_deep');
  assert.equal(w.decide(OFFER, good({ errors: 2 }), null, 0, NOW).reason, 'errors');
});

test('exclusions: payers, our own accounts, new accounts, used or expired offers, the daily cap', () => {
  assert.equal(w.decide(OFFER, good({ everPaid: true }), null, 0, NOW).reason, 'paid');
  assert.equal(w.decide(OFFER, good({ internal: true }), null, 0, NOW).reason, 'internal');
  assert.equal(w.decide(OFFER, good({ accountAgeDays: 6.9 }), null, 0, NOW).reason, 'account_too_new');
  assert.equal(w.decide(OFFER, good({ accountAgeDays: null }), null, 0, NOW).reason, 'account_too_new');
  assert.equal(w.decide(OFFER, good(), { arm: 'offer', accepted_at: ago(1) }, 0, NOW).reason, 'offer_used');
  assert.equal(w.decide(OFFER, good(), { arm: 'offer', purchase_offer_id: 'winback14' }, 0, NOW).reason, 'offer_used');
  assert.equal(w.decide(OFFER, good(), { arm: 'offer', first_shown_at: ago(31) }, 0, NOW).reason, 'already_offered');
  assert.equal(w.decide(OFFER, good(), { arm: 'offer', first_shown_at: ago(29) }, 99, NOW).eligible, true, 'shown before: the cap does not apply');
  assert.equal(w.decide(OFFER, good(), null, 10, NOW).reason, 'daily_cap');
  assert.equal(w.decide(OFFER, good(), null, 0, NOW, false).reason, 'off');
});

test('holdout accounts are tagged but never eligible; force_eligible skips the score but not the paid rule', () => {
  const d = w.decide(HOLD, good(), null, 0, NOW);
  assert.deepEqual([d.eligible, d.tagged, d.arm, d.reason], [false, true, 'holdout', 'holdout']);
  assert.equal(w.decide(HOLD, good({ activeDays: 0, notes: 0 }), { arm: 'holdout', force_eligible: true }, 0, NOW).eligible, true);
  assert.equal(w.decide(HOLD, good({ everPaid: true }), { arm: 'holdout', force_eligible: true }, 0, NOW).reason, 'paid');
});

function seed(userId, { days = 3, notes = 10, paywall = false, errors = 0 } = {}) {
  h.db.analytics_events = h.db.analytics_events || [];
  h.db.notes = h.db.notes || [];
  for (let i = 0; i < days; i++) h.db.analytics_events.push({ user_id: userId, event_name: 'session_start', created_at: ago(i + 1) });
  for (let i = 0; i < notes; i++) h.db.notes.push({ user_id: userId, created_at: ago(1) });
  if (paywall) h.db.analytics_events.push({ user_id: userId, event_name: 'paywall_viewed', created_at: ago(2) });
  for (let i = 0; i < errors; i++) h.db.analytics_events.push({ user_id: userId, event_name: 'processing_error', created_at: ago(2) });
}
const deps = (over = {}) => ({ db: { from: h.table }, getUser: async () => ({ created_at: ago(60), email: 'someone@example.com' }), now: NOW, env: {}, ...over });

test('eligibility end to end: offer arm is eligible and kept; holdout is stored with one holdout event', async () => {
  h.resetDb();
  h.db.offer_grants = []; h.db.offer_events = [];
  seed(OFFER); seed(HOLD);
  const a = await w.winbackEligibility(OFFER, deps());
  assert.deepEqual(a, { eligible: true, offerTag: 'winback14', arm: 'offer', reason: 'eligible' });
  const b = await w.winbackEligibility(HOLD, deps());
  assert.equal(b.eligible, false); assert.equal(b.reason, 'holdout');
  await w.winbackEligibility(HOLD, deps());
  assert.equal(h.db.offer_grants.length, 2);
  assert.equal(h.db.offer_events.filter((e) => e.event === 'holdout').length, 1);
});

test('eligibility: a paying account, our own account, an error-heavy account are not tagged', async () => {
  h.resetDb();
  h.db.offer_grants = []; h.db.offer_events = [];
  seed(OFFER);
  h.db.subscriptions = [{ user_id: OFFER, status: 'expired' }];
  assert.equal((await w.winbackEligibility(OFFER, deps())).reason, 'paid');
  h.db.subscriptions = [];
  h.db.play_purchases = [{ user_id: OFFER, token_hash: 'x' }];
  assert.equal((await w.winbackEligibility(OFFER, deps())).reason, 'paid');
  h.db.play_purchases = [];
  assert.equal((await w.winbackEligibility(OFFER, deps({ getUser: async () => ({ created_at: ago(60), email: 'T.Sushanth@gmail.com' }) }))).reason, 'internal');
  h.resetDb(); h.db.offer_grants = []; seed(OFFER, { errors: 2 });
  assert.equal((await w.winbackEligibility(OFFER, deps())).reason, 'errors');
  assert.equal(h.db.offer_grants.length, 0);
});

test('eligibility never throws: a failed lookup answers not eligible; WINBACK_OFFER=off turns it off', async () => {
  h.resetDb(); h.db.offer_grants = [];
  seed(OFFER);
  const r = await w.winbackEligibility(OFFER, deps({ getUser: async () => { throw new Error('down'); } }));
  assert.deepEqual([r.eligible, r.reason], [false, 'unknown_usage']);
  assert.equal((await w.winbackEligibility(OFFER, deps({ env: { WINBACK_OFFER: 'off' } }))).reason, 'off');
});

test('client events: shown sets first/last shown and the count; accepted marks the grant; unknown accounts are ignored', async () => {
  h.resetDb();
  h.db.offer_grants = [{ user_id: OFFER, offer_tag: 'winback14', arm: 'offer', shown_count: 0, first_shown_at: null }];
  h.db.offer_events = [];
  const d = { db: { from: h.table }, now: NOW };
  assert.equal(await w.recordClientEvent(OFFER, 'offer_shown', {}, d), true);
  assert.equal(await w.recordClientEvent(OFFER, 'offer_shown', {}, { ...d, now: new Date(NOW.getTime() + 1000) }), true);
  assert.equal(await w.recordClientEvent(OFFER, 'offer_accepted', { product: 'scribe_ai_yearly' }, d), true);
  const g = h.db.offer_grants[0];
  assert.equal(g.shown_count, 2); assert.equal(g.first_shown_at, NOW.toISOString()); assert.ok(g.accepted_at);
  assert.equal(await w.recordClientEvent(HOLD, 'offer_shown', {}, d), false);
  assert.equal(await w.recordClientEvent(OFFER, 'bogus', {}, d), false);
  assert.deepEqual(h.db.offer_events.map((e) => e.event), ['offer_shown', 'offer_shown', 'offer_accepted']);
});

test('Google Play: offerId is read from the line item; a winback14 purchase marks the offer used once', async () => {
  const v = readPurchase({ subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE', lineItems: [{ productId: 'scribe_ai_yearly', expiryTime: '2099-01-01T00:00:00Z', offerDetails: { basePlanId: 'yearly-base', offerId: 'winback14', offerTags: ['winback14'] } }] }, 'scribe_ai_yearly');
  assert.equal(v.offerId, 'winback14');
  assert.equal(readPurchase({ subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE', lineItems: [{ productId: 'scribe_ai_yearly', expiryTime: '2099-01-01T00:00:00Z', offerDetails: { basePlanId: 'yearly-base' } }] }, 'scribe_ai_yearly').offerId, null);

  h.resetDb();
  h.db.offer_grants = []; h.db.offer_events = []; h.db.play_purchases = [];
  const db = { from: h.table };
  await pp.remember(db, { token: 'tok-1', userId: OFFER, verification: { ...v, result: 'entitled' }, source: 'sync' });
  await pp.remember(db, { token: 'tok-1', userId: OFFER, verification: { ...v, result: 'entitled' }, source: 'recheck' });
  assert.equal(h.db.offer_grants.length, 1, 'an unscored buyer (older app) still gets a row');
  assert.equal(h.db.offer_grants[0].purchase_offer_id, 'winback14');
  assert.equal(h.db.offer_events.filter((e) => e.event === 'offer_started').length, 1);
  // Another offer (e.g. the free trial) is not the win-back offer.
  await pp.remember(db, { token: 'tok-2', userId: HOLD, verification: { ...v, offerId: 'free-trial-7d', result: 'entitled' }, source: 'sync' });
  assert.equal(h.db.offer_grants.length, 1);
});

test('route: sign-in required, answers the decision, validates events', async () => {
  const app = h.makeApp({ '/api/offers': require('../src/routes/offers') });
  const server = await h.listen(app);
  try {
    assert.equal((await h.call(server, 'GET', '/api/offers/winback')).status, 401);
    h.resetDb();
    const r = await h.call(server, 'GET', '/api/offers/winback', { user: OFFER });
    assert.equal(r.status, 200);
    assert.equal(r.body.success, true); assert.equal(r.body.offerTag, 'winback14'); assert.equal(r.body.eligible, false);
    assert.equal((await h.call(server, 'POST', '/api/offers/winback/events', { user: OFFER, body: { event: 'nope' } })).status, 400);
    assert.equal((await h.call(server, 'POST', '/api/offers/winback/events', { user: OFFER, body: { event: 'offer_shown' } })).status, 204);
  } finally { server.close(); }
});
