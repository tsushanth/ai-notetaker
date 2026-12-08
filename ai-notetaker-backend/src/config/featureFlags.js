'use strict';
/**
 * Server-driven feature flags. Every flag is OFF unless its environment variable says otherwise, so an unset or
 * misspelled variable hides the feature. Clients read the current values from GET /api/config/features and the server
 * refuses the gated routes while a flag is off.
 *
 *   flag          environment variable     what it gates
 *   phone_calls   FEATURE_PHONE_CALLS      /api/phone (the Phone Call feature)
 *   learn         FEATURE_LEARN            /api/learn (except the worker webhooks) and the /learn page
 *   create        FEATURE_CREATE           /api/create and the /create page
 *   compete       FEATURE_COMPETE          /api/compete and the /compete and /compete-create pages
 *
 * Retention features (Android only, client-side: the server gates nothing, it only tells the app). Same rule, off unless set:
 *   retention_channel_follow   FEATURE_RETENTION_CHANNEL_FOLLOW   follow YouTube channels, new-video summaries
 *   retention_library          FEATURE_RETENTION_LIBRARY          searchable library, ask across the library
 *   retention_save_queue       FEATURE_RETENTION_SAVE_QUEUE       save-for-later queue and digest
 *   retention_share_card       FEATURE_RETENTION_SHARE_CARD       shareable summary cards
 * Kill switch: unset the variable (or set it to 0) and restart; apps read the new answer at their next launch or within
 * 30 minutes of being opened, and treat an answer older than 24 hours as off. See docs/RETENTION-FOUNDATION.md at the repo root.
 *
 * To switch one on: `flyctl secrets set FEATURE_LEARN=1 -a ai-notetaker-backend` (or [env] in fly.toml). Values read
 * as on: 1, true, on, yes. The environment is read at request time, so tests and a restart both see changes.
 */
const FLAG_ENV = Object.freeze({
  phone_calls: 'FEATURE_PHONE_CALLS',
  learn: 'FEATURE_LEARN',
  create: 'FEATURE_CREATE',
  compete: 'FEATURE_COMPETE',
  retention_channel_follow: 'FEATURE_RETENTION_CHANNEL_FOLLOW',
  retention_library: 'FEATURE_RETENTION_LIBRARY',
  retention_save_queue: 'FEATURE_RETENTION_SAVE_QUEUE',
  retention_share_card: 'FEATURE_RETENTION_SHARE_CARD',
});

const DISABLED_PAGE = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
  + '<title>Scribe AI</title><style>body{background:#0a0a0b;color:#fff;font-family:-apple-system,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center}p{color:#aaa;max-width:320px;line-height:1.5}</style></head>'
  + '<body><div><h2>This feature is no longer available</h2><p>Your notes, summaries, chat, quizzes, flashcards and podcasts are unchanged. Use the Notes tab or the menu to open them.</p></div></body></html>';

const ON = new Set(['1', 'true', 'on', 'yes']);

function isEnabled(flag, env = process.env) {
  const name = FLAG_ENV[flag];
  if (!name) return false;
  return ON.has(String(env[name] || '').trim().toLowerCase());
}

function snapshot(env = process.env) {
  return Object.fromEntries(Object.keys(FLAG_ENV).map((flag) => [flag, isEnabled(flag, env)]));
}

/**
 * Express middleware: lets the request through only while `flag` is on.
 *   page: true  -> plain 404 (it is an HTML page, a browser or WebView should just see "not found")
 *   except      -> a RegExp tested against req.path; matching paths are never gated (worker callbacks)
 */
function requireFeature(flag, { page = false, except = null } = {}) {
  return (req, res, next) => {
    if (except && except.test(req.path)) return next();
    if (isEnabled(flag)) return next();
    if (page) {
      // Released Android apps still open these pages inside a tab: show a short message instead of a bare "Not found".
      res.set({ 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.status(404).type('html').send(DISABLED_PAGE);
    }
    return res.status(404).json({ success: false, code: 'FEATURE_DISABLED', error: 'This feature is not available.' });
  };
}

module.exports = { FLAG_ENV, isEnabled, snapshot, requireFeature };
