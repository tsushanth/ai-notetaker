'use strict';
/**
 * Failure alert for the retention features. Every 15 minutes: for each feature, over the last hour, if at least MIN_EVENTS events that
 * carry a success/failure outcome (`ok` true/false) were reported and at least MAX_FAIL_RATE of them failed, report it through the
 * same path the other background checks use (utils/failureReporter -> app-failure-reporter Worker -> email to the project mailbox).
 * One report per feature per COOLDOWN. No new service, no new secret. While the feature flags are off there are no events, so
 * nothing is ever reported. Disable with RETENTION_HEALTH_DISABLED=1.
 */
const { logger } = require('../utils/logger');
const { reportFailure } = require('../utils/failureReporter');
const { buildFeaturePanels } = require('./retentionMetrics');

const HOUR = 3_600_000;
const CFG = { intervalMs: 15 * 60_000, firstPassMs: 6 * 60_000, cooldownMs: 6 * HOUR, minEvents: 10, maxFailRate: 0.2 };

/** panels: output of buildFeaturePanels. Returns [{feature, total, failed, rate, topReason}] for the features over the threshold. */
function evaluate(panels, cfg = CFG) {
  const out = [];
  for (const p of panels || []) {
    const total = (p.lastHour?.ok || 0) + (p.lastHour?.failed || 0);
    const failed = p.lastHour?.failed || 0;
    if (total >= cfg.minEvents && failed / total >= cfg.maxFailRate) {
      out.push({ feature: p.feature, total, failed, rate: failed / total, topReason: p.failuresByReason?.[0]?.name || 'unknown' });
    }
  }
  return out;
}

const lastReported = new Map();

async function checkRetentionHealth({ db, now = Date.now(), report = reportFailure } = {}) {
  try {
    const client = db || require('../config/supabase').supabaseAdmin;
    const since = new Date(now - HOUR).toISOString();
    const { data, error } = await client.from('analytics_events').select('event_name,created_at,event_data').like('event_name', 'rt\\_%').gte('created_at', since).limit(5000);
    if (error) { logger.warn('Retention health check could not read analytics_events', { error: error.message }); return null; }
    const failing = evaluate(buildFeaturePanels(data || [], { now }));
    for (const f of failing) {
      if (lastReported.has(f.feature) && now - lastReported.get(f.feature) < CFG.cooldownMs) continue;
      lastReported.set(f.feature, now);
      // flow and message are fixed strings per feature; the context carries numbers and one short reason code, never user content
      void report('retention_feature', new Error(`Retention feature failing: ${f.feature}`), {
        feature: f.feature, failed: String(f.failed), total: String(f.total), failure_rate: f.rate.toFixed(2), top_reason: f.topReason,
      });
    }
    return failing;
  } catch (e) {
    logger.error('Retention health check threw', { error: e.message });
    return null;
  }
}

let timer = null;
function startRetentionHealth(env = process.env) {
  if (timer || env.RETENTION_HEALTH_DISABLED === '1' || env.NODE_ENV === 'test' || env.NODE_ENV === 'development') return false;
  setTimeout(() => { void checkRetentionHealth(); }, CFG.firstPassMs).unref();
  timer = setInterval(() => { void checkRetentionHealth(); }, CFG.intervalMs);
  timer.unref();
  return true;
}

function _resetForTests() { lastReported.clear(); }

module.exports = { evaluate, checkRetentionHealth, startRetentionHealth, CFG, _resetForTests };
