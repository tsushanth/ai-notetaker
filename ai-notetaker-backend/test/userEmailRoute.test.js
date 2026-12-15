'use strict';
// POST /api/admin/user-email/send-batch: the real router and the real cronAuth, with the sender replaced. No mail, no database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers/routeHarness');
const { makeDb, makeMail, makeLogger, row } = require('./helpers/userEmailFakes');
const { createUserEmailJobRoutes, runAllEnabled, RUN_BUDGET_MS } = require('../src/jobs/userEmailJobs');
const { createUserEmailCampaign } = require('../src/services/userEmailCampaign');

const C = 'winback-2026-12';
const SECRET = 'test-cron-secret-value';
const calls = [];
const service = {
  sendBatch: async (args) => { calls.push(['sendBatch', args]); if (args.campaign === 'boom') throw new Error('database said no about someone@inbox.example'); return { campaign: args.campaign, stopped: 'queue_empty', sent: ['row-1'] }; },
  sendTest: async (args) => { calls.push(['sendTest', args]); return args.to === 'bad' ? { ok: false, stopped: 'invalid_test_address' } : { ok: true, statusCode: 202 }; },
};
const app = h.makeApp({ '/api/admin/user-email': createUserEmailJobRoutes({ service }) });
let server;
test.before(async () => { server = await h.listen(app); });
test.after(() => server.close());
test.beforeEach(() => { calls.length = 0; process.env.CRON_SECRET_TOKEN = SECRET; });

async function post(body, headers = { Authorization: `Bearer ${SECRET}` }) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/user-email/send-batch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test('closed without the cron secret', async () => {
  for (const headers of [{}, { Authorization: 'Bearer wrong' }, { 'x-cron-token': 'wrong' }, { 'x-cloudscheduler': 'true' }, { Authorization: SECRET }]) {
    assert.equal((await post({ campaign: C }, headers)).status, 401);
  }
  delete process.env.CRON_SECRET_TOKEN;
  assert.equal((await post({ campaign: C })).status, 503);
  assert.equal((await post({ campaign: C }, {})).status, 503);
  assert.equal(calls.length, 0);
});

test('with the secret: a batch, with limit and dryRun passed through and a time budget', async () => {
  const r = await post({ campaign: C, limit: 5, dryRun: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { success: true, data: { campaign: C, stopped: 'queue_empty', sent: ['row-1'] } });
  assert.deepEqual(calls, [['sendBatch', { campaign: C, limit: 5, dryRun: true, deadlineMs: RUN_BUDGET_MS }]]);
  assert.ok(RUN_BUDGET_MS < 60_000, 'answers before the proxy gives up on the request');
  calls.length = 0;
  assert.equal((await post({ campaign: C }, { 'x-cron-token': SECRET })).status, 200);
  assert.deepEqual(calls, [['sendBatch', { campaign: C, limit: undefined, dryRun: false, deadlineMs: RUN_BUDGET_MS }]]);
});

test('testTo goes to sendTest and never to sendBatch', async () => {
  const ok = await post({ campaign: C, testTo: 'owner@inbox.example', dryRun: true, limit: 3 });
  assert.deepEqual([ok.status, ok.body.success], [200, true]);
  const bad = await post({ campaign: C, testTo: 'bad' });
  assert.deepEqual([bad.status, bad.body.success, bad.body.data.stopped], [409, false, 'invalid_test_address']);
  const empty = await post({ campaign: C, testTo: '' });
  assert.deepEqual(calls.map((c) => c[0]), ['sendTest', 'sendTest', 'sendTest'], 'an empty testTo is still a test, never a real batch');
  assert.equal(empty.status, 200);
});

test('unclear input is refused, not guessed at', async () => {
  for (const body of [{}, { campaign: '' }, { campaign: 7 }, { campaign: C, dryRun: 'false' }, { campaign: C, dryRun: 'true' }, { campaign: C, dryRun: 0 },
    { campaign: C, limit: 0 }, { campaign: C, limit: -3 }, { campaign: C, limit: '10' }, { campaign: C, limit: 2.5 }]) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  }
  assert.equal(calls.length, 0);
});

test('a failure answers 500 without the error text', async () => {
  const r = await post({ campaign: 'boom' });
  assert.equal(r.status, 500);
  assert.deepEqual(r.body, { success: false, error: 'User email batch failed' });
});

test('end to end with the real sender: the switch decides, through the endpoint too', async () => {
  const db = makeDb({ user_email_sends: [row(), row()], subscriptions: [] });
  const mail = makeMail();
  const env = {};
  const real = createUserEmailCampaign({ db, mail, logger: makeLogger(), getUser: async () => 'exists', env });
  const realApp = h.makeApp({ '/api/admin/user-email': createUserEmailJobRoutes({ service: real }) });
  const s = await h.listen(realApp);
  const go = async (body) => (await (await fetch(`http://127.0.0.1:${s.address().port}/api/admin/user-email/send-batch`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` }, body: JSON.stringify(body) })).json());
  try {
    assert.equal((await go({ campaign: C })).data.stopped, 'campaign_not_enabled');
    assert.equal((await go({ campaign: C, testTo: 'owner@inbox.example' })).data.stopped, 'campaign_not_enabled');
    assert.equal(mail.attempts.length, 0);
    env.USER_EMAIL_CAMPAIGNS = C;
    const dry = await go({ campaign: C, dryRun: true });
    assert.equal(dry.data.sent.length, 2);
    assert.equal(mail.attempts.length, 0);
    const sent = await go({ campaign: C });
    assert.deepEqual([sent.data.stopped, sent.data.sent.length, mail.sent.length], ['queue_empty', 2, 2]);
    assert.ok(!JSON.stringify([dry, sent]).includes('@'));
  } finally { s.close(); }
});

test('runAllEnabled runs each campaign in the switch, and nothing when it is unset', async () => {
  assert.deepEqual(await runAllEnabled({ service, env: {} }), []);
  assert.equal(calls.length, 0);
  const out = await runAllEnabled({ service, env: { USER_EMAIL_CAMPAIGNS: `${C}, boom ,other` } });
  assert.deepEqual(calls.map((c) => c[1].campaign), [C, 'boom', 'other']);
  assert.deepEqual(out.map((r) => r.stopped), ['queue_empty', 'error', 'queue_empty']);
});

test('app.js mounts the endpoint before the admin router, and starts no schedule for it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  const mine = src.indexOf("app.use('/api/admin/user-email', createUserEmailJobRoutes());");
  const admin = src.indexOf("app.use('/api/admin', adminRoutes);");
  assert.ok(mine > 0 && admin > mine, 'the admin router asks for an admin sign-in on everything under /api/admin, so this must come first');
  assert.ok(!/runAllEnabled|userEmailCampaign/.test(src), 'app.js must not send on its own');
  // node-cron is still not installed, so the schedule in creatorPayoutJobs.js does not run. If that changes, revisit the note in userEmailJobs.js.
  const pkg = require('../package.json');
  assert.equal(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).includes('node-cron'), false);
});
