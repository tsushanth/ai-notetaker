const h = require('./helpers/routeHarness');
h.install();
// This file tests the real integration service (the harness replaces it for the gate tests).
delete require.cache[require.resolve('../src/services/integrationService')];
const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios'); // the harness's stand-in: no network
const { OAuth2Client } = require('google-auth-library');
const integrationService = require('../src/services/integrationService');
const { createState, readState, STATE_TTL_MS } = require('../src/utils/googleDriveConnect');
const { errorHandler } = require('../src/middleware/errorHandler');

const NOTE = '6f1d1c52-0000-4000-8000-000000000002';
const EXPORT = `/api/integrations/google-drive/export/${NOTE}`;
const CALLBACK = '/api/integrations/google-drive/callback';
const saved = [];
let server;
let grant; // what Google answers to the code / refresh exchange: tokens, or an Error

const googleAnswer = async () => { if (grant instanceof Error) throw grant; return grant; };

test.before(async () => {
  OAuth2Client.prototype.getToken = async () => ({ tokens: await googleAnswer() });
  OAuth2Client.prototype.refreshAccessToken = async () => ({ credentials: await googleAnswer() });
  integrationService.saveGoogleDriveTokens = async (userId, tokens) => { saved.push({ userId, tokens }); };
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/integrations', require('../src/routes/integrations'));
  app.use(errorHandler);
  server = await h.listen(app);
});
test.after(() => server.close());
test.beforeEach(() => {
  h.resetDb();
  saved.length = 0;
  grant = { access_token: 'new' };
  process.env.GOOGLE_DRIVE_CONNECT_ENABLED = 'true';
  axios.post = async () => ({ data: { id: 'file1', name: 'n' } });
});

const connect = (extra = {}) => { h.db.user_integrations = [{ user_id: 'u1', provider: 'google_drive', is_active: true, access_token: 'a', refresh_token: 'r', expires_at: h.nowIso(3600_000), ...extra }]; };
const exportNote = () => h.call(server, 'POST', EXPORT, { user: 'u1', body: {} });
const status = (r) => new URL(r.headers.get('location')).searchParams.get('status');

test('export without a connected Drive: 400 that says where to connect', async () => {
  const r = await exportNote();
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'GOOGLE_DRIVE_NOT_CONNECTED');
  assert.match(r.body.error, /scribeai\.online\/settings/);
});

test('while connecting is switched off, nobody is sent to a connect screen that cannot work', async () => {
  for (const value of ['false', undefined]) {
    if (value === undefined) delete process.env.GOOGLE_DRIVE_CONNECT_ENABLED; else process.env.GOOGLE_DRIVE_CONNECT_ENABLED = value;
    for (const r of [await exportNote(), await h.call(server, 'GET', '/api/integrations/google-drive/auth-url', { user: 'u1' })]) {
      assert.equal(r.status, 400);
      assert.equal(r.body.code, 'GOOGLE_DRIVE_UNAVAILABLE');
      assert.match(r.body.error, /PDF or Word/);
    }
    const list = await h.call(server, 'GET', '/api/integrations', { user: 'u1' });
    assert.deepEqual(list.body.available, { google_drive: false });
  }
});

test('connect: the Google address asks for drive.file only and carries a signed state; the callback stores the tokens for that account', async () => {
  const r = await h.call(server, 'GET', '/api/integrations/google-drive/auth-url', { user: 'u1' });
  const url = new URL(r.body.data.authUrl);
  assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  const back = await h.call(server, 'GET', `${CALLBACK}?code=c&state=${encodeURIComponent(url.searchParams.get('state'))}`);
  assert.equal(back.status, 302);
  assert.equal(status(back), 'connected');
  assert.deepEqual(saved, [{ userId: 'u1', tokens: { access_token: 'new' } }]);
});

test('callback: a made-up state (the old plain account id) stores nothing', async () => {
  for (const state of ['u1', '', 'u1.99999999999999.forged', createState('u2').replace('u2', 'u1')]) {
    assert.equal(status(await h.call(server, 'GET', `${CALLBACK}?code=c&state=${state}`)), 'failed');
  }
  assert.deepEqual(saved, []);
});

test('state expires', () => {
  const state = createState('u1', 1000);
  assert.equal(readState(state, 1000), 'u1');
  assert.equal(readState(state, 1000 + STATE_TTL_MS), null);
});

test('callback: a refusal on the Google page and a failed exchange both return to Settings', async () => {
  const state = createState('u1');
  assert.equal(status(await h.call(server, 'GET', `${CALLBACK}?error=access_denied&state=${state}`)), 'cancelled');
  grant = new Error('redirect_uri_mismatch');
  assert.equal(status(await h.call(server, 'GET', `${CALLBACK}?code=c&state=${state}`)), 'failed');
  assert.deepEqual(saved, []);
});

test('export with a connected Drive succeeds, refreshing an expired token first', async () => {
  let sent;
  axios.post = async (url, body, opts) => { sent = { url, auth: opts.headers.Authorization }; return { data: { id: 'file1', name: 'n' } }; };
  connect();
  let r = await exportNote();
  assert.equal(r.status, 200);
  assert.equal(r.body.data.webViewLink, 'https://docs.google.com/document/d/file1/edit');
  assert.equal(sent.auth, 'Bearer a');
  connect({ expires_at: h.nowIso(-1000) });
  r = await exportNote();
  assert.equal(r.status, 200);
  assert.equal(sent.auth, 'Bearer new');
});

test('access removed at Google: 400 asking to reconnect, whether the refresh or the upload finds out', async () => {
  grant = new Error('invalid_grant');
  connect({ expires_at: h.nowIso(-1000) });
  let r = await exportNote();
  assert.deepEqual([r.status, r.body.code], [400, 'GOOGLE_DRIVE_RECONNECT']);
  axios.post = async () => { throw Object.assign(new Error('x'), { response: { status: 401 } }); };
  connect();
  r = await exportNote();
  assert.deepEqual([r.status, r.body.code], [400, 'GOOGLE_DRIVE_RECONNECT']);
});

test('a fault that reconnecting cannot fix is a 502, not "reconnect"', async () => {
  grant = new Error('invalid_client');
  connect({ expires_at: h.nowIso(-1000) });
  assert.equal((await exportNote()).status, 502);
  axios.post = async () => { throw Object.assign(new Error('x'), { response: { status: 403, data: { error: { message: 'Drive API has not been used in project' } } } }); };
  connect();
  const r = await exportNote();
  assert.equal(r.status, 502);
  assert.doesNotMatch(r.body.error, /project/);
});

test('disconnecting erases the keys to the person\'s Drive, and saving then asks to connect', async () => {
  connect({ metadata: { x: 1 } });
  const r = await h.call(server, 'DELETE', '/api/integrations/google_drive', { user: 'u1' });
  assert.equal(r.status, 200);
  const row = h.db.user_integrations[0];
  assert.equal(row.is_active, false);
  for (const key of ['access_token', 'refresh_token', 'expires_at', 'metadata']) assert.equal(row[key], null, key);
  assert.equal((await exportNote()).body.code, 'GOOGLE_DRIVE_NOT_CONNECTED');
});
