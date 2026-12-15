/**
 * One row per user request: which feature, how it ended, the status and how long it took. Written when the response is
 * done AND when the caller gives up before that (a phone that stopped waiting never produces a 'finish' event, so slow
 * failures used to leave no trace). public.feature_outcomes + view feature_health (scripts/feature-outcomes-migration.sql)
 * let one query cover every feature; services/featureHealth.js runs it.
 *
 * Stored: route pattern (ids replaced), outcome, status, duration, client kind, account id. Never bodies or query strings.
 * Rows are buffered and written in batches; a failed write (including a missing table) drops the batch and nothing else.
 */
const { createRecorder } = require('../services/llmMonitor');
const { reportCounted } = require('../utils/failureReporter');

const TRACKED = /^\/(api|v1\/webhooks)\//;
const IGNORED = /^\/api\/(analytics|config|alerts|admin)(\/|$)/;
const ABANDONED_REPORT_MS = 30_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An id, token or code rather than a route word. */
const looksLikeId = (s) => UUID.test(s) || /^\d+$/.test(s) || (s.length >= 12 && /\d/.test(s)) || s.length > 32;

const segments = (p) => String(p || '').split('?')[0].replace(/\/+$/, '').split('/');

/**
 * The address segments that the matched route takes as parameters: [{ index, name, value }], or [] when no route matched
 * or its pattern cannot be lined up with the address (a pattern that is not plain text, an optional part).
 * `pattern` = the route's own path as written in its router ("/shared/:token"); it is lined up with the END of the address,
 * so it does not matter where the router is mounted (Express forgets the mount path once an error handler takes over).
 */
function paramSegments(url, pattern) {
  if (typeof pattern !== 'string' || !pattern.includes(':')) return [];
  const path = segments(url); const pat = pattern.replace(/\/+$/, '').split('/').filter((s, i) => i > 0 || s !== '');
  const at = path.length - pat.length;
  if (at < 0) return [];
  const out = [];
  for (let i = 0; i < pat.length; i++) {
    if (/^:[A-Za-z0-9_]+$/.test(pat[i])) out.push({ index: at + i, name: pat[i].slice(1), value: path[at + i] });
    else if (/[:*?+()]/.test(pat[i]) || pat[i].toLowerCase() !== String(path[at + i]).toLowerCase()) return [];
  }
  return out;
}

/**
 * "POST /api/ai/summary", "GET /api/notes/:id". With `pattern` (the matched route) every parameter becomes ":id" whatever was
 * sent in its place, so a caller cannot make up a feature name: before this a scanner asking for /api/shared/.env (the real
 * route /shared/:token with a made-up token) was stored as its own feature "GET /api/shared/.env", which never succeeds,
 * and the hourly check reported it as a failing feature (NO_SUCCESS_7D) for a week.
 */
function featureName(method, url, pattern) {
  const path = segments(url);
  const params = new Set(paramSegments(url, pattern).map((p) => p.index));
  return `${method} ${path.map((s, i) => (params.has(i) || looksLikeId(s) ? ':id' : s)).join('/') || '/'}`.slice(0, 120);
}

/** A parameter that is named as an id, token or code (":id", ":noteId", ":note_id", ":shareToken", ":token"). */
const ID_PARAM = /(id|token|code)$/i;
/**
 * True when a matched route was asked for something that cannot exist: a parameter named as an id or token holds a value
 * that is not shaped like one ("/api/shared/.env", "/api/shared/abc"). Answered 404, that is a scanner or a hand-typed
 * address, not a person using the feature, and it is not recorded (the same as an address no route knows). A 404 for a
 * well-formed id that is gone (a deleted note, a revoked share link) IS recorded: that is a person who did not get the thing.
 */
function asksForNothing(url, pattern) {
  return paramSegments(url, pattern).some((p) => ID_PARAM.test(p.name) && !looksLikeId(p.value));
}
/** "/shared/:token" for a request whose route matched, else undefined. */
const routePattern = (req) => (req.route && typeof req.route.path === 'string' ? req.route.path : undefined);

/** ok | pending | denied | limit | client_error | server_error | abandoned */
function outcomeOf({ status, abandoned, declared }) {
  if (declared) return declared;
  if (abandoned) return 'abandoned';
  if (status < 400) return 'ok';
  if (status === 401 || status === 402 || status === 403) return 'denied';
  if (status === 429) return 'limit';
  return status < 500 ? 'client_error' : 'server_error';
}

function clientKind(userAgent) {
  const ua = String(userAgent || '');
  if (/okhttp/i.test(ua)) return 'android';
  if (/CFNetwork|Darwin/i.test(ua)) return 'ios';
  if (/Mozilla/i.test(ua)) return 'web';
  return 'other';
}

function defaultInsert() {
  return async (rows) => {
    const { supabaseAdmin } = require('../config/supabase');
    const { error } = await supabaseAdmin.from('feature_outcomes').insert(rows);
    if (error) throw new Error(error.message);
  };
}

let lastLogged = 0;
function createFeatureOutcomes({ insert, now = Date.now, log = (m) => console.warn(`[feature-outcomes] ${m}`), env = process.env } = {}) {
  const enabled = env.FEATURE_OUTCOMES_DISABLED !== '1';
  const recorder = createRecorder({
    insert: insert || defaultInsert(),
    now,
    // A missing table would otherwise log every flush.
    log: (m) => { if (now() - lastLogged > 3600_000) { lastLogged = now(); log(m.replace('llm_calls', 'feature_outcomes')); } },
  });

  function middleware(req, res, next) {
    const path = String(req.originalUrl || req.url || '').split('?')[0];
    if (!enabled || req.method === 'OPTIONS' || !TRACKED.test(path) || IGNORED.test(path)) return next();
    const started = now();
    res.once('close', () => {
      try {
        const abandoned = !res.writableFinished;
        // An unknown address (scanners) is not a feature. Neither is a real route asked for an id that cannot exist.
        const pattern = routePattern(req);
        if (!abandoned && res.statusCode === 404 && (!req.route || asksForNothing(path, pattern))) return;
        const feature = featureName(req.method, path, pattern);
        const status = res.headersSent ? res.statusCode : null;
        const duration = Math.max(0, now() - started);
        const outcome = outcomeOf({ status: res.statusCode, abandoned, declared: res.locals?.outcome });
        recorder.record({
          ts: new Date(started).toISOString(),
          feature,
          outcome,
          status,
          duration_ms: duration,
          client: clientKind(req.headers['user-agent']),
          // Not for the deletion request itself: the account it names is gone.
          user_id: feature.endsWith('/delete-account') ? null : (UUID.test(req.userId || '') ? req.userId : null),
        });
        if (outcome === 'abandoned' && duration >= ABANDONED_REPORT_MS) {
          reportCounted('request_abandoned', `Client gave up waiting: ${feature}`, { seconds: String(Math.round(duration / 1000)) });
        }
      } catch (e) { log(`could not record a request: ${e.message}`); }
    });
    next();
  }

  const timer = setInterval(() => recorder.flush(), 10_000);
  timer.unref?.();
  return { middleware, recorder, flush: () => recorder.flush() };
}

let shared = null;
const featureOutcomes = () => (shared ||= createFeatureOutcomes());

module.exports = { featureOutcomes, createFeatureOutcomes, featureName, paramSegments, asksForNothing, outcomeOf, clientKind };
