// YouTube transcripts in the language the video is spoken in: the vendor answers with an English track for some Polish videos.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
const stub = (rel, exports) => { const abs = require.resolve(rel); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports }; };
stub('../src/utils/logger', { logger: { info() {}, warn() {}, error() {}, debug() {} } });
stub('../src/utils/failureReporter', { reportCounted() {}, reportFailure: async () => {}, reportBackendError() {} });
const notes = [];
stub('../src/services/noteService', { createNote: async (userId, n) => { const note = { id: `note-${notes.length + 1}`, user_id: userId, ...n }; notes.push(note); return note; } });

const { YouTubeTranscriptService } = require('../src/services/youtubeTranscriptService');
const { createTranscriptGeneration } = require('../src/services/transcriptGeneration');
const { createSupadataClient, SupadataError } = require('../src/services/supadataClient');
const SAMPLES = require('./helpers/languageSamples');

const URL_ = 'https://youtube.com/shorts/tBuufJZo_Kg';
const POLISH_TITLE = 'MUSISZ WIEDZIEĆ || Dlaczego wiele współczesnych kobiet potrzebuje jasnych granic?';
const EN_TRACK = `Hello everyone. Today&amp;#39;s episode is essentially simple and straightforward, but because the content is wildly unpopular. ${SAMPLES.en.long}`;
const PL_TRACK = `Witajcie. Dzisiaj odcinek, który w zasadzie jest prosty i oczywisty, ale ponieważ treść jest szalenie niepopularna. ${SAMPLES.pl.long}`;

function setup({ title = POLISH_TITLE, tracks, generate }) {
  const calls = [];
  const supadata = {
    transcript: async (id, mode, opts) => {
      calls.push(mode === 'native' ? `native${opts?.lang ? `:${opts.lang}` : ''}` : mode);
      if (mode === 'generate') return generate();
      const t = tracks[opts?.lang || ''];
      if (t instanceof Error) throw t;
      return t;
    },
    metadata: async () => ({ type: 'video', durationSeconds: 100 }),
    balance: async () => ({ used: 1, max: 30000 }),
    pollJob: async () => ({ content: '', lang: null }),
  };
  const rows = [];
  const book = {
    latest: async () => null,
    reserve: async (p) => { rows.push(p); return { ok: true, id: rows.length, month_credits: 1 }; },
    update: async () => {},
    findNote: async () => null,
  };
  const generation = createTranscriptGeneration({ supadata, ledger: book, env: { YOUTUBE_GENERATE_ENABLED: 'true' } });
  const service = new YouTubeTranscriptService({ supadata, generation });
  service.getVideoInfo = async () => ({ title, author_name: 'Kanał', thumbnail_url: 'x' });
  return { service, calls };
}
const lastNote = () => notes[notes.length - 1];

test('the reported pattern: English track labelled "none" for a Polish-titled video -> asks for the Polish track and stores that', async () => {
  const { service, calls } = setup({ tracks: {
    '': { content: EN_TRACK, lang: 'none', availableLangs: ['none'] },
    pl: { content: PL_TRACK, lang: 'pl', availableLangs: ['en', 'pl'] },
  } });
  const out = await service.processVideoUrl('u1', 'https://youtu.be/GiQcxxya4ws');
  assert.deepEqual(calls, ['native', 'native:pl']);
  assert.match(out.note.content, /^Witajcie\. Dzisiaj odcinek/);
  assert.equal(out.note.metadata.transcript_language, 'pl');
  assert.equal(out.note.metadata.caption_language_mismatch, undefined);
});

test('the Polish track does not exist: the English text is kept (a note beats none), labelled en, and the wanted language is recorded', async () => {
  const { service, calls } = setup({ tracks: {
    '': { content: EN_TRACK, lang: 'none', availableLangs: ['none'] },
    pl: { content: EN_TRACK, lang: 'en', availableLangs: ['en'] },
  } });
  const out = await service.processVideoUrl('u1', 'https://youtu.be/GiQcxxya4ws');
  assert.deepEqual(calls, ['native', 'native:pl']);
  assert.equal(out.note.metadata.transcript_language, 'en');
  assert.equal(out.note.metadata.caption_language_mismatch, 'pl');
  assert.ok(!out.note.content.includes('&amp;'), 'entities decoded');
  assert.match(out.note.content, /Today's episode/);
});

test('the second request failing does not fail the note', async () => {
  const { service } = setup({ tracks: {
    '': { content: EN_TRACK, lang: 'none', availableLangs: ['none'] },
    pl: new SupadataError('transcript-unavailable', null, { status: 206, billed: 1 }),
  } });
  const out = await service.processVideoUrl('u1', 'https://youtu.be/GiQcxxya4ws');
  assert.equal(out.note.metadata.caption_language_mismatch, 'pl');
});

test('a track that already matches is never re-fetched (one request, same cost as before)', async () => {
  const { service, calls } = setup({ tracks: { '': { content: PL_TRACK, lang: 'pl', availableLangs: ['pl'] } } });
  const out = await service.processVideoUrl('u1', 'https://youtu.be/pJKnRKlGs7E');
  assert.deepEqual(calls, ['native']);
  assert.equal(out.note.metadata.transcript_language, 'pl');
});

test('English video with English captions: one request', async () => {
  const { service, calls } = setup({ title: 'How memory works in the human brain, explained simply', tracks: { '': { content: EN_TRACK, lang: 'en', availableLangs: ['en'] } } });
  await service.processVideoUrl('u1', 'https://youtu.be/abcDEF12_-3');
  assert.deepEqual(calls, ['native']);
});

test('a title too short to tell the language (a Short titled with the date) never triggers a second request', async () => {
  const { service, calls } = setup({ title: '2 grudnia 2026', tracks: { '': { content: EN_TRACK, lang: 'none', availableLangs: ['none'] } } });
  const out = await service.processVideoUrl('u1', URL_);
  assert.deepEqual(calls, ['native']);
  assert.equal(out.note.metadata.transcript_language, 'en');
});

test('the stored language is the detected one, not the vendor label: "none" and "auto" are not stored when the text can be read', async () => {
  const { service } = setup({ title: 'Kanał', tracks: { '': { content: PL_TRACK, lang: 'none', availableLangs: ['none'] } } });
  const out = await service.processVideoUrl('u1', 'https://youtu.be/abcDEF12_-3');
  assert.equal(out.note.metadata.transcript_language, 'pl');
});

test('no captions (a phone-recorded Short): the generated transcript is stored with its real language', async () => {
  const { service, calls } = setup({
    title: '2 grudnia 2026',
    tracks: { '': new SupadataError('transcript-unavailable', null, { status: 206, billed: 1 }) },
    generate: async () => ({ content: SAMPLES.pl.long, lang: null, billed: 4 }),
  });
  const out = await service.processVideoUrl('u1', URL_);
  assert.deepEqual(calls, ['native', 'generate']);
  assert.equal(out.stats.transcriptSource, 'supadata_generated');
  assert.equal(out.note.metadata.transcript_language, 'pl');
  assert.equal(lastNote().metadata.transcript_language, 'pl');
});

test('too little text to detect: the vendor label is used when it is a real code, else auto', async () => {
  const a = setup({ title: 'X', tracks: { '': { content: 'Tak.', lang: 'pl', availableLangs: ['pl'] } } });
  assert.equal((await a.service.processVideoUrl('u1', 'https://youtu.be/abcDEF12_-3')).note.metadata.transcript_language, 'pl');
  const b = setup({ title: 'X', tracks: { '': { content: 'Tak.', lang: 'none', availableLangs: ['none'] } } });
  assert.equal((await b.service.processVideoUrl('u1', 'https://youtu.be/abcDEF12_-3')).note.metadata.transcript_language, 'auto');
});

test('the vendor client sends lang only for native captions, only a well-formed code, and keeps availableLangs', async () => {
  const seen = [];
  const fetchImpl = async (url) => { seen.push(new URL(url)); return { status: 200, ok: true, headers: { get: () => '1' }, json: async () => ({ content: 'Witajcie', lang: 'pl', availableLangs: ['en', 'pl'] }) }; };
  const client = createSupadataClient({ apiKey: 'k', fetchImpl });
  const r = await client.transcript('abcDEF12_-3', 'native', { lang: 'pl' });
  assert.equal(seen[0].searchParams.get('lang'), 'pl');
  assert.deepEqual(r.availableLangs, ['en', 'pl']);
  await client.transcript('abcDEF12_-3', 'native');
  assert.equal(seen[1].searchParams.has('lang'), false);
  await client.transcript('abcDEF12_-3', 'generate', { lang: 'pl' });
  assert.equal(seen[2].searchParams.has('lang'), false, 'generate transcribes in the language of the video');
  await client.transcript('abcDEF12_-3', 'native', { lang: 'pl&mode=generate' });
  assert.equal(seen[3].searchParams.has('lang'), false, 'a malformed code is not forwarded');
});
