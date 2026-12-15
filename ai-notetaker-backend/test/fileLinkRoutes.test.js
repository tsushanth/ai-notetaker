// Every route that answers with a link to a stored file, through the real services: signed for the owner, never for others.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const h = require('./helpers/routeHarness');
process.env.LEARNING_WORKER_SECRET = 'worker-secret';

const put = (full, exports) => { require.cache[full] = { id: full, filename: full, loaded: true, exports }; };
const swap = (rel, exports) => put(require.resolve(path.join(__dirname, '..', 'src', rel)), exports);
const BASE = process.env.SUPABASE_URL;
const PUB = `${BASE}/storage/v1/object/public`;
const signCalls = [];
const client = { from: h.table, auth: {}, storage: { from: (bucket) => ({
  upload: async () => ({ data: {}, error: null }),
  remove: async () => ({ data: [], error: null }),
  download: async () => ({ data: new Blob(['some text']), error: null }),
  createSignedUploadUrl: async (p) => ({ data: { signedUrl: `${BASE}/upload/${p}` }, error: null }),
  createSignedUrls: async (paths) => { signCalls.push({ bucket, paths }); return { data: paths.map((p) => ({ path: p, error: null, signedUrl: `${BASE}/storage/v1/object/sign/${bucket}/${p}?token=t` })), error: null }; },
}) } };
put(require.resolve('@supabase/supabase-js'), { createClient: () => client });
swap('middleware/auth.js', { authenticate: h.auth, optionalAuth: h.auth });
swap('utils/logger.js', { logger: { info() {}, warn() {}, error() {}, debug() {} }, requestLogger: (q, s, n) => n() });
swap('services/integrationService.js', { fireWebhooks: async () => {} });

const links = require('../src/services/fileLinks');
const tts = require('../src/services/ttsService');
const pdf = require('../src/services/pdfService');
const scan = require('../src/services/scanService');
tts.paidSpeech.synthesize = async () => ({ mp3: Buffer.from('mp3'), durationSeconds: 1 });
tts.generatePodcastAudio = async () => Buffer.from('wav');
pdf.extractText = async () => 'short text';
scan.extractMetadata = async () => ({});

const express = require('express');
const mounted = express.Router();
mounted.use(links.signFileLinks());
for (const [p, r] of [['/notes', 'notes'], ['/recordings', 'recordings'], ['/uploads', 'uploads'], ['/ai', 'ai'], ['/tts', 'tts'], ['/user', 'user'], ['/learn', 'learning'], ['/', 'sharing']]) {
  mounted.use(p, require(`../src/routes/${r}`));
}
let server;
test.before(async () => { server = await h.listen(h.makeApp({ '/api': mounted })); });
test.after(() => server.close());

const U = '11111111-1111-4111-8111-111111111111';
const V = '22222222-2222-4222-8222-222222222222';
const N = '33333333-3333-4333-8333-333333333333';
const R = '44444444-4444-4444-8444-444444444444';
const now = new Date().toISOString();
const doc = `uploads/${U}/a.pdf`; const rec = `${U}/recordings/r.m4a`; const pod = `podcasts/${U}/${N}_1.wav`; const spoken = `tts/${U}/${N}-1.mp3`;
const signed = (bucket, p) => `${BASE}/storage/v1/object/sign/${bucket}/${p}?token=t`;

/** `as` turns bucket and path into what the rows hold: the old public link or the new reference. */
function seed(as) {
  h.resetDb(); links._resetForTests(); signCalls.length = 0;
  const recording = { id: R, user_id: U, note_id: N, storage_path: rec, file_url: as('notetaker-files', rec), status: 'completed', created_at: now };
  const content = [
    { id: 'c1', note_id: N, content_type: 'podcast', content: { audio_url: as('audio', pod), script: 'x' }, created_at: now },
    { id: 'c2', note_id: N, content_type: 'tts', content: { audio_url: as('audio', spoken), voice: 'nova', speed: 1 }, created_at: now },
    { id: 'c3', note_id: N, content_type: 'infographic', content: { image_url: as('notetaker-files', `infographics/${U}/${N}/1.svg`) }, created_at: now },
  ];
  h.db.notes = [{ id: N, user_id: U, title: 't', content: 'note text', source_type: 'pdf', source_url: as('documents', doc), metadata: { file_path: doc }, created_at: now, recordings: [recording], ai_content: content }];
  h.db.recordings = [recording];
  h.db.ai_content = content;
}
const old = (bucket, p) => `${PUB}/${bucket}/${p}`;
const ref = (bucket, p) => `storage://${bucket}/${p}`;
const get = (p, user = U) => h.call(server, 'GET', p, { user });
async function upload(p, fields, file) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append(file.field, new Blob(['data'], { type: file.type }), file.name);
  const r = await fetch(`http://127.0.0.1:${server.address().port}${p}`, { method: 'POST', headers: { 'x-test-user': U, authorization: 'Bearer t' }, body: form });
  return { status: r.status, body: await r.json() };
}
const noStable = (body) => assert.doesNotMatch(JSON.stringify(body), /object\/public|storage:\/\//);

test.beforeEach(() => { process.env.FILE_LINKS = 'signed'; seed(old); });

for (const [form, as] of [['old public link', old], ['stored reference', ref]]) {
  test(`reading routes sign for the owner (${form})`, async () => {
    const check = async (p, pick, want) => {
      seed(as);
      const r = await get(p);
      assert.equal(r.status, 200, p);
      assert.equal(pick(r.body), want, p);
      noStable(r.body);
    };
    const docLink = signed('documents', doc);
    await check('/api/notes', (b) => b.data[0].source_url, docLink);
    await check(`/api/notes/${N}`, (b) => b.data.source_url, docLink);
    await check(`/api/notes/${N}`, (b) => b.data.recordings[0].file_url, signed('notetaker-files', rec));
    await check(`/api/notes/${N}`, (b) => b.data.ai_content[2].content.image_url, signed('notetaker-files', `infographics/${U}/${N}/1.svg`));
    await check(`/api/recordings/${R}`, (b) => b.data.file_url, signed('notetaker-files', rec));
    await check('/api/recordings', (b) => b.data.recordings[0].file_url, signed('notetaker-files', rec));
    await check(`/api/ai/note/${N}`, (b) => b.data[0].content.audio_url, signed('audio', pod));
    await check(`/api/ai/podcast/status/${N}`, (b) => b.data.audio_url, signed('audio', pod));
    await check('/api/user/data-export', (b) => b.data.aiContent[0].content.audio_url, signed('audio', pod));
  });
}

test('read aloud: the saved audio is signed', async () => {
  h.db.ai_content = h.db.ai_content.filter((c) => c.content_type === 'tts');
  const r = await get(`/api/tts/note/${N}`);
  assert.equal(r.body.data.audio_url, signed('audio', spoken));
});

test('read aloud: new audio is stored and answered without a permanent link', async () => {
  h.db.ai_content = [];
  const r = await h.call(server, 'POST', '/api/tts/generate', { user: U, body: { note_id: N, voice: 'nova' } });
  assert.equal(r.status, 200);
  assert.match(r.body.data.audio_url, /object\/sign\/audio\/tts\//);
});

test('a page of notes costs one signing call, and none when asked again', async () => {
  h.db.notes = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, user_id: U, source_url: old('documents', `pdfs/${U}/${i}.pdf`) }));
  await get('/api/notes');
  assert.deepEqual(signCalls.map((c) => c.paths.length), [20]);
  await get('/api/notes');
  assert.equal(signCalls.length, 1);
});

test('uploads store a reference and answer with a signed link', async () => {
  const pdfFile = { field: 'file', type: 'application/pdf', name: 'Übung हिन्दी.pdf' };
  const cases = [
    ['/api/uploads/pdf', { title: 't' }, pdfFile, (b) => b.data.note.source_url],
    ['/api/uploads/slideshow', { title: 't' }, pdfFile, (b) => b.data.note.source_url],
    ['/api/uploads/scan', { extractedText: 'text' }, pdfFile, (b) => b.pdfUrl],
    ['/api/uploads/scan/batch', { pages: JSON.stringify([{ pageNumber: 1, extractedText: 'x' }]) }, pdfFile, (b) => b.pdfUrl],
  ];
  for (const [p, fields, file, pick] of cases) {
    seed(ref);
    const r = await upload(p, fields, file);
    assert.equal(r.status, 201, `${p} ${JSON.stringify(r.body)}`);
    assert.match(pick(r.body), /object\/sign\/documents\//, p);
    noStable(r.body);
    assert.match(h.db.notes.at(-1).source_url, /^storage:\/\/documents\//, p);
  }
  const r = await upload('/api/recordings/upload', { title: 't' }, { field: 'audio', type: 'audio/m4a', name: 'r.m4a' });
  assert.equal(r.status, 201);
  assert.match(r.body.data.file_url, /object\/sign\/notetaker-files\//);
  assert.match(h.db.recordings.at(-1).file_url, /^storage:\/\/notetaker-files\//);
});

test('the signed-upload flow stores a reference too', async () => {
  const note = (await pdf.processFromBuffer(U, { buffer: Buffer.from('x'), mimetype: 'text/plain', originalname: 'a.txt' }, 't', 'txt', doc)).note;
  assert.equal(note.source_url, ref('documents', doc));
});

test('generated podcasts and worker infographics are stored as references', async () => {
  assert.match(await tts.uploadAudio(Buffer.from('x'), U, N), /^storage:\/\/audio\/podcasts\//);
  const ai = require('../src/services/aiService');
  const saved = []; const real = ai.saveAIContent;
  ai.saveAIContent = async (...a) => { saved.push(a); return {}; };
  const r = await h.call(server, 'POST', '/api/learn/webhook/infographic-ready', { body: { noteId: N, userId: U, svg: '<svg/>', secret: 'worker-secret' } });
  ai.saveAIContent = real;
  assert.equal(r.status, 200);
  assert.match(saved[0][2].image_url, /^storage:\/\/notetaker-files\/infographics\//);
});

test('a note that points at another account\'s file never gets a signed link', async () => {
  for (const url of [old('documents', `uploads/${V}/secret.pdf`), ref('documents', `uploads/${V}/secret.pdf`), `${signed('notetaker-files', `${V}/recordings/s.m4a`)}`]) {
    seed(old);
    const made = await h.call(server, 'POST', '/api/notes', { user: U, body: { title: 't', content: 'c', source_type: 'pdf', source_url: url } });
    assert.equal(made.status, 201);
    h.db.notes = [h.db.notes.at(-1)];
    const listed = await get('/api/notes');
    assert.equal(signCalls.length, 0);
    assert.doesNotMatch(JSON.stringify([made.body, listed.body]), /token=t/);
  }
});

test('another account cannot reach the rows, so nothing is signed for it', async () => {
  for (const p of [`/api/notes/${N}`, `/api/recordings/${R}`, `/api/ai/podcast/status/${N}`, `/api/tts/note/${N}`]) await get(p, V);
  assert.equal(signCalls.length, 0);
});

test('a signed link that a client sends back is stored as a reference, not as a link that dies', async () => {
  const r = await h.call(server, 'POST', '/api/notes', { user: U, body: { title: 't', content: 'c', source_url: signed('documents', doc) } });
  assert.equal(h.db.notes.at(-1).source_url, ref('documents', doc));
  assert.equal(r.body.data.source_url, signed('documents', doc));
});

test('a shared note opens without sign-in and carries no file link', async () => {
  h.db.shared_notes = [{ id: 's1', note_id: N, user_id: U, share_token: 'tok', is_active: true, view_count: 0, created_at: now }];
  const r = await h.call(server, 'GET', '/api/shared/tok');
  assert.equal(r.status, 200);
  assert.equal(r.body.data.note.title, 't');
  assert.doesNotMatch(JSON.stringify(r.body), /storage/);
  assert.equal(signCalls.length, 0);
});

test('switched off, answers and rows are what they were before', async () => {
  process.env.FILE_LINKS = 'public';
  assert.equal((await get('/api/notes')).body.data[0].source_url, old('documents', doc));
  const r = await upload('/api/uploads/scan', { extractedText: 'text' }, { field: 'file', type: 'application/pdf', name: 'a.pdf' });
  assert.ok(r.body.pdfUrl.startsWith(`${PUB}/documents/scans/${U}/`));
  assert.equal(h.db.notes.at(-1).source_url, r.body.pdfUrl);
  assert.equal(signCalls.length, 0);
});
