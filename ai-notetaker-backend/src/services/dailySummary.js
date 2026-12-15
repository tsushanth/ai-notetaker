'use strict';
/**
 * One answer to "how is the product doing today against yesterday": the last 24 hours and the 24 hours before them, side by
 * side. Usage (signups, people active, notes by source, AI requests), failures by feature, Haiku calls and fallbacks, model
 * spend, and the web upgrade funnel. Served by GET /api/admin/daily-summary.
 *
 * Reads existing tables only (feature_outcomes, notes, ai_content, llm_calls, subscription_metrics, the spend ledger, the
 * signal counters, the sign-in service's user list). Counts and names, never note text, emails or user ids. Our own test
 * accounts are left out where a row carries an account id. A section that cannot be read says so and the rest still answers.
 *
 * Two sections are per UTC day and not per rolling 24 hours, because their tables are: spend (llm_spend_daily) and the
 * signal counters (cost_counters, keys sig:*).
 */
const { fetchAll, listAuthUsers } = require('./adminStats');

const DAY = 86_400_000;
const FAILED = new Set(['server_error', 'abandoned']);
const HAIKU = /^claude-haiku-5-5/;
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** { current: f(rows in the last 24 h), previous: f(rows in the 24 h before) } for rows with a timestamp in `key`. */
function split(rows, key, now, f) {
  const cur = [], prev = [];
  for (const r of rows || []) {
    const t = Date.parse(r[key]);
    if (!Number.isFinite(t) || t > now + 60_000) continue; // a device clock in the future is not "today"
    if (t > now - DAY) cur.push(r); else if (t > now - 2 * DAY) prev.push(r);
  }
  return { current: f(cur), previous: f(prev) };
}

const tally = (rows, nameOf) => {
  const out = {};
  for (const r of rows) { const k = nameOf(r); if (k) out[k] = (out[k] || 0) + 1; }
  return out;
};

/** "POST /api/ai/summary" -> "summary"; other routes are not AI actions. */
const aiAction = (feature) => { const m = /^POST \/api\/ai\/([a-z0-9_-]+)/.exec(String(feature || '')); return m ? m[1] : null; };

function featureTable(rows) {
  const by = {};
  for (const r of rows) {
    const f = (by[r.feature] ||= { feature: r.feature, requests: 0, ok: 0, failed: 0, clientErrors: 0, refused: 0 });
    f.requests += 1;
    if (r.outcome === 'ok' || r.outcome === 'pending') f.ok += 1;
    else if (FAILED.has(r.outcome)) f.failed += 1;
    else if (r.outcome === 'client_error') f.clientErrors += 1;
    else f.refused += 1; // limit, paywall, sign-in
  }
  return Object.values(by);
}

/** Pure: plain arrays in, the summary out. Any input may be null (that section then reports "unavailable"). */
function buildSummary({ outcomes, notes, aiContent, llmCalls, metrics, authUsers, spendByDay, countersByDay, now = Date.now() }) {
  const na = { error: 'unavailable' };
  const sec = (input, f) => (input ? f(input) : na);

  return {
    generatedAt: new Date(now).toISOString(),
    windows: { current: { from: new Date(now - DAY).toISOString(), to: new Date(now).toISOString() }, previous: { from: new Date(now - 2 * DAY).toISOString(), to: new Date(now - DAY).toISOString() } },
    signups: sec(authUsers, (u) => split(u, 'created_at', now, (rows) => rows.length)),
    signIns: sec(authUsers, (u) => ({ usersWhoseLastSignInIsInTheLast24h: u.filter((x) => { const t = Date.parse(x.last_sign_in_at); return Number.isFinite(t) && t > now - DAY; }).length })),
    activeUsers: sec(outcomes, (o) => split(o, 'ts', now, (rows) => new Set(rows.map((r) => r.user_id).filter(Boolean)).size)),
    requests: sec(outcomes, (o) => split(o, 'ts', now, (rows) => rows.length)),
    notesBySource: sec(notes, (n) => split(n, 'created_at', now, (rows) => tally(rows, (r) => r.source_type || 'unknown'))),
    notesFormatting: sec(notes, (n) => split(n, 'created_at', now, (rows) => tally(rows, (r) => r.formatting_status || 'none'))),
    aiActions: sec(outcomes, (o) => split(o, 'ts', now, (rows) => {
      const out = {};
      for (const f of featureTable(rows)) { const a = aiAction(f.feature); if (a) out[a] = { requests: f.requests, ok: f.ok, failed: f.failed, refused: f.refused }; }
      return out;
    })),
    aiResultsStored: sec(aiContent, (a) => split(a, 'created_at', now, (rows) => tally(rows, (r) => r.content_type || 'unknown'))),
    failuresByFeature: sec(outcomes, (o) => split(o, 'ts', now, (rows) => featureTable(rows).filter((f) => f.failed > 0).sort((a, b) => b.failed - a.failed)
      .map((f) => ({ feature: f.feature, failed: f.failed, requests: f.requests })))),
    haiku: {
      ...sec(llmCalls, (c) => split(c.filter((r) => r.source === 'live' && HAIKU.test(r.model || '')), 'ts', now, (rows) => ({
        calls: rows.length, failed: rows.filter((r) => !r.ok).length, failedByStatus: tally(rows.filter((r) => !r.ok), (r) => String(r.status ?? 'no response')),
      }))),
      // Fallbacks to the default model per UTC day: "<feature>:<reason>" -> count (reason http-400 = request parameters rejected).
      fallbacksByUtcDay: sec(countersByDay, (days) => Object.fromEntries(Object.entries(days).map(([day, list]) => [day,
        Object.fromEntries(list.filter((x) => x.key.startsWith('sig:haiku_fallback:')).map((x) => [x.key.slice('sig:haiku_fallback:'.length), Number(x.n)]))]))),
    },
    llm: sec(llmCalls, (c) => split(c.filter((r) => r.source === 'live'), 'ts', now, (rows) => ({ calls: rows.length, failed: rows.filter((r) => !r.ok).length, byModel: tally(rows, (r) => r.model || 'unknown') }))),
    spendUsdByUtcDay: sec(spendByDay, (days) => Object.fromEntries(Object.entries(days).map(([day, rows]) => [day, {
      total: Math.round(rows.reduce((s, r) => s + Number(r.micro || 0), 0) / 100) / 10_000,
      byFeature: Object.fromEntries(rows.map((r) => [r.kind || 'unlabelled', { usd: Math.round(Number(r.micro || 0) / 100) / 10_000, calls: Number(r.calls || 0) }])),
    }]))),
    web: sec(metrics, (m) => split(m.filter((r) => r.platform === 'web'), 'created_at', now, (rows) => ({
      upgradePageVisits: rows.filter((r) => r.event_type === 'paywall_viewed').length,
      checkoutStarts: rows.filter((r) => r.event_type === 'purchase_initiated').length,
      checkoutCompletions: rows.filter((r) => r.event_type === 'purchase_completed').length,
      bySource: tally(rows, (r) => `${r.source || 'none'}:${r.event_type}`),
    }))),
    subscriptionEvents: sec(metrics, (m) => split(m, 'created_at', now, (rows) => tally(rows, (r) => `${r.platform || 'unknown'}:${r.event_type}`))),
    signalsByUtcDay: sec(countersByDay, (days) => Object.fromEntries(Object.entries(days).map(([day, list]) => [day, Object.fromEntries(list.map((x) => [x.key.replace(/^sig:/, ''), Number(x.n)]))]))),
  };
}

async function loadDailySummary({ db, store, now = Date.now() }) {
  const from = new Date(now - 2 * DAY).toISOString();
  const days = [utcDay(now), utcDay(now - DAY), utcDay(now - 2 * DAY)];
  const safe = (p) => p.then((v) => v, () => null);
  const perDay = async (f) => Object.fromEntries(await Promise.all(days.map(async (d) => [d, await f(d)])));

  const [outcomesRaw, notesRaw, aiContent, llmCalls, metrics, authUsers, spendByDay, countersByDay, testIdsRaw] = await Promise.all([
    safe(fetchAll(db, 'feature_outcomes', 'ts,feature,outcome,user_id', (q) => q.gte('ts', from))),
    safe(fetchAll(db, 'notes', 'user_id,source_type,formatting_status,created_at', (q) => q.gte('created_at', from))),
    safe(fetchAll(db, 'ai_content', 'content_type,created_at', (q) => q.gte('created_at', from))),
    safe(fetchAll(db, 'llm_calls', 'ts,source,model,ok,status', (q) => q.gte('ts', from))),
    safe(fetchAll(db, 'subscription_metrics', 'event_type,platform,source,created_at', (q) => q.gte('created_at', from))),
    safe(listAuthUsers(db)),
    safe(perDay((d) => store.spendGet(d))),
    safe(perDay((d) => store.get(d, 'sig:'))),
    safe(Promise.resolve(db.rpc('monitoring_test_user_ids')).then((r) => r?.data || [])),
  ]);
  const testIds = new Set((testIdsRaw || []).map((x) => (typeof x === 'string' ? x : x && (x.monitoring_test_user_ids || x.id))).filter(Boolean));
  const real = (rows) => rows && rows.filter((r) => !r.user_id || !testIds.has(r.user_id));
  return {
    ...buildSummary({ outcomes: real(outcomesRaw), notes: real(notesRaw), aiContent, llmCalls, metrics, authUsers: authUsers && authUsers.filter((u) => !testIds.has(u.id)), spendByDay, countersByDay, now }),
    testAccountsLeftOut: testIds.size,
  };
}

module.exports = { buildSummary, loadDailySummary, split, aiAction };
