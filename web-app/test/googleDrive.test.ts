import test from 'node:test';
import assert from 'node:assert/strict';
import { integrationsApi } from '../src/lib/api.ts';

const API = 'https://ai-notetaker-backend.fly.dev';

async function withFetch(json: unknown, run: () => Promise<void>) {
  const calls: Array<{ url: string; method?: string }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url: String(url), method: init.method });
    return new Response(JSON.stringify(json), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try { await run(); } finally { globalThis.fetch = original; }
  return calls;
}

test('connect is offered only when the server says it works; an older backend counts as no', async () => {
  await withFetch({ success: true, data: [], available: { google_drive: true } }, async () => {
    assert.deepEqual(await integrationsApi.list('t'), { googleDriveConnected: false, googleDriveAvailable: true });
  });
  await withFetch({ success: true, data: [{ provider: 'google_drive' }] }, async () => {
    assert.deepEqual(await integrationsApi.list('t'), { googleDriveConnected: true, googleDriveAvailable: false });
  });
});

test('connect asks for the Google address; disconnect deletes the stored provider name', async () => {
  const calls = await withFetch({ success: true, data: { authUrl: 'https://accounts.google.com/x' } }, async () => {
    assert.equal(await integrationsApi.googleDriveAuthUrl('t'), 'https://accounts.google.com/x');
    await integrationsApi.disconnectGoogleDrive('t');
  });
  assert.deepEqual(calls, [
    { url: `${API}/api/integrations/google-drive/auth-url`, method: 'GET' },
    { url: `${API}/api/integrations/google_drive`, method: 'DELETE' },
  ]);
});
