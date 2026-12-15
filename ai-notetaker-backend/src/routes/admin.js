// Admin-only product and LLM health. All routes need a valid sign-in (401 otherwise, so the web app can send the user back to
// login) and an allowlisted email (404 otherwise). Read-only except POST /llm-probe, which makes one tiny provider request.
const express = require('express');
const { authenticate } = require('../middleware/auth');
const { adminOnly } = require('../middleware/adminOnly');
const { supabaseAdmin } = require('../config/supabase');
const { PRICING } = require('../config/openai');
const { logger } = require('../utils/logger');
const { getMonitor } = require('../services/llmMonitor');
const { summarize } = require('../services/llmHealth');
const { loadStats, attentionItems, fetchAll } = require('../services/adminStats');

const router = express.Router();
router.use(authenticate, adminOnly);

const clamp = (v, lo, hi, dflt) => Math.min(hi, Math.max(lo, Math.round(Number(v)) || dflt));

async function loadLlm(hours) {
  const from = new Date(Date.now() - Math.max(hours, 1) * 3_600_000).toISOString();
  const rows = await fetchAll(supabaseAdmin, 'llm_calls', 'ts,source,model,ok,status,error_type,error_message,latency_ms,input_tokens,output_tokens', (q) => q.gte('ts', from));
  return summarize(rows, { hours, pricing: PRICING });
}

router.get('/llm-health', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json({ success: true, data: await loadLlm(clamp(req.query.hours, 1, 720, 24)) });
  } catch (e) {
    logger.error('admin llm-health failed', { error: e.message });
    res.status(500).json({ success: false, error: 'Could not load LLM health' });
  }
});

router.post('/llm-probe', async (req, res) => {
  const monitor = getMonitor();
  if (!monitor) return res.status(503).json({ success: false, error: 'LLM monitor is not running' });
  try {
    const row = await monitor.probe();
    res.json({ success: true, data: { ok: row.ok, latencyMs: row.latency_ms, status: row.status, errorType: row.error_type } });
  } catch (e) {
    res.status(500).json({ success: false, error: 'Probe failed to run' });
  }
});

router.get('/stats', async (req, res) => {
  try {
    const data = await loadStats({ db: supabaseAdmin, days: clamp(req.query.days, 7, 90, 30) });
    res.set('Cache-Control', 'no-store').json({ success: true, data });
  } catch (e) {
    logger.error('admin stats failed', { error: e.message });
    res.status(500).json({ success: false, error: 'Could not load stats' });
  }
});

// One call for the page: product usage, LLM health, system checks and what needs attention.
router.get('/overview', async (req, res) => {
  const days = clamp(req.query.days, 7, 90, 30);
  const hours = clamp(req.query.hours, 1, 720, 24);
  const dbStart = Date.now();
  const [statsR, llmR, dbR] = await Promise.allSettled([
    loadStats({ db: supabaseAdmin, days }),
    loadLlm(hours),
    supabaseAdmin.from('notes').select('id', { head: true, count: 'exact' }).limit(1),
  ]);
  const dbOk = dbR.status === 'fulfilled' && !dbR.value.error;
  const stats = statsR.status === 'fulfilled' ? statsR.value : null;
  const llm = llmR.status === 'fulfilled' ? llmR.value : null;
  const checks = [
    { name: 'API', level: 'ok', detail: `up ${Math.round(process.uptime() / 60)} min on this machine` },
    { name: 'Database', level: dbOk ? 'ok' : 'down', detail: dbOk ? 'reachable' : 'query failed', ms: Date.now() - dbStart },
    llm
      ? { name: 'LLM provider (Claude)', level: { ok: 'ok', degraded: 'warn', down: 'down', unknown: 'off' }[llm.status], detail: llm.statusReason, ms: llm.latency.p50 ?? undefined }
      : { name: 'LLM provider (Claude)', level: 'off', detail: 'health data unavailable (is the llm_calls table there?)' },
  ];
  if (!stats) logger.error('admin overview: stats failed', { error: statsR.reason?.message });
  if (!llm) logger.error('admin overview: llm failed', { error: llmR.reason?.message });
  res.set('Cache-Control', 'no-store').json({
    success: true,
    data: { checks, stats, llm, attention: attentionItems({ recordings: stats?.recordings, llm, signupsByDay: stats?.users?.signupsByDay }) },
  });
});

// The last 24 hours against the 24 hours before: signups, people active, notes by source, AI requests, failures by feature,
// Haiku calls and fallbacks, spend, and the web upgrade funnel (services/dailySummary.js). Counts only.
router.get('/daily-summary', async (req, res) => {
  try {
    const { loadDailySummary } = require('../services/dailySummary');
    const data = await loadDailySummary({ db: supabaseAdmin, store: require('../services/costGuard').getStore() });
    res.set('Cache-Control', 'no-store').json({ success: true, data });
  } catch (e) {
    logger.error('admin daily-summary failed', { error: e.message });
    res.status(500).json({ success: false, error: 'Could not load the daily summary' });
  }
});

// Read-only: how the stored subscriptions stand against store verification. Counts only (no ids, emails or tokens).
// `heldOnTrust` = rows that grant access today without a store check; `wouldRefuse` = new claims logged while SUBSCRIPTION_VERIFY_MODE=log
// that enforcement would have held back.
router.get('/subscription-trust', async (req, res) => {
  try {
    const rows = await fetchAll(supabaseAdmin, 'subscriptions', 'platform,status,is_trial,current_period_end,metadata');
    const now = Date.now();
    const out = {};
    for (const r of rows) {
      const grants = ['active', 'grace_period'].includes(r.status) || (r.status === 'cancelled' && Date.parse(r.current_period_end) > now);
      const k = `${r.platform}:${r.status}`;
      const o = (out[k] = out[k] || { rows: 0, verified: 0, heldOnTrust: 0, wouldRefuse: 0 });
      o.rows += 1;
      if (r.metadata?.verified) o.verified += 1;
      else if (grants) o.heldOnTrust += 1;
      if (r.metadata?.would_refuse) o.wouldRefuse += 1;
    }
    const { trustConfig, effectiveConfig } = require('../utils/subscriptionTrust');
    const cfg = effectiveConfig(trustConfig(), { playConfigured: require('../utils/playVerify').isConfigured() });
    res.set('Cache-Control', 'no-store').json({ success: true, data: { mode: cfg.mode, enforcedPlatforms: cfg.enforced, downgraded: cfg.downgraded, playConfigured: require('../utils/playVerify').isConfigured(), byPlatformStatus: out } });
  } catch (e) {
    logger.error('admin subscription-trust failed', { error: e.message });
    res.status(500).json({ success: false, error: 'Could not load subscription trust' });
  }
});

// Read-only spend visibility: the guard's modes and counters, today's counters by prefix (id:<feature>: / ip:<feature>: / usd:) and
// today's model spend from our own ledger by kind. Identities appear as stored (user ids, hashed address labels).
router.get('/cost', async (req, res) => {
  try {
    const cg = require('../services/costGuard');
    const day = cg.utcDay();
    const prefix = typeof req.query.prefix === 'string' ? req.query.prefix.slice(0, 60) : 'usd:';
    const [counters, ledger, average] = await Promise.allSettled([cg.getStore().get(day, prefix), cg.ledgerToday(), cg.ledgerTrailingAverage()]);
    const ft = require('../utils/freeTierPolicy').getFreeTierConfig();
    const floors = { alert: ft.llmBudgetAlertUsd, soft: ft.llmBudgetSoftUsd, hard: ft.llmBudgetHardUsd };
    res.set('Cache-Control', 'no-store').json({ success: true, data: {
      day, guardMode: cg.guardMode(), ledgerMode: cg.ledgerMode(), killSwitch: cg.killSwitchOn(), stats: cg.stats,
      counters: counters.status === 'fulfilled' ? counters.value : { error: 'unavailable' },
      ledger: ledger.status === 'fulfilled' ? { usd: ledger.value.usd, rows: ledger.value.rows } : { error: 'unavailable' },
      // The shared breaker's levels: the configured values, the 7-day average they follow, and what applies now (before any account cap).
      sharedLimit: { configured: floors, follow: cg.followConfig(), trailingAverage: average.status === 'fulfilled' ? average.value : { error: 'unavailable' },
        effective: cg.followingLimits(floors, average.status === 'fulfilled' ? average.value.usd : null) },
    } });
  } catch (e) {
    logger.error('admin cost failed', { error: e.message });
    res.status(500).json({ success: false, error: 'Could not load cost data' });
  }
});

module.exports = router;
