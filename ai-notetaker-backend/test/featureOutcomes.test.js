const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

process.env.NODE_ENV = 'test';
function stub(rel, exports) { const abs = require.resolve(rel); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports }; }
const reports = []; const beats = [];
stub('../src/utils/logger', { logger: { info() {}, warn() {}, error() {}, debug() {} } });
stub('../src/utils/failureReporter', {
  reportFailure: (flow, err, ctx) => reports.push({ flow, message: err.message, ctx }),
  reportCounted: (flow, message, ctx) => reports.push({ flow, message, ctx }),
  heartbeat: (job) => beats.push(job),
});
const { createFeatureOutcomes, featureName, paramSegments, asksForNothing, outcomeOf, clientKind } = require('../src/middleware/featureOutcomes');
const health = require('../src/services/featureHealth');
const { createProbeAlerts } = require('../src/services/llmMonitor');

const U = '11111111-1111-1111-1111-111111111111';
const rows = [];
let clock = 1_000_000;
const outcomes = createFeatureOutcomes({ insert: async (r) => rows.push(...r), now: () => clock, env: {} });
const app = express();
app.use(outcomes.middleware);
const router = express.Router();
router.post('/summary', (req, res) => { req.userId = U; res.json({ ok: true }); });
router.get('/:id', (req, res) => res.status(404).json({}));
router.post('/pending', (req, res) => { res.locals.outcome = 'pending'; res.status(503).json({}); });
let onHang;
router.post('/hang', () => onHang());
app.use('/api/ai', router);
// Mounted like routes/sharing.js: a public route that takes a token and answers 404 through the error handler when it finds nothing.
const SHARE = 'a3f09c1e5b7d42688e0f1a2b3c4d5e6f';
const sharing = express.Router();
sharing.get('/shared/:token', (req, res, next) => (req.params.token === SHARE ? res.json({ ok: true }) : next(Object.assign(new Error('Share link not found'), { status: 404 }))));
sharing.delete('/integrations/:provider', (req, res) => res.status(req.params.provider === 'notion' ? 200 : 404).json({}));
sharing.get('/echo/:token', (req, res) => res.json({ ok: true }));
app.use('/api', sharing);
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
let server;
test.before(async () => { server = app.listen(0); await new Promise((r) => server.once('listening', r)); });
test.after(() => server.close());

const call = (method, path, headers) => fetch(`http://127.0.0.1:${server.address().port}${path}`, { method, headers });
const settle = async () => { await new Promise((r) => setTimeout(r, 30)); await outcomes.flush(); };

test('route names carry no ids or query strings', () => {
  assert.equal(featureName('GET', `/api/notes/${U}/export/pdf?token=abc`), 'GET /api/notes/:id/export/pdf');
  assert.equal(featureName('GET', '/api/shared/aZ09aZ09aZ09aZ09'), 'GET /api/shared/:id');
  assert.equal(featureName('POST', '/api/ai/flashcards/'), 'POST /api/ai/flashcards');
});

test('a route parameter is always ":id" in the name, whatever the caller put there', () => {
  assert.equal(featureName('GET', '/api/shared/.env', '/shared/:token'), 'GET /api/shared/:id');
  assert.equal(featureName('GET', '/api/shared/abc/', '/shared/:token'), 'GET /api/shared/:id');
  assert.equal(featureName('POST', `/api/notes/${U}/share`, '/:noteId/share'), 'POST /api/notes/:id/share');
  assert.equal(featureName('DELETE', '/api/integrations/notion', '/:provider'), 'DELETE /api/integrations/:id');
  // Route words stay as they are, with or without a pattern, so the names already stored keep their meaning.
  assert.equal(featureName('POST', '/api/subscriptions/webhook/stripe', '/webhook/stripe'), 'POST /api/subscriptions/webhook/stripe');
  assert.equal(featureName('POST', '/api/integrations/google-drive/export/' + U, '/google-drive/export/:noteId'), 'POST /api/integrations/google-drive/export/:id');
  assert.equal(featureName('GET', '/api/notes', '/'), 'GET /api/notes');
  // A pattern that does not line up with the address (or is not plain text) changes nothing.
  assert.equal(featureName('GET', '/api/shared/.env', '/other/:token'), 'GET /api/shared/.env');
  assert.equal(featureName('GET', '/api/shared/.env', '/shared/:token?'), 'GET /api/shared/.env');
  assert.equal(featureName('GET', '/api/shared/.env', /shared/), 'GET /api/shared/.env');
  assert.deepEqual(paramSegments('/api/shared/.env?x=1', '/shared/:token'), [{ index: 3, name: 'token', value: '.env' }]);
});

test('asking a real route for an id that cannot exist is told apart from asking for one that is gone', () => {
  for (const junk of ['.env', 'abc', '.git', 'wp-login.php', 'config.json']) assert.equal(asksForNothing(`/api/shared/${junk}`, '/shared/:token'), true, junk);
  assert.equal(asksForNothing(`/api/shared/${'a3f09c1e5b7d42688e0f1a2b3c4d5e6f'}`, '/shared/:token'), false);
  assert.equal(asksForNothing(`/api/notes/${U}`, '/:id'), false);
  assert.equal(asksForNothing('/api/notes/12345/share', '/:noteId/share'), false);
  assert.equal(asksForNothing('/api/ai/podcast/status/.env', '/podcast/status/:note_id'), true);
  // A parameter that is a word by design (a provider name) is never judged by its shape.
  assert.equal(asksForNothing('/api/integrations/notion', '/:provider'), false);
  assert.equal(asksForNothing('/api/shared/.env', undefined), false);
});

test('scanner requests to a real route are not recorded and never become a feature; real 404s still are', async () => {
  rows.length = 0;
  await call('GET', '/api/shared/.env');               // scanner: 404 from the error handler
  await call('GET', '/api/shared/abc');                // hand-typed: 404
  await call('GET', `/api/shared/${SHARE}`);           // a real share link: 200
  await call('GET', '/api/shared/0f1e2d3c4b5a69788796a5b4c3d2e1f0'); // a well-formed link that was revoked: 404, a person did not get the note
  await call('GET', '/api/echo/.env');                 // answered 200: recorded, under the route's name
  await call('DELETE', '/api/integrations/notion');    // word parameter, 200
  await call('DELETE', '/api/integrations/slack');     // word parameter, 404: still recorded
  await settle();
  assert.deepEqual(rows.map((r) => [r.feature, r.outcome, r.status]), [
    ['GET /api/shared/:id', 'ok', 200], ['GET /api/shared/:id', 'client_error', 404], ['GET /api/echo/:id', 'ok', 200],
    ['DELETE /api/integrations/:id', 'ok', 200], ['DELETE /api/integrations/:id', 'client_error', 404]]);
  assert.equal(JSON.stringify(rows).includes('.env'), false);
  // What the hourly check sees for these rows: one feature that works, nothing named after the scanner's address.
  const byFeature = new Map();
  for (const r of rows) { const f = byFeature.get(r.feature) || { feature: r.feature, attempts_7d: 0, ok_7d: 0 }; f.attempts_7d += 1; f.ok_7d += r.outcome === 'ok' ? 1 : 0; byFeature.set(r.feature, f); }
  assert.deepEqual(health.evaluate([...byFeature.values()]), []);
  // The rows as they were stored before this change: the scanner's address was a feature of its own and was reported.
  assert.deepEqual(health.evaluate([{ feature: 'GET /api/shared/.env', attempts_7d: 5, ok_7d: 0 }]).map((f) => f.code), ['NO_SUCCESS_7D']);
});

test('outcomes and clients', () => {
  assert.equal(outcomeOf({ status: 200 }), 'ok');
  assert.equal(outcomeOf({ status: 403 }), 'denied');
  assert.equal(outcomeOf({ status: 429 }), 'limit');
  assert.equal(outcomeOf({ status: 422 }), 'client_error');
  assert.equal(outcomeOf({ status: 502 }), 'server_error');
  assert.equal(outcomeOf({ status: 200, abandoned: true }), 'abandoned');
  assert.equal(clientKind('okhttp/4.12'), 'android');
  assert.equal(clientKind('Mozilla/5.0'), 'web');
});

test('a finished request is recorded with feature, outcome, status, duration and account', async () => {
  rows.length = 0;
  await (await call('POST', '/api/ai/summary?secret=1', { 'user-agent': 'okhttp/4' })).json();
  await (await call('GET', `/api/ai/${U}`)).json();
  await (await call('POST', '/api/ai/pending')).json();
  await call('GET', '/api/nothing-here');
  await call('GET', '/health');
  await settle();
  assert.deepEqual(rows.map((r) => [r.feature, r.outcome, r.status]), [
    ['POST /api/ai/summary', 'ok', 200], ['GET /api/ai/:id', 'client_error', 404], ['POST /api/ai/pending', 'pending', 503]]);
  assert.equal(rows[0].user_id, U);
  assert.equal(rows[0].client, 'android');
  assert.ok(!JSON.stringify(rows).includes('secret'));
});

test('a request the caller abandons is recorded, with how long they waited, and reported', async () => {
  rows.length = 0; reports.length = 0;
  const controller = new AbortController();
  onHang = () => { clock += 125_000; controller.abort(); };
  await assert.rejects(fetch(`http://127.0.0.1:${server.address().port}/api/ai/hang`, { method: 'POST', signal: controller.signal }));
  await settle();
  assert.deepEqual([rows[0].outcome, rows[0].status, rows[0].duration_ms], ['abandoned', null, 125_000]);
  assert.equal(reports[0].flow, 'request_abandoned');
});

test('a missing table drops rows without touching the request', async () => {
  const logged = [];
  const broken = createFeatureOutcomes({ insert: async () => { throw new Error('relation "feature_outcomes" does not exist'); }, log: (m) => logged.push(m), env: {} });
  broken.recorder.record({ feature: 'x' });
  await broken.flush();
  assert.equal(logged.length, 1);
});

test('feature health: nothing worked in a week, or most of a busy day failed', () => {
  const r = (feature, a7, o7, a1 = 0, o1 = 0) => ({ feature, attempts_7d: a7, ok_7d: o7, attempts_24h: a1, ok_24h: o1 });
  const out = health.evaluate([r('dead', 3, 0), r('tiny', 2, 0), r('bad-day', 40, 30, 6, 2), r('fine', 40, 38, 6, 5)]);
  assert.deepEqual(out.map((f) => [f.feature, f.code]), [['dead', 'NO_SUCCESS_7D'], ['bad-day', 'LOW_SUCCESS_24H']]);
});

test('feature health: one report per failing feature per day, and a beat only when the view was read', async () => {
  reports.length = 0; beats.length = 0;
  const db = (answer) => ({ from: () => ({ select: async () => answer }) });
  const failing = db({ data: [{ feature: 'POST /api/ai/mindmap', attempts_7d: 3, ok_7d: 0 }], error: null });
  await health.checkFeatureHealth({ db: failing, now: 0 });
  await health.checkFeatureHealth({ db: failing, now: 3600_000 });
  assert.equal(reports.length, 1);
  assert.equal(beats.length, 2);
  assert.equal(await health.checkFeatureHealth({ db: db({ data: null, error: { message: 'no view' } }) }), null);
  assert.equal(beats.length, 2);
});

test('AI probe: every result beats; two failures in a row report once an hour', () => {
  const sent = []; const alive = []; let now = 0;
  const on = createProbeAlerts({ report: (flow, e, ctx) => sent.push(ctx), beat: (j) => alive.push(j), now: () => now });
  on({ ok: false, status: 400, error_type: 'invalid_request_error' });
  assert.equal(sent.length, 0);
  on({ ok: false, status: 400, error_type: 'invalid_request_error' });
  on({ ok: false });
  assert.equal(sent.length, 1);
  now = 3600_000; on({ ok: false });
  assert.equal(sent.length, 2);
  on({ ok: true }); on({ ok: false });
  assert.equal(sent.length, 2);
  assert.equal(alive.length, 6);
});
