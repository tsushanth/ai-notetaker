// What the apps send as `url` becomes one plain watch link, so every valid shape gets past the link check (fix wave 2026-12-25).
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
const stub = (rel, exports) => { const abs = require.resolve(rel); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports }; };
stub('../src/utils/logger', { logger: { info() {}, warn() {}, error() {}, debug() {} } });
const reports = [];
stub('../src/utils/failureReporter', { reportCounted: (...a) => reports.push(a), reportFailure: async (...a) => reports.push(a), reportBackendError() {} });
stub('../src/services/noteService', { createNote: async (userId, n) => ({ id: 'note-1', user_id: userId, ...n }) });

const { normalizeYouTubeVideoUrl } = require('../src/utils/youtubeUrl');
const { schemas } = require('../src/middleware/validation');
const { YouTubeTranscriptService } = require('../src/services/youtubeTranscriptService');
const { createTranscriptGeneration, lengthBucket } = require('../src/services/transcriptGeneration');
const { SupadataError } = require('../src/services/supadataClient');

const ID = 'dQw4w9WgXcQ';
const WATCH = `https://www.youtube.com/watch?v=${ID}`;

const VALID = [
  `https://www.youtube.com/watch?v=${ID}`,
  `https://youtube.com/watch?v=${ID}`,
  `http://www.youtube.com/watch?v=${ID}`,
  `www.youtube.com/watch?v=${ID}`,
  `youtube.com/watch?v=${ID}`,
  `https://m.youtube.com/watch?v=${ID}&t=30s`,
  `https://m.youtube.com/watch?app=desktop&v=${ID}`,
  `https://music.youtube.com/watch?v=${ID}&si=abc`,
  `https://gaming.youtube.com/watch?v=${ID}`,
  `https://www.youtube.com/watch?list=PL1234567890ABCDEF&v=${ID}&index=3`,
  `https://www.youtube.com/watch?v=${ID}&list=PL1234567890ABCDEF`,
  `https://www.youtube.com/watch?v=${ID}&ab_channel=Some_Channel&pp=ygUF`,
  `https://www.youtube.com/watch?v=${ID}&amp;t=30`,
  `https://www.youtube.com/watch?v=${ID}#t=1m`,
  `https://www.youtube.com/watch/?v=${ID}`,
  `https://youtu.be/${ID}`,
  `https://youtu.be/${ID}?si=AbCdEf123`,
  `https://youtu.be/${ID}?t=42`,
  `https://youtu.be/${ID}?si=abc&t=42`,
  `youtu.be/${ID}`,
  `https://www.youtu.be/${ID}`,
  `https://www.youtube.com/shorts/${ID}`,
  `https://youtube.com/shorts/${ID}?feature=share`,
  `https://m.youtube.com/shorts/${ID}?si=abc`,
  `https://www.youtube.com/live/${ID}`,
  `https://www.youtube.com/live/${ID}?si=abc&feature=share`,
  `https://m.youtube.com/live/${ID}`,
  `https://www.youtube.com/embed/${ID}`,
  `https://www.youtube.com/embed/${ID}?start=10`,
  `https://www.youtube-nocookie.com/embed/${ID}`,
  `https://www.youtube.com/v/${ID}`,
  `https://www.youtube.com/e/${ID}`,
  `HTTPS://WWW.YOUTUBE.COM/watch?v=${ID}`,
  `How to learn fast https://youtu.be/${ID}?si=abc`,
  `How to learn fast - YouTube\nhttps://youtu.be/${ID}`,
  `Watch this: https://www.youtube.com/watch?v=${ID}.`,
  `(see https://youtu.be/${ID})`,
  `<https://youtu.be/${ID}>`,
  `[my video](https://youtu.be/${ID})`,
  `\u0926\u0947\u0916\u0947\u0902 https://youtu.be/${ID}?si=abc\u2026`,
  `\u00A0https://youtu.be/${ID}\u00A0`,
  `https://www.google.com/url?q=https://www.youtube.com/watch?v=${ID}&sa=D`,
  `https://www.google.com/url?sa=t&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D${ID}&usg=x`,
  `https://www.youtube.com/attribution_link?a=x&u=%2Fwatch%3Fv%3D${ID}%26feature%3Dshare`,
];

const NOT_VIDEOS = [
  '', '   ', 'hello world', ID, 'programming',
  'https://www.youtube.com/', 'https://www.youtube.com/@somechannel', 'https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv',
  'https://www.youtube.com/playlist?list=PL1234567890ABCDEF', 'https://www.youtube.com/watch?list=PL1234567890ABCDEF',
  'https://www.youtube.com/results?search_query=learn+fast', 'https://www.youtube.com/shorts/abc', 'https://www.youtube.com/watch?v=short',
  `https://notyoutube.com/watch?v=${ID}`, `https://youtube.com.evil.example/watch?v=${ID}`, 'https://vimeo.com/123456789',
  'https://www.instagram.com/reel/AbCdEfGhIjK/', 'https://vt.tiktok.com/ZSabcdef/', `https://www.youtube.com/watch?v=${ID}x`,
];

test('every valid shape becomes the plain watch link', () => {
  for (const input of VALID) assert.equal(normalizeYouTubeVideoUrl(input), WATCH, JSON.stringify(input));
});

test('text with no single video in it is left alone', () => {
  for (const input of NOT_VIDEOS) assert.equal(normalizeYouTubeVideoUrl(input), null, JSON.stringify(input));
  assert.equal(normalizeYouTubeVideoUrl(undefined), null);
  assert.equal(normalizeYouTubeVideoUrl(42), null);
});

test('a normalized link passes the request check and the service link check', () => {
  const service = new YouTubeTranscriptService({});
  for (const input of VALID) {
    const url = normalizeYouTubeVideoUrl(input);
    assert.equal(schemas.processVideoUrl.validate({ url }).error, undefined, input);
    assert.ok(service.isValidVideoUrl(url));
    assert.equal(service.extractYouTubeId(url), ID);
  }
});

// The route, end to end through express: older apps send the pasted text as it is.
test('POST /video-url accepts share text, no-scheme and nocookie links that used to get a bare 400', async () => {
  const express = require('express');
  const seen = [];
  const abs = require.resolve('../src/services/youtubeTranscriptService');
  const real = require.cache[abs];
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: {
    isGenerating: () => false, generationJob: () => null,
    processVideoUrl: async (userId, url) => { seen.push(url); return { note: { id: 'n1' }, stats: {} }; },
  } };
  try {
    const { normalizeYouTubeVideoUrl: n } = require('../src/utils/youtubeUrl');
    const { validate } = require('../src/middleware/validation');
    // Same order as the route: normalize, (cap), validate, handler.
    const app = express();
    app.use(express.json());
    app.post('/video-url', (req, res, next) => { const l = typeof req.body?.url === 'string' ? n(req.body.url) : null; if (l) req.body.url = l; next(); },
      validate('processVideoUrl'), async (req, res) => res.status(201).json(await require('../src/services/youtubeTranscriptService').processVideoUrl('u', req.validatedBody.url)));
    app.use((err, req, res, next) => res.status(err.statusCode || 400).json({ error: err.message })); // eslint-disable-line no-unused-vars
    const server = app.listen(0);
    const port = server.address().port;
    const post = (url) => fetch(`http://127.0.0.1:${port}/video-url`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) }).then((r) => r.status);
    try {
      for (const input of [`How to learn fast https://youtu.be/${ID}?si=abc`, `youtube.com/watch?v=${ID}`, `https://www.youtube-nocookie.com/embed/${ID}`]) {
        assert.equal(await post(input), 201, input);
      }
      assert.ok(seen.every((u) => u === WATCH));
      // Not a video: passed on unchanged, so the service refuses it as before.
      await post('https://www.youtube.com/@somechannel');
      assert.equal(seen.at(-1), 'https://www.youtube.com/@somechannel');
      assert.equal(await post('Video title youtube.com/@somechannel'), 400);
    } finally { server.close(); }
  } finally { require.cache[abs] = real; }
});

test('the route really runs the normalizer before the allowance and the link check', () => {
  const src = require('node:fs').readFileSync(require.resolve('../src/routes/uploads.js'), 'utf8');
  assert.match(src, /router\.post\('\/video-url', normalizeVideoLink, capUnlessGenerating, validate\('processVideoUrl'\)/);
});

function captionsService(captions, { retryDelayMs = 0 } = {}) {
  let calls = 0;
  const supadata = { transcript: async () => { calls += 1; return captions(calls); } };
  const service = new YouTubeTranscriptService({ supadata, generation: createTranscriptGeneration({ supadata, ledger: {}, env: {} }) });
  service.retryDelayMs = retryDelayMs;
  return { service, calls: () => calls };
}

test('a vendor hiccup on the captions request is tried once more', async () => {
  for (const err of [new SupadataError('timeout', 'TimeoutError'), new SupadataError('network', 'x'), new SupadataError('internal-error', 'HTTP 500', { status: 500 }),
    new SupadataError('limit-exceeded', 'HTTP 429', { status: 429 }), new SupadataError('http-error', 'HTTP 502', { status: 502 })]) {
    const { service, calls } = captionsService((n) => { if (n === 1) throw err; return { content: 'the captions', lang: 'en' }; });
    const got = await service.getCaptions(ID, 50_000);
    assert.equal(got.content, 'the captions', err.code);
    assert.equal(calls(), 2);
  }
});

test('no second try for a refusal, used-up credits, no captions, or too little time left', async () => {
  const cases = [
    [new SupadataError('limit-exceeded', 'HTTP 429', { status: 429, creditsUsedUp: true }), 50_000, 'TRANSCRIPT_SERVICE_ERROR'],
    [new SupadataError('not-found', 'HTTP 404', { status: 404 }), 50_000, 'VIDEO_UNAVAILABLE'],
    [new SupadataError('invalid-request', 'HTTP 400', { status: 400 }), 50_000, 'NO_TRANSCRIPT'],
    [new SupadataError('timeout', 'TimeoutError'), 5_000, 'TRANSCRIPT_SERVICE_ERROR'],
  ];
  for (const [err, budget, code] of cases) {
    const { service, calls } = captionsService(() => { throw err; });
    await assert.rejects(service.getCaptions(ID, budget), (e) => { assert.equal(e.publicCode, code); return true; });
    assert.equal(calls(), 1, err.code);
  }
  const { service } = captionsService(() => { throw new SupadataError('transcript-unavailable', null, { status: 206 }); });
  assert.equal(await service.getCaptions(ID, 50_000), null);
});

test('a "could not fetch" failure carries the vendor code for the failure report', async () => {
  const { service, calls } = captionsService(() => { throw new SupadataError('job-timeout', 'job still running'); });
  await assert.rejects(service.getCaptions(ID, 50_000), (e) => { assert.equal(e.publicCode, 'TRANSCRIPT_SERVICE_ERROR'); assert.equal(e.vendorCode, 'job-timeout'); return true; });
  assert.equal(calls(), 1);
});

test('refused over-long videos are counted by length only', async () => {
  assert.equal(lengthBucket(21 * 60), '20-30');
  assert.equal(lengthBucket(50 * 60), '45-60');
  assert.equal(lengthBucket(4 * 3600), '180+');
  reports.length = 0;
  const supadata = {
    transcript: async () => { throw new SupadataError('transcript-unavailable', null, { status: 206 }); },
    metadata: async () => ({ type: 'video', durationSeconds: 75 * 60 }),
  };
  const book = { latest: async () => null };
  const service = new YouTubeTranscriptService({ supadata, generation: createTranscriptGeneration({ supadata, ledger: book, env: { YOUTUBE_GENERATE_ENABLED: 'true' } }) });
  service.getVideoInfo = async () => ({ title: 'T' });
  await assert.rejects(service.processVideoUrl('u1', `https://youtu.be/${ID}`), (e) => e.publicCode === 'NO_CAPTIONS_TOO_LONG');
  const r = reports.find((a) => a[0] === 'youtube_too_long');
  assert.ok(r);
  assert.deepEqual(r[2], { minutes: '60-90' });
  assert.ok(!JSON.stringify(r).includes(ID));
});
