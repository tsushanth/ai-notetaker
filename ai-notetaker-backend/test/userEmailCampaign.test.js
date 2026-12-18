'use strict';
// The user email campaign sender: no mail leaves this test (fake mail client) and no database is touched (in-memory fake).
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeDb, makeMail, makeLogger, row, sendgridError } = require('./helpers/userEmailFakes');
const { createUserEmailCampaign, enabledCampaigns, dailyCap, isPaying, describeSendError, CHUNK } = require('../src/services/userEmailCampaign');

const C = 'winback-2026-12';
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 14, 15, 0, 0);
const iso = (ms) => new Date(ms).toISOString();

/** A sender over fresh fakes. clock.ms can be moved by the test. */
function setup({ rows = [], subscriptions = [], env = {}, gone = [], unknown = [], mail, db } = {}) {
  const clock = { ms: T0 };
  const store = db || makeDb({ user_email_sends: rows, subscriptions });
  const outbox = mail || makeMail();
  const logger = makeLogger();
  const getUser = async (id) => (gone.includes(id) ? 'gone' : unknown.includes(id) ? 'unknown' : 'exists');
  const service = createUserEmailCampaign({ db: store, mail: outbox, logger, getUser, now: () => clock.ms, env: { USER_EMAIL_CAMPAIGNS: C, ...env } });
  return { service, db: store, mail: outbox, logger, clock, rows: store.tables.user_email_sends };
}
const byStatus = (rows) => rows.reduce((m, r) => ({ ...m, [r.status]: (m[r.status] || 0) + 1 }), {});
const recipients = (mail) => mail.sent.map((m) => m.to);

test('the switch: unset, empty or another campaign sends nothing and changes nothing', async () => {
  for (const value of [undefined, '', '   ', 'some-other-campaign', 'winback-2026-1', 'WINBACK-2026-12', 'true', '*']) {
    const s = setup({ rows: [row(), row(), row()], env: { USER_EMAIL_CAMPAIGNS: value } });
    const before = s.db.snapshot();
    const r = await s.service.sendBatch({ campaign: C });
    assert.equal(r.stopped, 'campaign_not_enabled', `value ${JSON.stringify(value)}`);
    assert.equal(s.mail.attempts.length, 0);
    assert.equal(s.db.snapshot(), before);
    assert.equal(s.db.stats.queries, 0, 'the switch is checked before the database is read');
    const t = await s.service.sendTest({ campaign: C, to: 'owner@inbox.example' });
    assert.deepEqual([t.ok, t.stopped], [false, 'campaign_not_enabled']);
    assert.equal(s.mail.attempts.length, 0);
  }
});

test('the switch is a comma list; a campaign without a template is refused even when listed', async () => {
  assert.deepEqual(enabledCampaigns({ USER_EMAIL_CAMPAIGNS: ' a , winback-2026-12,,b ' }), ['a', C, 'b']);
  assert.deepEqual(enabledCampaigns({}), []);
  const s = setup({ rows: [row({ campaign: 'made-up' })], env: { USER_EMAIL_CAMPAIGNS: `made-up,${C}` } });
  assert.equal((await s.service.sendBatch({ campaign: 'made-up' })).stopped, 'unknown_campaign');
  assert.equal((await s.service.sendBatch({})).stopped, 'campaign_required');
  assert.equal(s.mail.attempts.length, 0);
});

test('with the switch on, queued rows are sent once each, oldest first, and recorded', async () => {
  const rows = [row(), row(), row()];
  const s = setup({ rows });
  const r = await s.service.sendBatch({ campaign: C });
  assert.equal(r.stopped, 'queue_empty');
  assert.deepEqual(r.sent, rows.map((x) => x.id));
  assert.deepEqual(recipients(s.mail), rows.map((x) => x.email));
  for (const x of s.rows) {
    assert.equal(x.status, 'sent');
    assert.match(x.sendgrid_message_id, /^msg-\d+$/);
    assert.equal(x.sent_at, iso(T0));
  }
  const again = await s.service.sendBatch({ campaign: C });
  assert.equal(again.stopped, 'nothing_queued');
  assert.equal(s.mail.sent.length, 3);
});

test('each message carries the category, the custom args and the tracking settings', async () => {
  const s = setup({ rows: [row()] });
  await s.service.sendBatch({ campaign: C });
  const m = s.mail.sent[0];
  assert.deepEqual(m.categories, [C]);
  assert.deepEqual(m.customArgs, { campaign: C, row_id: s.rows[0].id });
  assert.deepEqual(m.trackingSettings, {
    clickTracking: { enable: false, enableText: false },
    openTracking: { enable: false },
    subscriptionTracking: { enable: true, substitutionTag: '[unsubscribe_url]' },
  });
});

test('limit caps one call', async () => {
  const s = setup({ rows: Array.from({ length: 25 }, () => row()) });
  const r = await s.service.sendBatch({ campaign: C, limit: 12 });
  assert.equal(r.stopped, 'limit_reached');
  assert.equal(s.mail.sent.length, 12);
  assert.deepEqual(byStatus(s.rows), { sent: 12, queued: 13 });
  for (const bad of [0, -1, 'x']) assert.equal((await s.service.sendBatch({ campaign: C, limit: bad })).stopped, 'invalid_limit');
  assert.equal(s.mail.sent.length, 12);
});

test('daily cap: default 90, read from USER_EMAIL_DAILY_CAP, never "no cap" on a bad value', () => {
  assert.equal(dailyCap({}), 90);
  assert.equal(dailyCap({ USER_EMAIL_DAILY_CAP: '40' }), 40);
  assert.equal(dailyCap({ USER_EMAIL_DAILY_CAP: '0' }), 0);
  for (const bad of ['', 'abc', '-5', '1e9', 'Infinity', '12.5']) assert.equal(dailyCap({ USER_EMAIL_DAILY_CAP: bad }), 90, bad);
});

test('daily cap holds across calls and across campaigns, over a rolling 24 hours', async () => {
  const other = (hoursAgo) => row({ campaign: 'older-campaign', status: 'sent', sent_at: iso(T0 - hoursAgo * HOUR) });
  const rows = [other(1), other(5), other(23), other(25), other(100), ...Array.from({ length: 20 }, () => row())];
  const s = setup({ rows, env: { USER_EMAIL_DAILY_CAP: '8' } });

  const first = await s.service.sendBatch({ campaign: C });
  assert.equal(first.usedBefore, 3, 'three rows of another campaign were sent in the last 24 hours');
  assert.equal(first.stopped, 'daily_cap_reached');
  assert.equal(s.mail.sent.length, 5);

  for (let i = 0; i < 3; i++) {
    const r = await s.service.sendBatch({ campaign: C, limit: 50 });
    assert.equal(r.stopped, 'daily_cap_reached');
  }
  assert.equal(s.mail.sent.length, 5, 'further calls the same day send nothing');

  s.clock.ms = T0 + 2 * HOUR; // the row sent 23 hours ago has now left the window: exactly one more
  await s.service.sendBatch({ campaign: C });
  assert.equal(s.mail.sent.length, 6);

  s.clock.ms = T0 + 25 * HOUR; // a day later only the send at +2h is still inside the window
  await s.service.sendBatch({ campaign: C });
  assert.equal(s.mail.sent.length, 13);
  assert.equal(new Set(recipients(s.mail)).size, 13);
});

test('a cap of 0 sends nothing', async () => {
  const s = setup({ rows: [row()], env: { USER_EMAIL_DAILY_CAP: '0' } });
  assert.equal((await s.service.sendBatch({ campaign: C })).stopped, 'daily_cap_reached');
  assert.equal(s.mail.attempts.length, 0);
});

test('rows another run holds in "sending" count toward the cap', async () => {
  const held = Array.from({ length: 4 }, () => row({ campaign: 'older-campaign', status: 'sending', claimed_at: iso(T0 - 60_000) }));
  const s = setup({ rows: [...held, ...Array.from({ length: 10 }, () => row())], env: { USER_EMAIL_DAILY_CAP: '6' } });
  await s.service.sendBatch({ campaign: C });
  assert.equal(s.mail.sent.length, 2);
});

test('two machines at once: no row is sent twice, every row is sent, the queue drains', async () => {
  for (let round = 0; round < 5; round++) {
    const db = makeDb({ user_email_sends: Array.from({ length: 60 }, () => row()), subscriptions: [] });
    const mail = makeMail();
    const a = setup({ db, mail, env: { USER_EMAIL_DAILY_CAP: '1000' } });
    const b = setup({ db, mail, env: { USER_EMAIL_DAILY_CAP: '1000' } });
    const c = setup({ db, mail, env: { USER_EMAIL_DAILY_CAP: '1000' } });
    const results = await Promise.all([a.service.sendBatch({ campaign: C }), b.service.sendBatch({ campaign: C }), c.service.sendBatch({ campaign: C })]);
    // A run that lost every claim three times in a row gives up; one more pass picks up whatever that left.
    await a.service.sendBatch({ campaign: C });
    const to = recipients(mail);
    assert.equal(new Set(to).size, to.length, 'an address received the message twice');
    assert.equal(to.length, 60);
    assert.deepEqual(byStatus(db.tables.user_email_sends), { sent: 60 });
    const claimedIds = results.flatMap((r) => r.sent);
    assert.equal(new Set(claimedIds).size, claimedIds.length, 'two runs reported the same row');
    assert.ok(results.filter((r) => r.sent.length > 0).length >= 2, 'the runs really overlapped');
  }
});

test('two machines at once never go over the daily cap together', async () => {
  for (const cap of [1, 7, CHUNK, 25]) {
    const db = makeDb({ user_email_sends: Array.from({ length: 80 }, () => row()), subscriptions: [] });
    const mail = makeMail();
    const runs = [0, 1, 2].map(() => setup({ db, mail, env: { USER_EMAIL_DAILY_CAP: String(cap) } }));
    await Promise.all(runs.map((r) => r.service.sendBatch({ campaign: C })));
    const to = recipients(mail);
    assert.ok(to.length <= cap, `cap ${cap}: sent ${to.length}`);
    assert.equal(new Set(to).size, to.length);
    assert.equal(db.tables.user_email_sends.filter((r) => r.status === 'sending').length, 0, 'nothing left claimed');
    // What overlapping runs handed back is sent by the next run, up to the cap and not beyond.
    await runs[0].service.sendBatch({ campaign: C });
    assert.equal(mail.sent.length, cap);
    assert.equal(new Set(recipients(mail)).size, cap);
  }
});

test('dry run sends nothing, changes nothing, and says what a real run would do', async () => {
  const paying = row();
  const deleted = row();
  const stuck = row({ status: 'sending', claimed_at: iso(T0 - 2 * HOUR) });
  const rows = [row(), paying, deleted, row(), stuck];
  const s = setup({ rows, subscriptions: [{ user_id: paying.user_id, status: 'active', current_period_end: null }], gone: [deleted.user_id] });
  const before = s.db.snapshot();
  const r = await s.service.sendBatch({ campaign: C, dryRun: true });
  assert.equal(r.stopped, 'dry_run');
  assert.equal(r.dryRun, true);
  assert.deepEqual(r.sent.slice().sort(), [rows[0].id, rows[3].id]);
  assert.deepEqual(r.skipped.slice().sort((x, y) => x.id.localeCompare(y.id)), [{ id: paying.id, reason: 'now_subscribed' }, { id: deleted.id, reason: 'user_deleted' }]);
  assert.deepEqual(r.requeuedStuck, [stuck.id]);
  assert.equal(s.mail.attempts.length, 0);
  assert.equal(s.db.snapshot(), before);
  assert.equal(s.db.stats.updates, 0);
  assert.ok(!JSON.stringify(r).includes('@'), 'the result holds row ids, never addresses');
});

test('dry run respects the limit and the cap', async () => {
  const sentToday = Array.from({ length: 4 }, () => row({ campaign: 'older-campaign', status: 'sent', sent_at: iso(T0 - HOUR) }));
  const s = setup({ rows: [...sentToday, ...Array.from({ length: 30 }, () => row())], env: { USER_EMAIL_DAILY_CAP: '10' } });
  assert.equal((await s.service.sendBatch({ campaign: C, dryRun: true })).sent.length, 6);
  assert.equal((await s.service.sendBatch({ campaign: C, dryRun: true, limit: 2 })).sent.length, 2);
  assert.equal(s.mail.attempts.length, 0);
});

test('a failed send is marked failed with the error class and status code, and retried at most twice, on later days', async () => {
  const bad = row();
  const good = row();
  const mail = makeMail({ fail: (m) => (m.to === bad.email ? sendgridError(500) : null) });
  const s = setup({ rows: [bad, good], mail });
  const stored = () => s.rows.find((r) => r.id === bad.id);

  const first = await s.service.sendBatch({ campaign: C });
  assert.deepEqual(first.failed, [{ id: bad.id, error: 'ResponseError 500' }]);
  assert.deepEqual([stored().status, stored().attempts, stored().error, stored().sent_at], ['failed', 1, 'ResponseError 500', null]);
  assert.equal(s.rows.find((r) => r.id === good.id).status, 'sent', 'one failure does not stop the others');

  await s.service.sendBatch({ campaign: C }); // same day: not retried
  s.clock.ms = T0 + 10 * HOUR;
  await s.service.sendBatch({ campaign: C });
  assert.equal(mail.attempts.filter((m) => m.to === bad.email).length, 1);

  s.clock.ms = T0 + 24 * HOUR; // next day: first retry
  await s.service.sendBatch({ campaign: C });
  await s.service.sendBatch({ campaign: C });
  assert.equal(stored().attempts, 2);
  s.clock.ms = T0 + 48 * HOUR; // second retry
  await s.service.sendBatch({ campaign: C });
  assert.equal(stored().attempts, 3);
  for (const day of [3, 4, 30]) { s.clock.ms = T0 + day * 24 * HOUR; await s.service.sendBatch({ campaign: C }); }
  assert.equal(mail.attempts.filter((m) => m.to === bad.email).length, 3, 'one try and two retries, then never again');
  assert.equal(stored().status, 'failed');
  assert.equal(mail.sent.length, 1);
});

test('a retry that works is recorded as sent', async () => {
  const flaky = row();
  let calls = 0;
  const mail = makeMail({ fail: () => (++calls === 1 ? Object.assign(new Error('socket hang up to someone@inbox.example'), { code: 'ECONNRESET' }) : null) });
  const s = setup({ rows: [flaky], mail });
  await s.service.sendBatch({ campaign: C });
  assert.deepEqual([s.rows[0].status, s.rows[0].error], ['failed', 'Error ECONNRESET']);
  s.clock.ms = T0 + 24 * HOUR;
  await s.service.sendBatch({ campaign: C });
  assert.deepEqual([s.rows[0].status, s.rows[0].attempts, s.rows[0].error], ['sent', 1, null]);
});

test('the stored error is a class and a code, never SendGrid\'s message text', () => {
  assert.deepEqual(describeSendError(sendgridError(400)), { status: 400, text: 'ResponseError 400' });
  assert.equal(describeSendError(new TypeError('bad address someone@inbox.example')).text, 'TypeError');
  assert.equal(describeSendError(Object.assign(new Error('x'), { code: 'weird value someone@inbox.example' })).text, 'Error');
  assert.equal(describeSendError(undefined).text, 'Error');
});

test('when SendGrid refuses the account (401, 403, 429) the run stops and no row loses an attempt', async () => {
  for (const status of [401, 403, 429]) {
    const mail = makeMail({ fail: () => sendgridError(status) });
    const s = setup({ rows: Array.from({ length: 15 }, () => row()), mail });
    const r = await s.service.sendBatch({ campaign: C });
    assert.equal(r.stopped, 'sendgrid_refused_account');
    assert.equal(mail.attempts.length, 1, 'stopped at the first refusal');
    assert.deepEqual(byStatus(s.rows), { queued: 15 });
    assert.ok(s.rows.every((x) => x.attempts === 0));
  }
});

test('skipped, with the reason, when the user is paying now or the account is gone', async () => {
  const active = row(); const noEnd = row(); const cancelledPaidThrough = row(); const grace = row();
  const expired = row(); const activeButLapsed = row(); const cancelledLapsed = row(); const deleted = row(); const free = row();
  const sub = (r, status, endOffsetHours) => ({ user_id: r.user_id, status, current_period_end: endOffsetHours === null ? null : iso(T0 + endOffsetHours * HOUR) });
  const s = setup({
    rows: [active, noEnd, cancelledPaidThrough, grace, expired, activeButLapsed, cancelledLapsed, deleted, free],
    subscriptions: [sub(active, 'active', 240), sub(noEnd, 'active', null), sub(cancelledPaidThrough, 'cancelled', 48), sub(grace, 'grace_period', 5),
      sub(expired, 'expired', -240), sub(activeButLapsed, 'active', -1), sub(cancelledLapsed, 'cancelled', -1)],
    gone: [deleted.user_id],
  });
  const r = await s.service.sendBatch({ campaign: C });
  const reason = (x) => { const st = s.rows.find((y) => y.id === x.id); return [st.status, st.error]; };
  for (const x of [active, noEnd, cancelledPaidThrough, grace]) assert.deepEqual(reason(x), ['skipped', 'now_subscribed']);
  assert.deepEqual(reason(deleted), ['skipped', 'user_deleted']);
  for (const x of [expired, activeButLapsed, cancelledLapsed, free]) assert.deepEqual(reason(x), ['sent', null]);
  assert.deepEqual(recipients(s.mail).sort(), [expired, activeButLapsed, cancelledLapsed, free].map((x) => x.email).sort());
  assert.equal(r.skipped.length, 5);
  assert.equal(isPaying([], T0), false);
  // Skipped rows stay skipped.
  s.clock.ms = T0 + 48 * HOUR;
  await s.service.sendBatch({ campaign: C });
  assert.equal(s.mail.sent.length, 4);
});

test('skipped rows do not use up the daily cap', async () => {
  const paying = Array.from({ length: 5 }, () => row());
  const s = setup({
    rows: [...paying, ...Array.from({ length: 5 }, () => row())],
    subscriptions: paying.map((p) => ({ user_id: p.user_id, status: 'active', current_period_end: null })),
    env: { USER_EMAIL_DAILY_CAP: '3' },
  });
  await s.service.sendBatch({ campaign: C });
  assert.deepEqual(byStatus(s.rows), { skipped: 5, sent: 3, queued: 2 });
});

test('when the account check itself fails, nothing is sent to that row and it is retried later like a failure', async () => {
  const x = row();
  const s = setup({ rows: [x, row()], unknown: [x.user_id] });
  const r = await s.service.sendBatch({ campaign: C });
  assert.deepEqual(r.failed, [{ id: x.id, error: 'user_check_failed' }]);
  assert.deepEqual([s.rows[0].status, s.rows[0].attempts], ['failed', 1]);
  assert.equal(s.mail.sent.length, 1);
});

test('a row stuck in "sending" for over an hour goes back to the queue once; the second time it is closed', async () => {
  const fresh = row({ status: 'sending', claimed_at: iso(T0 - 30 * 60_000) });
  const stuck = row({ status: 'sending', claimed_at: iso(T0 - 61 * 60_000) });
  const stuckAgain = row({ status: 'sending', claimed_at: iso(T0 - 5 * HOUR), requeues: 1 });
  const otherCampaign = row({ campaign: 'older-campaign', status: 'sending', claimed_at: iso(T0 - 5 * HOUR) });
  const s = setup({ rows: [fresh, stuck, stuckAgain, otherCampaign] });
  const r = await s.service.sendBatch({ campaign: C });
  const get = (x) => s.rows.find((y) => y.id === x.id);
  assert.deepEqual(r.requeuedStuck, [stuck.id]);
  assert.deepEqual(r.closedStuck, [stuckAgain.id]);
  assert.deepEqual([get(stuck).status, get(stuck).requeues], ['sent', 1]);
  assert.deepEqual([get(stuckAgain).status, get(stuckAgain).error], ['failed', 'stuck_in_sending_twice']);
  assert.equal(get(fresh).status, 'sending', 'a row claimed half an hour ago belongs to a run that may still be going');
  assert.equal(get(otherCampaign).status, 'sending', 'another campaign is left alone');
  assert.deepEqual(recipients(s.mail), [stuck.email]);
  for (const day of [1, 2, 3]) { s.clock.ms = T0 + day * 24 * HOUR; await s.service.sendBatch({ campaign: C }); }
  assert.equal(s.mail.sent.filter((m) => m.to === stuckAgain.email).length, 0, 'a row closed after being stuck twice is never retried');
});

test('the time budget stops a run between rows and leaves nothing claimed', async () => {
  const s = setup({ rows: Array.from({ length: 30 }, () => row()) });
  const realSend = s.mail.send.bind(s.mail);
  s.mail.send = async (m) => { s.clock.ms += 1000; return realSend(m); }; // each send "takes" a second
  const r = await s.service.sendBatch({ campaign: C, deadlineMs: 15_000 });
  assert.equal(r.stopped, 'time_budget');
  assert.equal(s.mail.sent.length, 2 * CHUNK, 'the run finishes the rows it holds, then stops before claiming more');
  assert.deepEqual(byStatus(s.rows), { sent: 20, queued: 10 });
});

test('a database error stops the run without sending to rows it could not check', async () => {
  const s = setup({ rows: Array.from({ length: 5 }, () => row()) });
  s.db.failWhen((table) => table === 'subscriptions');
  await assert.rejects(s.service.sendBatch({ campaign: C }), /read subscription failed/);
  assert.equal(s.mail.attempts.length, 0);
  assert.deepEqual(byStatus(s.rows), { queued: 5 });
});

test('if a sent row cannot be marked sent, the run stops there instead of repeating the problem', async () => {
  const s = setup({ rows: Array.from({ length: 5 }, () => row()) });
  s.db.failWhen((table, kind, values) => kind === 'update' && values.status === 'sent');
  const r = await s.service.sendBatch({ campaign: C });
  assert.equal(r.stopped, 'could_not_record_send');
  assert.equal(s.mail.sent.length, 1);
  assert.deepEqual(byStatus(s.rows), { sending: 1, queued: 4 });
  assert.ok(s.logger.lines.some((l) => l.level === 'error' && l.meta.rowId === s.rows[0].id));
});

test('without a mail client nothing is claimed', async () => {
  const db = makeDb({ user_email_sends: [row()], subscriptions: [] });
  const service = createUserEmailCampaign({ db, logger: makeLogger(), getUser: async () => 'exists', env: { USER_EMAIL_CAMPAIGNS: C } }); // no SENDGRID_API_KEY in env
  assert.equal((await service.sendBatch({ campaign: C })).stopped, 'mail_not_configured');
  assert.equal((await service.sendTest({ campaign: C, to: 'owner@inbox.example' })).stopped, 'mail_not_configured');
  assert.equal(db.stats.updates, 0);
});

test('sendTest sends the same message to one address and does not touch the queue', async () => {
  const s = setup({ rows: [row(), row()] });
  const before = s.db.snapshot();
  const r = await s.service.sendTest({ campaign: C, to: ' owner@inbox.example ' });
  assert.deepEqual(r, { ok: true, campaign: C, stopped: null, statusCode: 202, messageId: 'msg-1' });
  assert.equal(s.db.snapshot(), before);
  assert.equal(s.db.stats.queries, 0);
  const test_ = s.mail.sent[0];
  assert.equal(test_.to, 'owner@inbox.example');
  await s.service.sendBatch({ campaign: C, limit: 1 });
  const real = s.mail.sent[1];
  for (const k of ['from', 'replyTo', 'subject', 'text', 'html', 'categories', 'trackingSettings']) assert.deepEqual(test_[k], real[k], k);
  assert.deepEqual(test_.customArgs, { campaign: C, row_id: 'test' });
  for (const bad of [undefined, '', 'not-an-address', 'a@b', 'two@inbox.example, three@inbox.example', { email: 'x@inbox.example' }]) {
    assert.equal((await s.service.sendTest({ campaign: C, to: bad })).stopped, 'invalid_test_address');
  }
  assert.equal(s.mail.sent.length, 2);
});

test('nothing logged or returned contains an email address or message text', async () => {
  const paying = row(); const deleted = row(); const bad = row(); const unknown = row();
  const stuck = row({ status: 'sending', claimed_at: iso(T0 - 2 * HOUR) });
  const mail = makeMail({ fail: (m) => (m.to === bad.email ? sendgridError(400) : null) });
  const s = setup({
    rows: [row(), paying, deleted, bad, unknown, stuck, row()], mail,
    subscriptions: [{ user_id: paying.user_id, status: 'active', current_period_end: null }], gone: [deleted.user_id], unknown: [unknown.user_id],
  });
  const results = [
    await s.service.sendBatch({ campaign: C, dryRun: true }),
    await s.service.sendBatch({ campaign: C }),
    await s.service.sendTest({ campaign: C, to: 'owner@inbox.example' }),
    await s.service.sendTest({ campaign: C, to: 'not an address' }),
  ];
  const failing = setup({ rows: [row()], mail: makeMail({ fail: () => sendgridError(401) }) });
  results.push(await failing.service.sendBatch({ campaign: C }), await failing.service.sendTest({ campaign: C, to: 'owner@inbox.example' }));
  const broken = setup({ rows: [row()] });
  broken.db.failWhen((table, kind, values) => kind === 'update' && values.status === 'sent');
  results.push(await broken.service.sendBatch({ campaign: C }));

  const everything = s.logger.text() + failing.logger.text() + broken.logger.text() + JSON.stringify(results);
  assert.ok(s.logger.lines.length >= 3 && failing.logger.lines.length >= 2, 'the runs did log');
  assert.ok(!everything.includes('@'), 'an address was logged or returned');
  assert.ok(!/inbox\.example/.test(everything));
  for (const words of ['You tried ScribeAI', 'It is free', 'Unsubscribe', 'unsubscribe_url', 'does not contain a valid address']) assert.ok(!everything.includes(words), words);
  // The row ids, counts and status codes are there.
  assert.ok(everything.includes(bad.id) && everything.includes('ResponseError 400') && everything.includes('"status":401'));
  // Nothing was written to the stored error column beyond a short code.
  for (const x of s.rows) assert.ok(x.error === null || /^[A-Za-z_]+( \d{3}| [A-Z_]+)?$/.test(x.error), String(x.error));
});

test('another machine claims between this run\'s count and its claim: the recount hands the excess back', async () => {
  const rows = Array.from({ length: 20 }, () => row());
  const s = setup({ rows, env: { USER_EMAIL_DAILY_CAP: '5' } });
  let done = false;
  // Just before this run's claim executes, "the other machine" claims five different rows (it counted before us too).
  s.db.failWhen((table, kind, values) => {
    if (!done && kind === 'update' && values.status === 'sending') { done = true; for (const r of s.rows.slice(-5)) Object.assign(r, { status: 'sending', claimed_at: iso(T0) }); }
    return false;
  });
  const r = await s.service.sendBatch({ campaign: C });
  assert.equal(r.stopped, 'daily_cap_reached');
  assert.equal(s.mail.attempts.length, 0, 'together the two runs would have sent 10 with a cap of 5');
  assert.deepEqual(byStatus(s.rows), { queued: 15, sending: 5 });

  // Partly over: the other machine holds 3, so this run may keep 2 of its 5.
  const rows2 = Array.from({ length: 20 }, () => row());
  const t = setup({ rows: rows2, env: { USER_EMAIL_DAILY_CAP: '5' } });
  let once = false;
  t.db.failWhen((table, kind, values) => {
    if (!once && kind === 'update' && values.status === 'sending') { once = true; for (const x of t.rows.slice(-3)) Object.assign(x, { status: 'sending', claimed_at: iso(T0) }); }
    return false;
  });
  await t.service.sendBatch({ campaign: C });
  assert.equal(t.mail.sent.length, 2);
  assert.deepEqual(byStatus(t.rows), { sent: 2, queued: 15, sending: 3 });
});
