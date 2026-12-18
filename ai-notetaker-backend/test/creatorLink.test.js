// A creator registers on the website (no sign-in, so creators.user_id is empty) and then signs in with the same email.
// The account must get the complimentary creator access without a visit to the creator dashboard, but only when the
// sign-in proves the address: email + password sign-up never checks it, so a matching email alone is not enough.
const test = require('node:test');
const assert = require('node:assert/strict');
// These tests are about the strict check, which is behind a switch (off in production until sign-in mail goes through Resend).
process.env.CREATOR_LINK_REQUIRE_PROOF = 'on';
const h = require('./helpers/routeHarness');
h.install();

// The creators router needs the real lookups; the harness only stubs one unrelated function.
const creatorServicePath = require.resolve('../src/services/creatorService');
const firstCreator = (match) => (h.db.creators || []).find(match) || null;
require.cache[creatorServicePath].exports = {
  getUserActiveRedemption: async () => null,
  getCreatorByUserId: async (userId) => firstCreator((c) => c.user_id === userId),
  getCreatorByEmail: async (email) => firstCreator((c) => c.email === email),
  registerCreatorFingerprints: async () => {},
};

const { linkCreatorByEmail: link, getSubscriptionStatus } = require('../src/middleware/subscription');
const { emailProof } = require('../src/utils/emailProof');
const linkCreatorByEmail = (userId, email) => link(userId, email, { proof: 'google' });
const app = h.makeApp({ '/api/subscriptions': require('../src/routes/subscriptions'), '/api/creators': require('../src/routes/creators') });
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

// ---- the address must be proven ----

test('no proof, no link: a matching email alone never links', async () => {
  h.db.creators = [creator()];
  assert.equal(await link('u1', 'maker@example.com'), false);
  assert.equal(await link('u1', 'maker@example.com', {}), false);
  assert.equal(await link('u1', 'maker@example.com', { proof: null }), false);
  assert.equal(h.db.creators[0].user_id, null);
});

test('GET /access: an email + password account with the creator\'s address stays Free and unlinked', async () => {
  h.db.creators = [creator()];
  const r = await h.call(server, 'GET', '/api/subscriptions/access', { user: 'squatter', email: 'maker@example.com' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.isCreator, false);
  assert.equal(h.db.creators[0].user_id, null);
});

test('GET /access: a sign-in that proves the address links the creator and gives creator access', async () => {
  h.db.creators = [creator()];
  const r = await h.call(server, 'GET', '/api/subscriptions/access', { user: 'u1', email: 'Maker@Example.com', emailProof: 'google' });
  assert.equal(r.body.data.isCreator, true);
  assert.equal(h.db.creators[0].user_id, 'u1');
});

test('POST /creators/login: unproven address is told how to confirm it and nothing is linked', async () => {
  h.db.creators = [creator()];
  const r = await h.call(server, 'POST', '/api/creators/login', { user: 'squatter', email: 'maker@example.com', body: {} });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'EMAIL_NOT_VERIFIED');
  assert.match(r.body.error, /Forgot password/);
  assert.equal(h.db.creators[0].user_id, null);
  // somebody with no creator record gets the usual answer, proven or not
  const none = await h.call(server, 'POST', '/api/creators/login', { user: 'u9', email: 'nobody@example.com', body: {} });
  assert.equal(none.status, 404);
});

test('POST /creators/login: proven address links; an already linked creator keeps working with any sign-in', async () => {
  h.db.creators = [creator()];
  const linked = await h.call(server, 'POST', '/api/creators/login', { user: 'u1', email: 'maker@example.com', emailProof: 'recovery', body: {} });
  assert.equal(linked.status, 200);
  assert.equal(h.db.creators[0].user_id, 'u1');
  const again = await h.call(server, 'POST', '/api/creators/login', { user: 'u1', email: 'maker@example.com', body: {} });
  assert.equal(again.status, 200);
  assert.equal(again.body.data.creator.id, 'c1');
});

test('POST /creators/login: a creator linked to one account is never moved to another account', async () => {
  h.db.creators = [creator({ user_id: 'owner' })];
  const r = await h.call(server, 'POST', '/api/creators/login', { user: 'other', email: 'maker@example.com', emailProof: 'google', body: {} });
  assert.equal(r.status, 404);
  assert.equal(h.db.creators[0].user_id, 'owner');
});

// ---- which sign-ins prove the address (utils/emailProof.js) ----

const supabaseToken = (payload) => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;
const supabaseReq = (amr, user = {}) => ({
  authMethod: 'supabase',
  token: supabaseToken({ amr: amr.map((method) => ({ method, timestamp: 1 })) }),
  user: { id: 'u1', email: 'maker@example.com', ...user },
});
const googleIdentity = (email = 'maker@example.com', extra = {}) => ({ provider: 'google', identity_data: { email, email_verified: true, ...extra } });

test('our own tokens: Google and a password set from the emailed link prove the address, a plain password does not', () => {
  const custom = (user) => ({ authMethod: 'custom_jwt', user: { id: 'u1', email: 'm@x.test', ...user } });
  assert.equal(emailProof(custom({ email_proof: 'google' })), 'google');
  assert.equal(emailProof(custom({ email_proof: 'recovery' })), 'recovery');
  assert.equal(emailProof(custom({})), null);
  assert.equal(emailProof(custom({ email_proof: 'whatever' })), null);
  // user_metadata is user-editable and is never read
  assert.equal(emailProof(custom({ user_metadata: { provider: 'google', email_proof: 'google' } })), null);
  assert.equal(emailProof({}), null);
  assert.equal(emailProof({ user: { id: 'u1', email_proof: 'google' } }), null);
});

test('Supabase sessions: password and anonymous do not prove the address', () => {
  assert.equal(emailProof(supabaseReq(['password'])), null);
  assert.equal(emailProof(supabaseReq(['password'], { user_metadata: { provider: 'google' }, identities: [{ provider: 'email', identity_data: { email: 'maker@example.com' } }] })), null);
  assert.equal(emailProof(supabaseReq(['anonymous'], { is_anonymous: true })), null);
  assert.equal(emailProof(supabaseReq([])), null);
  assert.equal(emailProof({ authMethod: 'supabase', token: 'not-a-jwt', user: { id: 'u1', email: 'a@b.c' } }), null);
});

test('Supabase sessions: Google/Apple with a matching identity, an emailed code or link, or a proven password do', () => {
  assert.equal(emailProof(supabaseReq(['oauth'], { identities: [googleIdentity('Maker@Example.com')] })), 'oauth');
  assert.equal(emailProof(supabaseReq(['oauth'], { identities: [{ provider: 'apple', identity_data: { email: 'maker@example.com' } }] })), 'oauth');
  assert.equal(emailProof(supabaseReq(['otp'])), 'emailed');
  assert.equal(emailProof(supabaseReq(['recovery'])), 'emailed');
  assert.equal(emailProof(supabaseReq(['password'], { app_metadata: { email_proven_at: '2026-12-14T00:00:00Z' } })), 'recovery');
});

test('Supabase sessions: an identity for another address, an unverified one, or a phone code do not', () => {
  assert.equal(emailProof(supabaseReq(['oauth'], { identities: [googleIdentity('someone-else@example.com')] })), null);
  assert.equal(emailProof(supabaseReq(['oauth'], { identities: [googleIdentity('maker@example.com', { email_verified: false })] })), null);
  assert.equal(emailProof(supabaseReq(['oauth'], { identities: [] })), null);
  assert.equal(emailProof(supabaseReq(['otp'], { phone: '15550100' })), null);
});

// ---- the switch (CREATOR_LINK_REQUIRE_PROOF), off in production for now ----

const withSwitch = async (value, fn) => {
  const before = process.env.CREATOR_LINK_REQUIRE_PROOF;
  process.env.CREATOR_LINK_REQUIRE_PROOF = value;
  try { await fn(); } finally { process.env.CREATOR_LINK_REQUIRE_PROOF = before; }
};

test('switch off: an email + password sign-in links the creator, as before the check existed', () => withSwitch('', async () => {
  h.db.creators = [creator()];
  const r = await h.call(server, 'GET', '/api/subscriptions/access', { user: 'u1', email: 'maker@example.com' });
  assert.equal(r.body.data.isCreator, true);
  assert.equal(h.db.creators[0].user_id, 'u1');
}));

test('switch off: the creator dashboard login links instead of answering EMAIL_NOT_VERIFIED', () => withSwitch('off', async () => {
  h.db.creators = [creator()];
  const r = await h.call(server, 'POST', '/api/creators/login', { user: 'u1', email: 'maker@example.com', body: {} });
  assert.equal(r.status, 200);
  assert.equal(h.db.creators[0].user_id, 'u1');
}));

test('switch off: a linked creator is still never moved, and an anonymous session never links', () => withSwitch('', async () => {
  const { creatorLinkProof } = require('../src/utils/emailProof');
  assert.equal(creatorLinkProof({ authMethod: 'supabase', user: { id: 'a', is_anonymous: true } }), null);
  assert.equal(creatorLinkProof({ authMethod: 'supabase', user: { id: 'u1', email: 'm@x.test' } }), 'not_required');
  assert.equal(creatorLinkProof({ authMethod: 'supabase', user: { id: 'u1', email: 'm@x.test' } }, { CREATOR_LINK_REQUIRE_PROOF: 'ON' }), null);
  h.db.creators = [creator({ user_id: 'owner' })];
  const r = await h.call(server, 'POST', '/api/creators/login', { user: 'other', email: 'maker@example.com', body: {} });
  assert.equal(r.status, 404);
  assert.equal(h.db.creators[0].user_id, 'owner');
}));
