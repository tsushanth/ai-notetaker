'use strict';
// Fakes for the user email campaign tests: an in-memory user_email_sends / subscriptions store that speaks the part of
// the Supabase query builder the service uses, a mail client that records instead of sending, and a logger that keeps
// everything it is given. (routeHarness.js has the shared database fake; its limit() and order() do nothing, and this
// service depends on both, so it gets its own.)
//
// Each query runs as ONE step, like one SQL statement, and only after yielding to the event loop, so two sendBatch calls
// started together really do interleave query by query.

const tick = () => new Promise((r) => setImmediate(r));

function makeDb(initial = {}) {
  const tables = { user_email_sends: [], subscriptions: [], ...initial };
  const stats = { queries: 0, updates: 0 };
  let failOn = null; // (table, kind, values) => true to make that query return an error

  function from(name) {
    const rows = (tables[name] = tables[name] || []);
    const q = { filters: [], orders: [], max: null, mutation: null, wantCount: false, head: false, returning: false };
    const add = (fn) => { q.filters.push(fn); return q; };
    q.select = (_cols, opts = {}) => { if (q.mutation) q.returning = true; if (opts.count) q.wantCount = true; if (opts.head) q.head = true; return q; };
    q.update = (values) => { q.mutation = values; return q; };
    q.eq = (c, v) => add((r) => r[c] === v);
    q.in = (c, vs) => add((r) => vs.includes(r[c]));
    q.lt = (c, v) => add((r) => r[c] != null && r[c] < v);
    q.gte = (c, v) => add((r) => r[c] != null && r[c] >= v);
    q.order = (c, { ascending = true } = {}) => { q.orders.push([c, ascending]); return q; };
    q.limit = (n) => { q.max = n; return q; };
    const exec = () => {
      stats.queries++;
      if (failOn && failOn(name, q.mutation ? 'update' : 'select', q.mutation)) return { data: null, count: null, error: { code: 'XX000', message: 'injected failure' } };
      let hit = rows.filter((r) => q.filters.every((f) => f(r)));
      for (const [c, asc] of q.orders.slice().reverse()) hit = hit.slice().sort((a, b) => (a[c] < b[c] ? -1 : a[c] > b[c] ? 1 : 0) * (asc ? 1 : -1));
      if (q.max != null) hit = hit.slice(0, q.max);
      if (q.mutation) { stats.updates++; for (const r of hit) Object.assign(r, q.mutation); }
      return { data: q.head ? null : hit.map((r) => ({ ...r })), count: q.wantCount ? hit.length : null, error: null };
    };
    q.then = (res, rej) => tick().then(exec).then(res, rej);
    return q;
  }

  return { from, tables, stats, failWhen: (fn) => { failOn = fn; }, snapshot: () => JSON.stringify(tables) };
}

let seq = 0;
/** A queue row. created_at rises with every call so "oldest first" is the order rows were made in. */
function row(over = {}) {
  seq++;
  const n = String(seq).padStart(4, '0');
  return {
    id: `row-${n}`, campaign: 'winback-2026-12', user_id: `user-${n}`, email: `person${n}@inbox.example`, status: 'queued',
    attempts: 0, requeues: 0, sendgrid_message_id: null, error: null,
    created_at: new Date(Date.UTC(2026, 11, 1, 0, 0, seq)).toISOString(), claimed_at: null, sent_at: null, ...over,
  };
}

/** Records every message. fail(msg) may return an error to throw for that message. */
function makeMail({ fail } = {}) {
  const sent = [];
  const attempts = [];
  return {
    sent, attempts,
    async send(msg) {
      await tick();
      attempts.push(msg);
      const error = fail ? fail(msg) : null;
      if (error) throw error;
      sent.push(msg);
      return [{ statusCode: 202, headers: { 'x-message-id': `msg-${sent.length}` } }, {}];
    },
  };
}

function makeLogger() {
  const lines = [];
  const at = (level) => (message, meta) => { lines.push({ level, message, meta }); };
  return { lines, info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug'), text: () => JSON.stringify(lines) };
}

/** What SendGrid's client throws for an HTTP error answer. */
function sendgridError(status) {
  const { ResponseError } = require('@sendgrid/helpers').classes;
  return new ResponseError({ headers: {}, status, statusText: 'refused', data: { errors: [{ message: 'does not contain a valid address: someone@inbox.example' }] } });
}

module.exports = { makeDb, makeMail, makeLogger, row, sendgridError, tick };
