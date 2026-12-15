// FREE_DAILY_ALLOWANCE on, through the real upload routes: an attempt that ends without a note does not use up one of the free
// new sources, and still counts against the abuse cap. With the switch off, nothing changes.
const h = require('./helpers/routeHarness');
h.install();
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { AppError } = require('../src/middleware/errorHandler');
const { TranscriptError } = require('../src/utils/transcriptError');

// The video service, steered per test: `video.next` is what the next processVideoUrl call does.
const video = { next: null, generating: false, job: null };
const servicePath = require.resolve(path.join(__dirname, '..', 'src', 'services', 'youtubeTranscriptService.js'));
require.cache[servicePath].exports = {
  isGenerating: () => video.generating,
  generationJob: () => video.job,
  processVideoUrl: async () => video.next(),
};
const note = () => ({ note: { id: 'n1' }, stats: {} });
const saved = () => Object.defineProperty(note(), 'reused', { value: true });
const fail = (error) => () => { throw error; };

let server;
test.before(async () => { server = await h.listen(h.makeApp({ '/api/uploads': require('../src/routes/uploads') })); });
test.after(() => server.close());
test.beforeEach(() => {
  h.resetDb();
  process.env.FREE_DAILY_ALLOWANCE = 'on';
  delete process.env.FREE_DAILY_ALLOWANCE_SOURCES;
  video.next = note; video.generating = false; video.job = null;
});
test.after(() => { delete process.env.FREE_DAILY_ALLOWANCE; });

let n = 0;
const fresh = () => `allow-${++n}`; // the in-process windows are per user and per process
// The slot is given back when the response has closed, a moment after the client has its answer.
const settle = () => new Promise((r) => setTimeout(r, 25));
const send = async (user) => { const r = await h.call(server, 'POST', '/api/uploads/video-url', { user, body: { url: 'https://youtu.be/abcDEF12_-3' } }); await settle(); return r; };
const rows = (user) => (h.db.usage_tracking || []).filter((r) => r.user_id === user && r.feature_type === 'upload');
const released = (user) => rows(user).filter((r) => r.metadata && r.metadata.outcome === 'released');

const FAILURES = [
  ['a link refused before any paid work (400)', new AppError('Invalid YouTube URL', 400), 400, 'http_400'],
  ['a transcript that cannot be fetched (404, no captions)', new TranscriptError('NO_CAPTIONS_UNAVAILABLE'), 404, 'http_404'],
  ['a transcript service fault (503)', new TranscriptError('TRANSCRIPT_SERVICE_ERROR'), 503, 'http_503'],
  ['a failure after paid work was done (502, the generated transcript failed)', new TranscriptError('TRANSCRIPT_FAILED'), 502, 'http_502'],
];

for (const [label, error, status, reason] of FAILURES) {
  test(`switch on: ${label} does not use up a free source; the user sees the same error as before`, async () => {
    const u = fresh();
    video.next = fail(error);
    for (let i = 0; i < 5; i++) {
      const r = await send(u);
      assert.equal(r.status, status);
      assert.equal(r.body.error, error.message);
    }
    assert.equal(rows(u).length, 5, 'every attempt is written');
    assert.equal(released(u).length, 5);
    assert.equal(released(u)[0].metadata.reason, reason);
    // Five failures later the user still has all five sources.
    video.next = note;
    for (let i = 0; i < 5; i++) assert.equal((await send(u)).status, 201, `source ${i + 1}`);
    assert.equal(rows(u).length, 10);
    assert.equal(released(u).length, 5, 'a note keeps its slot');
  });
}

test('switch on: five notes use up the allowance; the sixth is stopped with the upgrade prompt and the number 5', async () => {
  const u = fresh();
  for (let i = 0; i < 5; i++) assert.equal((await send(u)).status, 201);
  const r = await send(u);
  assert.equal(r.status, 429);
  assert.equal(r.body.code, 'DAILY_LIMIT_REACHED');
  assert.equal(r.body.details.limit, 5);
  assert.equal(r.body.details.used, 5);
  assert.equal(r.body.details.upgradeRequired, true);
  assert.equal(r.body.details.reason, 'daily_allowance_reached');
  assert.match(r.body.error, /^You have used today's 5 free new sources\. Upgrade to Pro for more, or come back in about 24 hours\.$/);
  assert.equal(rows(u).length, 5, 'the blocked request is not written');
});

test('abuse cap, switch on: failed attempts still count there; the eleventh attempt is stopped with the plain message', async () => {
  const u = fresh();
  video.next = fail(new AppError('Invalid YouTube URL', 400));
  for (let i = 0; i < 10; i++) assert.equal((await send(u)).status, 400);
  video.next = note; // even a good link is stopped now
  const r = await send(u);
  assert.equal(r.status, 429);
  assert.equal(r.body.details.limit, 10);
  assert.equal(r.body.details.used, 10);
  assert.equal(r.body.details.upgradeRequired, false);
  assert.match(r.body.error, /^You have reached today's limit of 10 uploads\./);
  assert.equal(rows(u).length, 10);
});

test('abuse cap, switch on: failures and notes add up; four notes and six failures leave no attempt, with one free source unused', async () => {
  const u = fresh();
  for (let i = 0; i < 4; i++) assert.equal((await send(u)).status, 201);
  video.next = fail(new TranscriptError('NO_CAPTIONS_UNAVAILABLE'));
  for (let i = 0; i < 6; i++) assert.equal((await send(u)).status, 404);
  video.next = note;
  const r = await send(u);
  assert.equal(r.status, 429);
  assert.equal(r.body.details.limit, 10);
  assert.equal(r.body.details.upgradeRequired, false);
});

test('switch on: "still writing the transcript" keeps the slot; asking again when the note is saved does not take a second one', async () => {
  const u = fresh();
  video.next = fail(new TranscriptError('TRANSCRIPT_PENDING'));
  video.job = new Promise(() => {}); // the job on this machine is still running
  assert.equal((await send(u)).status, 409);
  assert.equal(rows(u).length, 1);
  assert.equal(released(u).length, 0, 'the note is on its way: the slot is kept');
  video.job = null;
  video.next = saved;
  const r = await send(u);
  assert.equal(r.status, 201);
  assert.equal('reused' in r.body.data, false, 'the marker is not sent to the client');
  assert.equal(rows(u).length, 2);
  assert.equal(released(u).length, 1);
  assert.equal(released(u)[0].metadata.reason, 'note_reused');
});

test('switch on: a transcript job that fails after "still writing" gives the slot back', async () => {
  const u = fresh();
  let reject;
  video.job = new Promise((_, rej) => { reject = rej; });
  video.job.catch(() => {});
  video.next = fail(new TranscriptError('TRANSCRIPT_PENDING'));
  assert.equal((await send(u)).status, 409);
  assert.equal(released(u).length, 0);
  reject(new TranscriptError('TRANSCRIPT_FAILED'));
  await settle();
  assert.equal(released(u).length, 1);
  assert.equal(released(u)[0].metadata.reason, 'generation_failed');
});

test('switch on: "still writing" on a machine that is not writing it does not take a slot (the first request holds it)', async () => {
  const u = fresh();
  video.next = fail(new TranscriptError('TRANSCRIPT_PENDING'));
  assert.equal((await send(u)).status, 409);
  assert.equal(released(u)[0].metadata.reason, 'pending_elsewhere');
});

test('switch on: a large-file job that fails while processing gives the slot back; the /process answer is unchanged', async () => {
  const u = fresh();
  const doc = { fileName: 'a.pdf', fileSize: 1000, mimeType: 'application/pdf' };
  const jobId = (await h.call(server, 'POST', '/api/uploads/request-upload', { user: u, body: doc })).body.data.jobId;
  const r = await h.call(server, 'POST', '/api/uploads/process', { user: u, body: { jobId } });
  assert.deepEqual(r.body, { success: true, data: { jobId, status: 'processing' } });
  await settle(); // the harness has no storage: the download fails
  const status = await h.call(server, 'GET', `/api/uploads/status/${jobId}`, { user: u });
  assert.equal(status.body.data.status, 'failed');
  assert.deepEqual(Object.keys(status.body.data).sort(), ['error', 'jobId', 'noteId', 'status', 'step', 'steps']);
  assert.equal(rows(u).length, 1);
  assert.equal(released(u).length, 1);
  assert.equal(released(u)[0].metadata.reason, 'processing_failed');
});

test('switch on: a document request refused before the file is read (400) gives the slot back', async () => {
  const u = fresh();
  for (const p of ['/api/uploads/pdf', '/api/uploads/slideshow', '/api/uploads/scan', '/api/uploads/scan/batch']) {
    assert.equal((await h.call(server, 'POST', p, { user: u, body: {} })).status, 400, p);
  }
  await settle();
  assert.equal(rows(u).length, 4);
  assert.equal(released(u).length, 4);
});

test('switch on: a paying user is not affected (50 attempts a day, no upgrade prompt)', async () => {
  const u = fresh();
  h.db.subscriptions = [{ user_id: u, status: 'active', current_period_end: null, product_id: 'pro', platform: 'android', is_trial: false }];
  for (let i = 0; i < 7; i++) assert.equal((await send(u)).status, 201);
  h.db.usage_tracking.push(...h.usage(u, 'upload', 43));
  const r = await send(u);
  assert.equal(r.status, 429);
  assert.equal(r.body.details.limit, 50);
  assert.equal(r.body.details.upgradeRequired, false);
});

test('switch off: unchanged. A failed attempt uses the cap of 10, the row is written as before and never marked', async () => {
  delete process.env.FREE_DAILY_ALLOWANCE;
  const u = fresh();
  video.next = fail(new AppError('Invalid YouTube URL', 400));
  for (let i = 0; i < 10; i++) assert.equal((await send(u)).status, 400);
  assert.equal(rows(u).length, 10);
  assert.equal(released(u).length, 0);
  assert.ok(rows(u).every((r) => !('id' in r) && JSON.stringify(r.metadata) === '{"via":"daily_cap"}'));
  video.next = note;
  const r = await send(u);
  assert.equal(r.status, 429);
  assert.equal(r.body.details.limit, 10);
  assert.equal(r.body.details.upgradeRequired, false);
  assert.match(r.body.error, /^You have reached today's limit of 10 uploads\./);
});
