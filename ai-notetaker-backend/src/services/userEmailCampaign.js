/**
 * One-off emails to existing app users (first use: campaign 'winback-2026-12'). Table: user_email_sends
 * (scripts/user-email-sends-2026-12-14.sql). Messages: utils/userEmailTemplates.js. Trigger: jobs/userEmailJobs.js.
 *
 * This code never decides who gets an email. It only works through rows somebody inserted into user_email_sends.
 *
 * Safety, in the order sendBatch checks it:
 *  1. Switch. USER_EMAIL_CAMPAIGNS must list the campaign (comma list). Unset or anything else: nothing is sent, so a
 *     deploy alone can never send.
 *  2. Daily cap. USER_EMAIL_DAILY_CAP (default 90; the SendGrid account allows 100 a day in total). Counted over EVERY
 *     campaign: rows with sent_at in the last 24 hours, plus rows another run holds in 'sending' right now.
 *  3. Claim. The backend runs on two machines, so two runs can overlap. A row is taken with ONE conditional UPDATE
 *     (status 'queued' -> 'sending' WHERE status is still 'queued', returning the rows it changed). Postgres lets only
 *     one of two overlapping UPDATEs change a given row; the other gets nothing back for it. The id list that UPDATE is
 *     given comes from a plain SELECT, which is only a suggestion of what to try: a run sends to the rows its own UPDATE
 *     returned and to no others. Rows are claimed a few at a time (CHUNK), so a machine that stops mid-run strands few.
 *     After claiming, the cap is counted again and the excess is handed back, which closes the gap between two runs that
 *     both counted before either claimed.
 *  4. Last look, per row, just before sending: the account still exists and has no paid subscription now. Otherwise
 *     the row becomes 'skipped' with the reason.
 *  5. Send, then 'sent' with SendGrid's message id, or 'failed' with the error class and status code.
 *
 * Retries: a failed row is tried again at most MAX_RETRIES more times, each at least RETRY_AFTER_MS after the last try
 * (so on a later day). A row left in 'sending' for over an hour (the machine stopped) is put back to 'queued' once; a
 * second time it is closed as failed. Known limit: if a machine stops after SendGrid accepted a message and before the
 * row was marked 'sent', that one person gets the email twice when the row is put back.
 *
 * Nothing here logs an email address or message text: counts, row ids and status codes only.
 */
const { logger: defaultLogger } = require('../utils/logger');
const { buildMessage, hasTemplate, sender, UNSUBSCRIBE_TAG } = require('../utils/userEmailTemplates');

const TABLE = 'user_email_sends';
const DEFAULT_DAILY_CAP = 90;
const DAY_MS = 24 * 3_600_000;
const STUCK_AFTER_MS = 3_600_000;
const RETRY_AFTER_MS = 20 * 3_600_000; // "a later day" for a job that runs about once a day
const MAX_RETRIES = 2;
const MAX_ATTEMPTS = 1 + MAX_RETRIES;
const CHUNK = 10;
const PAID_THROUGH_PERIOD = ['cancelled', 'grace_period']; // same meaning as middleware/subscription.js
// The account is refusing us (bad key, blocked, over the daily limit): stop the run, do not burn every row's attempts.
const ACCOUNT_LEVEL_STATUS = [401, 403, 429];

/** Campaign names switched on by USER_EMAIL_CAMPAIGNS (comma list). */
function enabledCampaigns(env = process.env) {
  return String(env.USER_EMAIL_CAMPAIGNS || '').split(',').map((s) => s.trim()).filter(Boolean);
}

function dailyCap(env = process.env) {
  const raw = String(env.USER_EMAIL_DAILY_CAP ?? '').trim();
  if (!/^\d+$/.test(raw)) return DEFAULT_DAILY_CAP; // unset or not a whole number: the default, never "no cap"
  return Number(raw);
}

/** The SendGrid request for one recipient. rowId is the queue row id, or 'test' for sendTest. */
function buildMail({ campaign, to, rowId, env = process.env }) {
  const message = buildMessage(campaign, env);
  if (!message) return null;
  const { from, replyTo } = sender(env);
  return {
    to,
    from,
    replyTo,
    subject: message.subject,
    text: message.text,
    html: message.html,
    categories: [campaign],
    customArgs: { campaign, row_id: String(rowId) },
    trackingSettings: {
      // Links must arrive exactly as written, and no tracking pixel.
      clickTracking: { enable: false, enableText: false },
      openTracking: { enable: false },
      // SendGrid puts the recipient's unsubscribe address where the tag is, adds List-Unsubscribe, and suppresses
      // people who unsubscribed (bounces and spam reports are suppressed by SendGrid in any case).
      subscriptionTracking: { enable: true, substitutionTag: UNSUBSCRIBE_TAG },
    },
  };
}

function isPaying(subscriptions, nowMs) {
  return (subscriptions || []).some((s) => {
    const end = s.current_period_end ? new Date(s.current_period_end).getTime() : null;
    if (s.status === 'active') return end === null || end > nowMs;
    return PAID_THROUGH_PERIOD.includes(s.status) && end !== null && end > nowMs;
  });
}

/** Error class and status code only: SendGrid's message text can quote the request, so it is never stored or logged. */
function describeSendError(error) {
  const status = Number(error?.code) || Number(error?.response?.statusCode) || null;
  const name = String(error?.constructor?.name || error?.name || 'Error').replace(/[^A-Za-z]/g, '').slice(0, 40) || 'Error';
  const netCode = !status && typeof error?.code === 'string' && /^[A-Z_]{3,30}$/.test(error.code) ? error.code : null;
  return { status, text: [name, status || netCode].filter(Boolean).join(' ') };
}

function defaultMail(env) {
  if (!env.SENDGRID_API_KEY) return null;
  const sgMail = require('@sendgrid/mail');
  sgMail.setApiKey(env.SENDGRID_API_KEY);
  return sgMail;
}

/**
 * deps (all optional, for tests): db (Supabase service client), mail ({ send(msg) }), getUser(userId) ->
 * 'exists' | 'gone' | 'unknown', now() -> ms, env, logger.
 */
function createUserEmailCampaign(deps = {}) {
  const env = deps.env || process.env;
  const log = deps.logger || defaultLogger;
  const now = deps.now || (() => Date.now());
  const iso = (ms) => new Date(ms).toISOString();
  const getDb = () => deps.db || require('../config/supabase').supabaseAdmin;
  let mailClient = deps.mail || null;
  const getMail = () => (mailClient = mailClient || defaultMail(env));

  /** Run one query; a database error becomes an exception that carries the error code only. */
  async function run(query, what) {
    const { data, count, error } = await query;
    if (error) throw Object.assign(new Error(`user_email_sends: ${what} failed (${error.code || 'no code'})`), { dbStep: what });
    return { data: data || [], count: count || 0 };
  }

  const getUser = deps.getUser || (async (userId) => {
    try {
      const { data, error } = await getDb().auth.admin.getUserById(userId);
      if (error) return error.status === 404 || /not.?found/i.test(String(error.code || error.message || '')) ? 'gone' : 'unknown';
      return data && data.user ? 'exists' : 'gone';
    } catch { return 'unknown'; }
  });

  /** Sent in the last 24 hours plus held in 'sending' right now, over every campaign. 'sending' is counted first so a
   *  row that moves to 'sent' between the two counts is counted twice (safe) and never missed. */
  async function usedToday() {
    const sending = await run(getDb().from(TABLE).select('id', { count: 'exact', head: true }).eq('status', 'sending'), 'count sending');
    const sent = await run(getDb().from(TABLE).select('id', { count: 'exact', head: true }).gte('sent_at', iso(now() - DAY_MS)), 'count sent');
    return sending.count + sent.count;
  }

  /** Ids worth trying next: queued rows first (oldest first), then failed rows that are due another try. */
  async function candidates(campaign, n) {
    const queued = await run(getDb().from(TABLE).select('id').eq('campaign', campaign).eq('status', 'queued')
      .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(n), 'pick queued');
    const ids = queued.data.map((r) => r.id);
    if (ids.length < n) {
      const retry = await run(getDb().from(TABLE).select('id').eq('campaign', campaign).eq('status', 'failed')
        .lt('attempts', MAX_ATTEMPTS).lt('claimed_at', iso(now() - RETRY_AFTER_MS))
        .order('claimed_at', { ascending: true }).order('id', { ascending: true }).limit(n - ids.length), 'pick retries');
      ids.push(...retry.data.map((r) => r.id));
    }
    return ids;
  }

  /** The claim: one conditional UPDATE. Only rows this statement changed come back, and only those may be sent. */
  async function claim(ids) {
    if (!ids.length) return [];
    const { data } = await run(getDb().from(TABLE).update({ status: 'sending', claimed_at: iso(now()) })
      .in('id', ids).in('status', ['queued', 'failed']).lt('attempts', MAX_ATTEMPTS)
      .select('id, user_id, email, attempts'), 'claim');
    return data;
  }

  /** Every status change after the claim is conditional on the row still being ours ('sending'). */
  const finish = (id, values, what) => run(getDb().from(TABLE).update(values).eq('id', id).eq('status', 'sending').select('id'), what);
  async function release(rows) {
    if (!rows.length) return;
    await run(getDb().from(TABLE).update({ status: 'queued' }).in('id', rows.map((r) => r.id)).eq('status', 'sending').select('id'), 'release');
  }

  /** Marking 'sent' matters most (a row left in 'sending' is sent again an hour later), so it is tried three times. */
  async function markSent(id, messageId) {
    let lastError;
    for (let i = 0; i < 3; i++) {
      try { return await finish(id, { status: 'sent', sent_at: iso(now()), sendgrid_message_id: messageId, error: null }, 'mark sent'); }
      catch (e) { lastError = e; }
    }
    throw lastError;
  }

  /** Why this row must not be sent now, or null. 'unknown' means the check itself failed: leave the row for later. */
  async function skipReason(row) {
    const user = await getUser(row.user_id);
    if (user === 'gone') return 'user_deleted';
    if (user !== 'exists') return 'unknown';
    const subs = await run(getDb().from('subscriptions').select('status, current_period_end').eq('user_id', row.user_id), 'read subscription');
    return isPaying(subs.data, now()) ? 'now_subscribed' : null;
  }

  /** Rows stuck in 'sending' for over an hour: back to 'queued' once, closed as failed the second time. */
  async function recoverStuck(campaign, dryRun) {
    const cutoff = iso(now() - STUCK_AFTER_MS);
    const stuck = () => getDb().from(TABLE);
    if (dryRun) {
      const first = await run(stuck().select('id').eq('campaign', campaign).eq('status', 'sending').eq('requeues', 0).lt('claimed_at', cutoff), 'read stuck');
      const again = await run(stuck().select('id').eq('campaign', campaign).eq('status', 'sending').gte('requeues', 1).lt('claimed_at', cutoff), 'read stuck');
      return { requeued: first.data.map((r) => r.id), closed: again.data.map((r) => r.id) };
    }
    const first = await run(stuck().update({ status: 'queued', requeues: 1 })
      .eq('campaign', campaign).eq('status', 'sending').eq('requeues', 0).lt('claimed_at', cutoff).select('id'), 'requeue stuck');
    const again = await run(stuck().update({ status: 'failed', attempts: MAX_ATTEMPTS, error: 'stuck_in_sending_twice' })
      .eq('campaign', campaign).eq('status', 'sending').gte('requeues', 1).lt('claimed_at', cutoff).select('id'), 'close stuck');
    return { requeued: first.data.map((r) => r.id), closed: again.data.map((r) => r.id) };
  }

  function gate(campaign) {
    if (typeof campaign !== 'string' || !campaign.trim()) return 'campaign_required';
    if (!enabledCampaigns(env).includes(campaign)) return 'campaign_not_enabled';
    if (!hasTemplate(campaign)) return 'unknown_campaign';
    return null;
  }

  /**
   * Work through up to `limit` queued rows of one campaign (sent, failed and skipped all count toward the limit), never
   * sending more than the daily cap allows.
   * dryRun: every read and every check, no send and no row change; the result says what a real run would do.
   * deadlineMs: stop claiming new rows after this long (the HTTP trigger uses it; call again to continue).
   */
  async function sendBatch({ campaign, limit, dryRun = false, deadlineMs } = {}) {
    const result = {
      campaign, dryRun: !!dryRun, cap: dailyCap(env), usedBefore: null, stopped: null,
      sent: [], failed: [], skipped: [], requeuedStuck: [], closedStuck: [],
    };
    const done = (stopped) => {
      result.stopped = stopped;
      log.info('User email batch finished', {
        campaign, dryRun: result.dryRun, stopped, cap: result.cap, usedBefore: result.usedBefore,
        sent: result.sent.length, failed: result.failed.length, skipped: result.skipped.length,
        requeuedStuck: result.requeuedStuck.length, closedStuck: result.closedStuck.length,
        failedRows: result.failed, skippedRows: result.skipped,
      });
      return result;
    };

    const blocked = gate(campaign); // (a) the switch, before anything else
    if (blocked) return done(blocked);
    if (!dryRun && !getMail()) return done('mail_not_configured');

    // No limit given: as many as the daily cap allows (skipped and failed rows do not use the cap up).
    const wanted = limit === undefined || limit === null ? Infinity : Math.floor(Number(limit));
    if (Number.isNaN(wanted) || wanted < 1) return done('invalid_limit');
    const startedAt = now();
    const outOfTime = () => deadlineMs > 0 && now() - startedAt >= deadlineMs;

    const stuck = await recoverStuck(campaign, dryRun);
    result.requeuedStuck = stuck.requeued;
    result.closedStuck = stuck.closed;

    result.usedBefore = await usedToday(); // (b) the daily cap
    if (result.usedBefore >= result.cap) return done('daily_cap_reached');

    if (dryRun) {
      const ids = await candidates(campaign, Math.min(wanted, result.cap - result.usedBefore));
      const { data: rows } = ids.length
        ? await run(getDb().from(TABLE).select('id, user_id, status').in('id', ids), 'read rows')
        : { data: [] };
      for (const row of rows) {
        const reason = await skipReason(row);
        if (reason === null) result.sent.push(row.id); // "sent" in a dry run means "would be sent"
        else if (reason === 'unknown') result.failed.push({ id: row.id, error: 'user_check_failed' });
        else result.skipped.push({ id: row.id, reason });
      }
      return done(rows.length ? 'dry_run' : 'nothing_queued');
    }

    let handled = 0; // rows this run closed (sent, failed or skipped)
    let emptyClaims = 0;
    for (;;) {
      if (handled >= wanted) return done('limit_reached');
      if (outOfTime()) return done('time_budget');
      const room = result.cap - await usedToday();
      if (room <= 0) return done('daily_cap_reached');

      const ids = await candidates(campaign, Math.min(CHUNK, room, wanted - handled));
      if (!ids.length) return done(handled ? 'queue_empty' : 'nothing_queued');
      let mine = await claim(ids); // (c) the atomic claim
      if (!mine.length) { // another run took every row we tried
        if (++emptyClaims >= 3) return done('rows_taken_by_another_run');
        continue;
      }

      // Count again now that our claim is visible: two runs that both counted before either claimed could together go
      // over the cap. Whoever counts last sees both claims and hands its excess back.
      const over = await usedToday() - result.cap;
      if (over > 0) {
        await release(mine.slice(Math.max(0, mine.length - over)));
        mine = mine.slice(0, Math.max(0, mine.length - over));
        if (!mine.length) return done('daily_cap_reached');
      }

      for (let i = 0; i < mine.length; i++) {
        const row = mine[i];
        const rest = () => mine.slice(i + 1);
        let reason;
        try { reason = await skipReason(row); } // (d) last look before sending
        catch (e) { await release([row, ...rest()]); throw e; }
        if (reason === 'unknown') { // could not check the account: nothing sent; counts as a failed try, retried on a later day
          await finish(row.id, { status: 'failed', attempts: (row.attempts || 0) + 1, error: 'user_check_failed' }, 'mark failed');
          result.failed.push({ id: row.id, error: 'user_check_failed' });
          handled++;
          continue;
        }
        if (reason) {
          await finish(row.id, { status: 'skipped', error: reason }, 'mark skipped');
          result.skipped.push({ id: row.id, reason });
          handled++;
          continue;
        }

        let response;
        try {
          response = await getMail().send(buildMail({ campaign, to: row.email, rowId: row.id, env })); // (e) send
        } catch (error) {
          const { status, text } = describeSendError(error);
          if (ACCOUNT_LEVEL_STATUS.includes(status)) {
            await release([row, ...rest()]);
            result.failed.push({ id: row.id, error: text });
            log.error('User email batch stopped: SendGrid refused the account', { campaign, status });
            return done('sendgrid_refused_account');
          }
          await finish(row.id, { status: 'failed', attempts: (row.attempts || 0) + 1, error: text }, 'mark failed');
          result.failed.push({ id: row.id, error: text });
          handled++;
          continue;
        }

        const first = Array.isArray(response) ? response[0] : response;
        const messageId = first?.headers?.['x-message-id'] || null;
        try {
          await markSent(row.id, messageId);
        } catch (e) {
          // The email left but the row still says 'sending'. Stop: carrying on could repeat this for every row.
          await release(rest()).catch(() => {});
          log.error('User email was sent but the row could not be marked sent; it will be sent again when it is requeued unless fixed by hand', { campaign, rowId: row.id });
          result.sent.push(row.id);
          return done('could_not_record_send');
        }
        result.sent.push(row.id);
        handled++;
      }
    }
  }

  /** The same message to one given address, for checking it in a real inbox. Does not read or write the queue. */
  async function sendTest({ campaign, to } = {}) {
    const blocked = gate(campaign);
    if (blocked) return { ok: false, campaign, stopped: blocked };
    if (typeof to !== 'string' || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(to.trim())) return { ok: false, campaign, stopped: 'invalid_test_address' };
    if (!getMail()) return { ok: false, campaign, stopped: 'mail_not_configured' };
    try {
      const response = await getMail().send(buildMail({ campaign, to: to.trim(), rowId: 'test', env }));
      const first = Array.isArray(response) ? response[0] : response;
      const out = { ok: true, campaign, stopped: null, statusCode: first?.statusCode || null, messageId: first?.headers?.['x-message-id'] || null };
      log.info('User email test sent', { campaign, statusCode: out.statusCode, messageId: out.messageId });
      return out;
    } catch (error) {
      const { status, text } = describeSendError(error);
      log.error('User email test failed', { campaign, status, error: text });
      return { ok: false, campaign, stopped: 'send_failed', statusCode: status, error: text };
    }
  }

  return { sendBatch, sendTest };
}

let shared = null;
const getShared = () => (shared = shared || createUserEmailCampaign());

module.exports = {
  sendBatch: (args) => getShared().sendBatch(args),
  sendTest: (args) => getShared().sendTest(args),
  createUserEmailCampaign, enabledCampaigns, dailyCap, buildMail, isPaying, describeSendError,
  TABLE, DEFAULT_DAILY_CAP, MAX_ATTEMPTS, CHUNK, STUCK_AFTER_MS, RETRY_AFTER_MS,
};
