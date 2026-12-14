// A creator registers on the website (no sign-in, so creators.user_id is empty) and then signs in with the same email.
// The account must get the complimentary creator access without a visit to the creator dashboard.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers/routeHarness');
h.install();

const { linkCreatorByEmail, getSubscriptionStatus } = require('../src/middleware/subscription');
const app = h.makeApp({ '/api/subscriptions': require('../src/routes/subscriptions') });
let server;
test.before(async () => { server = await h.listen(app); });
test.after(() => server.close());
test.beforeEach(() => h.resetDb());

const creator = (over = {}) => ({ id: 'c1', email: 'maker@example.com', status: 'active', has_premium_access: true, user_id: null, created_at: new Date().toISOString(), ...over });

test('unlinked creator: no creator access until the account is linked by email', async () => {
  h.db.creators = [creator()];
  assert.notEqual((await getSubscriptionStatus('u1')).isCreator, true);
  assert.equal(await linkCreatorByEmail('u1', 'Maker@Example.com'), true);
  assert.equal(h.db.creators[0].user_id, 'u1');
  const status = await getSubscriptionStatus('u1');
  assert.equal(status.isCreator, true);
  assert.equal(status.reason, 'creator_grace_period');
});

test('does not link a different email, a look-alike email, or a row that is already linked', async () => {
  h.db.creators = [creator({ email: 'a_b@example.com' }), creator({ id: 'c2', email: 'taken@example.com', user_id: 'owner' })];
  assert.equal(await linkCreatorByEmail('u1', 'other@example.com'), false);
  assert.equal(await linkCreatorByEmail('u1', 'axb@example.com'), false);
  assert.equal(await linkCreatorByEmail('u1', 'taken@example.com'), false);
  assert.equal(await linkCreatorByEmail('u1', ''), false);
  assert.equal(h.db.creators[0].user_id, null);
  assert.equal(h.db.creators[1].user_id, 'owner');
  assert.equal(await linkCreatorByEmail('u1', 'a_b@example.com'), true);
});

test('an account that already has a creator row is not linked to a second one', async () => {
  h.db.creators = [creator({ id: 'c0', email: 'old@example.com', user_id: 'u1' }), creator()];
  assert.equal(await linkCreatorByEmail('u1', 'maker@example.com'), false);
  assert.equal(h.db.creators[1].user_id, null);
});

test('GET /access reports creator access for a linked creator', async () => {
  h.db.creators = [creator({ user_id: 'u1' })];
  const r = await h.call(server, 'GET', '/api/subscriptions/access', { user: 'u1' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.isCreator, true);
  assert.equal(r.body.data.hasAccess, true);
  assert.ok(r.body.data.creatorGracePeriodEnds);
  const free = await h.call(server, 'GET', '/api/subscriptions/access', { user: 'u2' });
  assert.equal(free.body.data.isCreator, false);
});
