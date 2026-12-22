// Monitoring added on top of the failure reporter: signal counters and bursts (Haiku fallbacks, output sanity), the extra feature
// health rules, the web checkout watch and the daily summary. Every string here is made up for the test.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const swap = (rel, exports) => { const p = require.resolve(path.join(__dirname, '../src', rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
const reports = []; const beats = [];
swap('utils/logger.js', { logger: { info() {}, warn() {}, error() {}, debug() {} } });
swap('utils/failureReporter.js', {
  reportFailure: (flow, err, ctx) => { reports.push({ flow, message: err.message, ctx }); },
  reportCounted: (flow, message, ctx) => { reports.push({ flow, message, ctx, counted: true }); return true; },
  heartbeat: (job) => { beats.push(job); },
});

const signals = require('../src/services/signals');
const { MemoryStore } = require('../src/services/costGuard');
const { checkFormattedNote, checkTextAnswer } = require('../src/utils/outputSanity');
const health = require('../src/services/featureHealth');
const watch = require('../src/services/webCheckoutWatch');
const { buildSummary, loadDailySummary } = require('../src/services/dailySummary');

const HOUR = 3600_000;
const NOW = Date.parse('2026-12-15T12:00:00Z');
const ago = (h) => new Date(NOW - h * HOUR).toISOString();

// ------------------------------------------------------------------ signals

test('a signal is counted per day under sig:<name>:<parts>, with names made safe for the counter table', async () => {
  signals._resetForTests();
  const store = new MemoryStore();
  signals.count('haiku_fallback', ['formatting', 'http-400'], { now: NOW });
  signals.count('haiku_fallback', ['formatting', 'http-400'], { now: NOW });
  signals.count('haiku_fallback', ['Quiz', 'No Text!'], { now: NOW });
  await signals.flush({ store });
  const rows = await store.get('2026-12-15', 'sig:');
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.key, r.n])), { 'sig:haiku_fallback:formatting:http-400': 2, 'sig:haiku_fallback:quiz:no-text': 1 });
  for (const r of rows) assert.match(r.key, /^[a-z0-9:_.-]{1,120}$/); // the table's own check
});

test('counts survive a store that is down and are written on the next flush', async () => {
  signals._resetForTests();
  const store = new MemoryStore(); store.down = true;
  signals.count('output_sanity', ['formatting', 'empty'], { now: NOW });
  await signals.flush({ store });
  store.down = false;
  await signals.flush({ store });
  assert.deepEqual(await store.get('2026-12-15', 'sig:'), [{ key: 'sig:output_sanity:formatting:empty', n: 1 }]);
});

test('more than 12 different counters in one flush are written in several calls (the database function takes 12 at most)', async () => {
  signals._resetForTests();
  const store = new MemoryStore();
  for (let i = 0; i < 30; i++) signals.count('x', [`k${i}`], { now: NOW });
  await signals.flush({ store });
  assert.equal((await store.get('2026-12-15', 'sig:x:')).length, 30);
  assert.equal(store.calls, 3);
});

test('a burst reports at the threshold with a breakdown, then not again inside the cooldown', () => {
  signals._resetForTests();
  const sent = [];
  const opts = (now) => ({ now, report: (flow, err, ctx) => sent.push({ flow, message: err.message, ctx }), message: (top) => `keeps happening (most: ${top})` });
  assert.equal(signals.burst('thing', 'a/x', opts(NOW)), false);
  assert.equal(signals.burst('thing', 'a/x', opts(NOW + 60_000)), false);
  assert.equal(signals.burst('thing', 'b/y', opts(NOW + 120_000)), true);
  assert.deepEqual(sent[0], { flow: 'thing', message: 'keeps happening (most: a/x)', ctx: { count: '3', window_min: '60', breakdown: 'a/x=2 b/y=1' } });
  // `flow` names the report only: the events are still counted together under the signal's name.
  assert.equal(signals.burst('other', 'a', { ...opts(NOW), threshold: 1, flow: 'other_sustained' }), true);
  assert.equal(sent.pop().flow, 'other_sustained');
  assert.equal(signals.burst('thing', 'a/x', opts(NOW + 30 * 60_000)), false); // cooldown
  assert.equal(signals.burst('thing', 'a/x', opts(NOW + 62 * 60_000)), false); // cooldown over, but only 2 events are still inside the hour
  assert.equal(signals.burst('thing', 'a/x', opts(NOW + 63 * 60_000)), true);
  assert.equal(sent.length, 2);
});

test('events spread over more than the window never make a burst', () => {
  signals._resetForTests();
  const sent = [];
  for (let i = 0; i < 6; i++) signals.burst('slow', 'a', { now: NOW + i * 31 * 60_000, report: () => sent.push(1) });
  assert.equal(sent.length, 0);
});

test('Haiku fallback: the first one is reported with its reason and what it means, the third in an hour reports the run', async () => {
  signals._resetForTests(); reports.length = 0;
  const store = new MemoryStore();
  for (let i = 0; i < 3; i++) signals.haikuFallback({ feature: 'formatting', reason: 'http-400' }, { now: NOW + i * 1000 });
  await signals.flush({ store });
  const first = reports.find((r) => r.counted);
  assert.equal(first.flow, 'haiku_fallback');
  assert.equal(first.message, 'Haiku 5.5 fell back to the default model (formatting, http-400)');
  assert.match(first.ctx.meaning, /rejected the request parameters/);
  // The single event keeps the flow haiku_fallback (mailed); the run has its own flow, which the failure reporter pages on.
  assert.deepEqual(reports.filter((r) => r.counted).map((r) => r.flow), ['haiku_fallback', 'haiku_fallback', 'haiku_fallback']);
  const run = reports.filter((r) => !r.counted);
  assert.equal(run.length, 1);
  assert.equal(run[0].flow, 'haiku_fallback_sustained');
  assert.equal(signals.SUSTAINED_FLOWS.haikuFallback, 'haiku_fallback_sustained');
  assert.equal(run[0].message, 'Haiku 5.5 keeps falling back to the default model (most: formatting/http-400)');
  assert.equal(run[0].ctx.count, '3');
  assert.match(run[0].ctx.meaning, /HAIKU_FEATURES=none/);
  assert.deepEqual(await store.get('2026-12-15', 'sig:haiku_fallback'), [{ key: 'sig:haiku_fallback:formatting:http-400', n: 3 }]);
});

test('a different reason for the same feature has its own message, so it is not hidden behind the first', () => {
  signals._resetForTests(); reports.length = 0;
  signals.haikuFallback({ feature: 'quiz', reason: 'http-529' }, { now: NOW });
  signals.haikuFallback({ feature: 'quiz', reason: 'http-400' }, { now: NOW + 1 });
  assert.deepEqual(reports.filter((r) => r.counted).map((r) => r.message), [
    'Haiku 5.5 fell back to the default model (quiz, http-529)', 'Haiku 5.5 fell back to the default model (quiz, http-400)']);
});

test('one or two Haiku fallbacks in an hour never use the sustained flow', () => {
  signals._resetForTests(); reports.length = 0;
  signals.haikuFallback({ feature: 'summary', reason: 'http-529' }, { now: NOW });
  signals.haikuFallback({ feature: 'summary', reason: 'http-529' }, { now: NOW + 59 * 60_000 });
  signals.haikuFallback({ feature: 'summary', reason: 'http-529' }, { now: NOW + 61 * 60_000 }); // the first has left the hour
  assert.equal(reports.some((r) => r.flow === 'haiku_fallback_sustained'), false);
  assert.ok(reports.every((r) => r.flow === 'haiku_fallback'));
});

test('formatting failed: one failure is the single flow; the third in an hour reports the run under its own flow, once an hour', async () => {
  signals._resetForTests(); reports.length = 0;
  const store = new MemoryStore();
  assert.equal(signals.formattingFailed({ cause: 'http-400', sourceType: 'video' }, { now: NOW }), false);
  assert.equal(signals.formattingFailed({ cause: 'http-400', sourceType: 'video' }, { now: NOW + 1000 }), false);
  assert.deepEqual(reports.map((r) => [r.flow, r.message, !!r.counted]), [
    ['formatting_failed', 'Note formatting failed, basic format used (http-400)', true],
    ['formatting_failed', 'Note formatting failed, basic format used (http-400)', true]]);
  assert.equal(reports[0].ctx.source_type, 'video');
  assert.equal(signals.formattingFailed({ cause: 'TypeError', sourceType: 'pdf' }, { now: NOW + 2000 }), true);
  const run = reports.filter((r) => !r.counted);
  assert.deepEqual(run.map((r) => [r.flow, r.message, r.ctx.count, r.ctx.breakdown]), [
    ['formatting_failed_sustained', 'Note formatting keeps failing, basic format used (most: http-400)', '3', 'http-400=2 TypeError=1']]);
  assert.equal(signals.SUSTAINED_FLOWS.formattingFailed, 'formatting_failed_sustained');
  assert.equal(signals.formattingFailed({ cause: 'http-400', sourceType: 'video' }, { now: NOW + 30 * 60_000 }), false); // inside the hour's cooldown
  assert.equal(reports.filter((r) => !r.counted).length, 1);
  await signals.flush({ store });
  assert.deepEqual(await store.get('2026-12-15', 'sig:formatting_failed'), [{ key: 'sig:formatting_failed:http-400', n: 3 }, { key: 'sig:formatting_failed:typeerror', n: 1 }]);
});

// ------------------------------------------------------------------ output sanity

test('a formatted note: empty, declined or a fraction of the source is caught; a normal note is not', () => {
  const source = 'The cell membrane controls what enters and leaves the cell. '.repeat(100); // 6,000 characters
  const good = `## The cell membrane\n\n${'• It controls what enters and leaves the cell.\n'.repeat(40)}`;
  assert.equal(checkFormattedNote({ source, formatted: good, stopReason: 'end_turn' }), null);
  assert.equal(checkFormattedNote({ source, formatted: '   \n ' }), 'empty');
  assert.equal(checkFormattedNote({ source, formatted: undefined }), 'empty');
  assert.equal(checkFormattedNote({ source, formatted: good, stopReason: 'refusal' }), 'refusal');
  assert.equal(checkFormattedNote({ source, formatted: "I'm sorry, but I can't help with formatting this content." }), 'refusal');
  assert.equal(checkFormattedNote({ source, formatted: 'I cannot format these notes because they appear to be incomplete. Could you share the full text?' }), 'refusal');
  assert.equal(checkFormattedNote({ source, formatted: '## Cells\n\n• Membranes matter.' }), 'too_short');
});

test('the checks stay out of the way of honest results', () => {
  // A short source is never judged on length; a note that merely starts with "I" is not a refusal; a long condensed note passes.
  assert.equal(checkFormattedNote({ source: 'Buy milk. Call the dentist at four. '.repeat(8), formatted: '## To do\n\n• Buy milk' }), null);
  assert.equal(checkFormattedNote({ source: 'x'.repeat(500), formatted: '## Diary\n\nI can not wait for the trip.' }), null);
  assert.equal(checkFormattedNote({ source: 'x'.repeat(500), formatted: 'I think, therefore I am: notes on Descartes.' }), null);
  const huge = 'word '.repeat(70000); // 350,000 characters: condensed on purpose
  assert.equal(checkFormattedNote({ source: huge, formatted: `## Long lecture\n\n${'• point\n'.repeat(600)}` }), null);
  assert.equal(checkFormattedNote({ source: huge, formatted: `## Long lecture\n\n${'• point\n'.repeat(100)}` }), 'too_short');
});

test('a text answer is only rejected when it is empty or the model declined', () => {
  assert.equal(checkTextAnswer({ text: 'Short answer.', stopReason: 'end_turn' }), null);
  assert.equal(checkTextAnswer({ text: ' ' }), 'empty');
  assert.equal(checkTextAnswer({ text: 'partial', stopReason: 'refusal' }), 'refusal');
});

test('formatting: a broken result is not stored; the basic format is returned, counted and reported', async () => {
  signals._resetForTests(); reports.length = 0;
  const replies = [];
  swap('config/openai.js', { anthropic: { messages: { create: async () => { const r = replies.shift(); if (r instanceof Error) throw r; return r; } } }, MODELS: { GPT4_MINI: 'default-model' }, llmUsage: { withFeature: (f, fn) => fn() } });
  swap('config/supabase.js', { supabaseAdmin: {} });
  delete require.cache[require.resolve('../src/services/formattingService')];
  const svc = require('../src/services/formattingService');
  const raw = 'First paragraph about osmosis and diffusion in cells.\n\n\n\nSecond paragraph about active transport. '.repeat(20);
  const reply = (text, stop = 'end_turn') => ({ content: [{ type: 'text', text }], stop_reason: stop, model: 'claude-haiku-5-5' });

  replies.push(reply("I'm sorry, I can't format this."));
  assert.equal(await svc.formatNoteContent(raw, 'video', 'Cells'), svc.basicFormat(raw));
  assert.deepEqual(reports.filter((r) => r.flow === 'output_sanity').map((r) => r.message), ['AI output failed a sanity check (formatting: refusal)']);
  assert.equal(JSON.stringify(reports).includes('osmosis'), false); // never note text

  replies.push(reply('## Cells\n\n• ok'));
  assert.equal(await svc.formatNoteContent(raw, 'video', 'Cells'), svc.basicFormat(raw));
  assert.equal(reports.at(-1).message, 'AI output failed a sanity check (formatting: too_short)');

  const good = `## Transport in cells\n\n${'• Osmosis moves water across a membrane.\n'.repeat(30)}`;
  replies.push(reply(good));
  assert.equal(await svc.formatNoteContent(raw, 'video', 'Cells'), good);

  // Both models fail: basic format as before, and now somebody hears about it.
  reports.length = 0;
  const err = Object.assign(new Error('bad request'), { status: 400 });
  replies.push(err, err);
  assert.equal(await svc.formatNoteContent(raw, 'video', 'Cells'), svc.basicFormat(raw));
  assert.ok(reports.some((r) => r.flow === 'haiku_fallback' && r.message.includes('(formatting, http-400)')));
  assert.ok(reports.some((r) => r.flow === 'formatting_failed' && r.message === 'Note formatting failed, basic format used (http-400)'));
  assert.equal(reports.some((r) => /_sustained$/.test(r.flow)), false); // one failure is not a run

  // Two more inside the hour: the run is reported once, under the sustained flow, and never carries note text.
  replies.push(err, err, err, err);
  await svc.formatNoteContent(raw, 'video', 'Cells');
  await svc.formatNoteContent(raw, 'video', 'Cells');
  assert.deepEqual(reports.filter((r) => r.flow === 'formatting_failed_sustained').map((r) => r.message), ['Note formatting keeps failing, basic format used (most: http-400)']);
  assert.deepEqual(reports.filter((r) => r.flow === 'haiku_fallback_sustained').map((r) => r.message), ['Haiku 5.5 keeps falling back to the default model (most: formatting/http-400)']);
  assert.equal(JSON.stringify(reports).includes('osmosis'), false);
});

// ------------------------------------------------------------------ feature health

const weekRow = (feature, ok7, ok24 = 0, a24 = ok24) => ({ feature, attempts_7d: ok7, ok_7d: ok7, attempts_24h: a24, ok_24h: ok24 });
const row = (feature, outcome, hoursAgo, user = 'u1') => ({ feature, outcome, ts: ago(hoursAgo), user_id: user });
/** `people` different accounts using `feature` once on each of the given days (0 = the last 24 hours). */
const usedBy = (feature, people, daysAgo, prefix = 'p') => daysAgo.flatMap((d) => Array.from({ length: people }, (_, i) => row(feature, 'ok', d * 24 + 1 + i * 0.1, `${prefix}${i}`)));

test('volume: far fewer people than usual got a feature to work in the last 24 hours', () => {
  const video = 'POST /api/uploads/video-url';
  const rows = [
    ...usedBy(video, 8, [1, 2, 3, 4, 5, 6]), ...usedBy(video, 1, [0]),                  // 8 people a day, 1 today
    ...usedBy('GET /api/notes', 10, [0, 1, 2, 3, 4, 5, 6]),                             // steady
    ...usedBy('POST /api/ai/quiz', 2, [1, 2, 3, 4, 5, 6]),                              // too few people to judge
    ...Array.from({ length: 300 }, (_, i) => row('GET /api/notes/:id', 'ok', 30 + i * 0.1, 'heavy')), // one heavy user is one person
    ...usedBy('POST /api/auth/login', 9, [1, 2, 3, 4, 5, 6]).map((r) => ({ ...r, user_id: null })),   // no account: not judged
  ];
  assert.deepEqual(health.evaluateVolume(rows, NOW).map((f) => [f.feature, f.code, f.ok, f.expected]), [[video, 'VOLUME_DROP_24H', 1, 8]]);
  // The whole app losing its people is one more finding, named "all features".
  const gone = [...usedBy('GET /api/notes', 10, [1, 2, 3, 4, 5, 6]), ...usedBy('GET /api/notes', 2, [0])];
  assert.deepEqual(health.evaluateVolume(gone, NOW).map((f) => f.feature).sort(), ['GET /api/notes', 'all features']);
  // 3 of 10 is above the line.
  assert.deepEqual(health.evaluateVolume([...usedBy('GET /api/notes', 10, [1, 2, 3, 4, 5, 6]), ...usedBy('GET /api/notes', 3, [0])], NOW), []);
});

test('failing now: the last three attempts failed, recently, for at least two accounts', () => {
  const f = 'POST /api/ai/summary';
  const codes = (rows) => health.evaluateRecent(rows, NOW).map((x) => [x.feature, x.code]);
  assert.deepEqual(codes([row(f, 'server_error', 0.1, 'a'), row(f, 'abandoned', 0.5, 'b'), row(f, 'server_error', 1, 'a'), row(f, 'ok', 2)]), [[f, 'FAILING_NOW']]);
  assert.deepEqual(codes([row(f, 'server_error', 0.1, 'a'), row(f, 'ok', 0.5, 'b'), row(f, 'server_error', 1, 'a')]), []);            // a success in between
  assert.deepEqual(codes([row(f, 'server_error', 0.1, 'a'), row(f, 'server_error', 0.5, 'a'), row(f, 'server_error', 1, 'a')]), []);  // one account retrying
  assert.deepEqual(codes([row(f, 'server_error', 7, 'a'), row(f, 'server_error', 8, 'b'), row(f, 'server_error', 9, 'c')]), []);      // old
  assert.deepEqual(codes([row(f, 'limit', 0.1, 'a'), row(f, 'denied', 0.5, 'b'), row(f, 'limit', 1, 'c')]), []);                      // refusals are not failures
  assert.deepEqual(codes([row(f, 'server_error', 0.1, 'a'), row(f, 'server_error', 0.5, 'b')]), []);                                  // two is not a run
});

test('went quiet: no success for a feature while the rest of the app is in use, judged against its share of the week', () => {
  const video = 'POST /api/uploads/video-url';
  // The week before today: video is one third of the signed-in traffic (300 of 900).
  const week = [...Array.from({ length: 300 }, (_, i) => row(video, 'ok', 30 + i * 0.4, `v${i % 9}`)), ...Array.from({ length: 600 }, (_, i) => row('GET /api/notes', 'ok', 30 + i * 0.2, `n${i % 9}`))];
  const busy = Array.from({ length: 50 }, (_, i) => row('GET /api/notes', 'ok', 0.2 + i * 0.1, `u${i % 5}`)); // 50 other successes in 6 hours, 5 people
  let out = health.evaluateRecent([...week, ...busy], NOW);
  assert.deepEqual(out.map((x) => [x.feature, x.code, x.hours]), [[video, 'WENT_QUIET', 6]]);
  assert.ok(out[0].expected >= 20);
  // All of its requests being refused is the same thing to the user.
  out = health.evaluateRecent([...week, ...busy, row(video, 'limit', 1), row(video, 'denied', 2)], NOW);
  assert.deepEqual(out.map((x) => x.code), ['WENT_QUIET']);
  // One success and it is not quiet.
  assert.deepEqual(health.evaluateRecent([...week, ...busy, row(video, 'ok', 3)], NOW), []);
  // A quiet night (little other traffic) is not judged.
  assert.deepEqual(health.evaluateRecent([...week, ...busy.slice(0, 10)], NOW), []);
  // One person hammering the app is not "the app is in use".
  assert.deepEqual(health.evaluateRecent([...week, ...busy.map((r) => ({ ...r, user_id: 'solo' }))], NOW), []);
  // Requests without an account (the uptime probe's sign-ins) are not traffic for this rule.
  assert.deepEqual(health.evaluateRecent([...week, ...busy.map((r) => ({ ...r, user_id: null }))], NOW), []);
});

test('went quiet: one heavy user\'s burst does not set what the feature is expected to do (chat, 2026-12-21)', () => {
  const chat = 'POST /api/ai/chat';
  // Production shape at 2026-12-21 22:29Z: chat had 78 successes in the week, 50 of them from one account within an hour on
  // 12-19; 3,303 signed-in successes in all; 859 in the last 24 hours from 14 people and none of them chat. Reported
  // WENT_QUIET with 21 expected although chat was working (it succeeded again a few hours later).
  const burst = Array.from({ length: 50 }, (_, i) => row(chat, 'ok', 56 + i * 0.015, 'heavy'));
  const others = Array.from({ length: 28 }, (_, i) => row(chat, 'ok', 30 + i * 4.5, `c${i % 8}`));
  const weekOther = Array.from({ length: 2366 }, (_, i) => row('GET /api/notes', 'ok', 25 + i * 0.06, `n${i % 14}`));
  const day = Array.from({ length: 859 }, (_, i) => row('GET /api/notes', 'ok', 0.1 + i * 0.027, `n${i % 14}`));
  assert.deepEqual(health.evaluateRecent([...burst, ...others, ...weekOther, ...day], NOW), []);
  // A busier week spread over many people (no single burst) is still judged.
  const spread = Array.from({ length: 90 }, (_, i) => row(chat, 'ok', 30 + i * 1.4, `s${i % 12}`));
  assert.deepEqual(health.evaluateRecent([...spread, ...weekOther, ...day], NOW).map((x) => [x.feature, x.code]), [[chat, 'WENT_QUIET']]);
});

test('not recording: no outcome row of any account for six hours in a week that has traffic', () => {
  const week = Array.from({ length: 250 }, (_, i) => row('GET /api/notes', 'ok', 10 + i * 0.5, `n${i % 9}`));
  assert.deepEqual(health.evaluateRecent(week, NOW, { newestAny: NOW - 7 * HOUR }).map((x) => x.code), ['NOT_RECORDING']);
  assert.deepEqual(health.evaluateRecent(week, NOW).map((x) => x.code), ['NOT_RECORDING']); // newest row is 10 hours old
  assert.deepEqual(health.evaluateRecent(week, NOW, { newestAny: NOW - HOUR }), []);
  assert.deepEqual(health.evaluateRecent(week.slice(0, 50), NOW, { newestAny: null }), []); // too little traffic to tell
});

test('the hourly check reads the recent rows without test accounts, reports each finding once a day and still beats', async () => {
  reports.length = 0; beats.length = 0;
  const f = 'POST /api/ai/flashcards';
  const recent = [row(f, 'server_error', 0.1, 'a'), row(f, 'server_error', 0.2, 'b'), row(f, 'server_error', 0.3, 'a'),
    row('POST /api/ai/chat', 'server_error', 0.1, 'tester'), row('POST /api/ai/chat', 'server_error', 0.2, 'tester'), row('POST /api/ai/chat', 'server_error', 0.3, 'tester')];
  const chain = (data) => { const q = { gte: () => q, order: () => q, range: async (a, b) => ({ data: data.slice(a, b + 1), error: null }), then: (res) => res({ data, error: null }) }; return q; };
  const db = {
    from: (t) => ({ select: () => chain(t === 'feature_health' ? [weekRow(f, 10, 0, 3)] : recent) }),
    rpc: async () => ({ data: ['tester'], error: null }),
  };
  const found = await health.checkFeatureHealth({ db, now: NOW });
  assert.deepEqual(found.map((x) => [x.feature, x.code]), [[f, 'FAILING_NOW']]);
  await health.checkFeatureHealth({ db, now: NOW + HOUR });
  assert.deepEqual(reports.map((r) => r.message), [`Feature failing (FAILING_NOW): ${f}`]);
  assert.deepEqual(beats, ['feature-health', 'feature-health']);
});

// ------------------------------------------------------------------ web checkout watch

const stripeWith = (sessions) => ({ checkout: { sessions: { list: async (q) => { stripeWith.query = q; return { data: sessions }; } } } });
const subsDb = (rowsBySub) => ({ from: () => ({ select: () => ({ eq: (_c, id) => ({ limit: async () => ({ data: rowsBySub[id] ? [rowsBySub[id]] : [], error: null }) }) }) }) });
// The list call expands each session's subscription, so a session carries its items (and the product the watch checks).
const { SCRIBEAI_PRODUCT } = require('../src/utils/stripeWebhook');
const expanded = (sub, product = SCRIBEAI_PRODUCT) => ({ id: sub, items: { data: [{ price: { id: 'price_made_up', product } }] } });
const session = (id, sub, minutesAgo = 20, product = SCRIBEAI_PRODUCT) => ({ id, mode: 'subscription', subscription: expanded(sub, product), created: Math.floor((NOW - minutesAgo * 60_000) / 1000) });

// What the failure reporter Worker does to a first line before it names the open item (app-failure-reporter worker/src/openItems.ts,
// reportKey): hex runs of 8 or more and digits become "#". Two cases must still read differently afterwards.
const workerLine = (m) => m.split('\n')[0].replace(/[0-9a-f]{8,}|\d+/gi, '#');

test('a completed checkout without a subscription row is reported once, after a grace period, naming the checkout and nothing personal', async () => {
  watch._resetForTests(); reports.length = 0; beats.length = 0;
  const stripe = stripeWith([session('cs_1', 'sub_paid'), session('cs_2', 'sub_lost'), { id: 'cs_3', mode: 'payment' }]);
  const db = subsDb({ sub_paid: { status: 'active', platform: 'web' } });
  assert.deepEqual(await watch.checkWebCheckouts({ stripe, db, now: NOW }), { completed: 2, missing: 1, reported: 0 }); // first sight: the webhook may still be on its way
  assert.equal(stripeWith.query.status, 'complete');
  assert.equal(stripeWith.query.created.gte, Math.floor((NOW - 6 * HOUR) / 1000));
  assert.deepEqual(await watch.checkWebCheckouts({ stripe, db, now: NOW + 10 * 60_000 }), { completed: 2, missing: 1, reported: 1 });
  assert.deepEqual(await watch.checkWebCheckouts({ stripe, db, now: NOW + 20 * 60_000 }), { completed: 2, missing: 1, reported: 0 }); // not twice
  assert.equal(reports.length, 1);
  assert.equal(reports[0].flow, 'web_checkout');
  assert.equal(reports[0].message, 'Stripe checkout completed but no active web subscription was recorded [case cs_2]');
  assert.equal(reports[0].ctx.row, 'none');
  assert.equal(/cs_|sub_|cus_|@/.test(JSON.stringify(reports[0].ctx)), false); // the context still carries counts and ages only
  assert.deepEqual(beats, ['web-checkout-watch', 'web-checkout-watch', 'web-checkout-watch']);
});

test('two customers without access are two different cases at the failure reporter; the same customer is one', async () => {
  watch._resetForTests(); reports.length = 0;
  const a = 'cs_live_a1KdUeQmZx7RtYwLp0NcVbHs3GjFo9TiEaWu5SyDk2MlXr8PzBnCq4JvOh6Ig';
  const b = 'cs_live_b1MnBvCxZl9KjHgFd8SaPoIuY7TrEwQ2LkJh6GfDs5AzXc4VbN3mQw0ErTy';
  const stripe = stripeWith([{ ...session(a, 'sub_one'), customer_email: 'person@example.com', customer_details: { email: 'person@example.com', name: 'A Person' } }, session(b, 'sub_two')]);
  await watch.checkWebCheckouts({ stripe, db: subsDb({}), now: NOW });
  await watch.checkWebCheckouts({ stripe, db: subsDb({}), now: NOW + 10 * 60_000 });
  assert.deepEqual(reports.map((r) => r.message), [
    `Stripe checkout completed but no active web subscription was recorded [case ${a}]`,
    `Stripe checkout completed but no active web subscription was recorded [case ${b}]`]);
  assert.notEqual(workerLine(reports[0].message), workerLine(reports[1].message));
  assert.equal(/example\.com|A Person/.test(JSON.stringify(reports)), false); // never an email address or a name
  // A restart reports the same checkout again: the same first line, so the same item.
  watch._resetForTests();
  await watch.checkWebCheckouts({ stripe, db: subsDb({}), now: NOW + 20 * 60_000 });
  await watch.checkWebCheckouts({ stripe, db: subsDb({}), now: NOW + 30 * 60_000 });
  assert.equal(reports[2].message, reports[0].message);
});

test('the case tag lets through a Stripe checkout or subscription id and nothing else', () => {
  const { caseTag } = require('../src/utils/stripeWebhook');
  assert.equal(caseTag('cs_test_a1B2c3'), ' [case cs_test_a1B2c3]');
  assert.equal(caseTag('sub_1QabcDEF234'), ' [case sub_1QabcDEF234]');
  for (const bad of ['person@example.com', 'cus_123', 'cs_live_x y', 'sub_1\nsecond line', '4242 4242 4242 4242', '', null, undefined, { id: 'sub_1' }, `cs_${'a'.repeat(200)}`]) assert.equal(caseTag(bad), ' [case unknown]', String(bad));
  // The webhook's two reports name the subscription the same way (routes/subscriptions.js).
  const routes = require('node:fs').readFileSync(path.join(__dirname, '../src/routes/subscriptions.js'), 'utf8');
  assert.match(routes, /reportCounted\('web_checkout', `Stripe subscription event has no user to attach to\$\{caseTag\(subscription\.id\)\}`/);
  assert.match(routes, /reportFailure\('web_checkout', new Error\(`Stripe subscription could not be saved\$\{caseTag\(subscription\.id\)\}`\)/);
});

test('a row that arrives in time, or a customer who cancelled since, is not reported; a row stuck on pending is', async () => {
  watch._resetForTests(); reports.length = 0;
  const stripe = stripeWith([session('cs_a', 'sub_late'), session('cs_b', 'sub_cancelled'), session('cs_c', 'sub_pending')]);
  const rows = { sub_cancelled: { status: 'expired', platform: 'web' }, sub_pending: { status: 'pending', platform: 'web' } };
  await watch.checkWebCheckouts({ stripe, db: subsDb(rows), now: NOW });
  rows.sub_late = { status: 'active', platform: 'web' };
  const out = await watch.checkWebCheckouts({ stripe, db: subsDb(rows), now: NOW + 10 * 60_000 });
  assert.deepEqual(out, { completed: 3, missing: 1, reported: 1 });
  assert.equal(reports[0].ctx.row, 'status pending');
});

test('another app\'s completed checkout on the shared Stripe account is ignored silently: no report, no lookup, still a beat', async () => {
  watch._resetForTests(); reports.length = 0; beats.length = 0;
  const vibe = session('cs_vibe', 'sub_vibe', 20, 'prod_U5vpHSIsRxVExy'); // VibeCoder's product
  const stripe = stripeWith([vibe, session('cs_ours', 'sub_ours')]);
  const looked = [];
  const db = { from: () => ({ select: () => ({ eq: (_c, id) => ({ limit: async () => { looked.push(id); return { data: [], error: null }; } }) }) }) };
  assert.deepEqual(await watch.checkWebCheckouts({ stripe, db, now: NOW }), { completed: 1, missing: 1, reported: 0 });
  assert.deepEqual(stripeWith.query.expand, ['data.subscription']);
  assert.deepEqual(await watch.checkWebCheckouts({ stripe, db, now: NOW + 10 * 60_000 }), { completed: 1, missing: 1, reported: 1 });
  assert.deepEqual(reports.map((r) => r.message), ['Stripe checkout completed but no active web subscription was recorded [case cs_ours]']);
  assert.equal(reports[0].ctx.completed_last_6h, '1');
  assert.deepEqual([...new Set(looked)], ['sub_ours']); // the other app's subscription is never looked up
  assert.deepEqual(beats, ['web-checkout-watch', 'web-checkout-watch']);
});

test('a session whose subscription came back unexpanded is fetched and checked the same way', async () => {
  watch._resetForTests(); reports.length = 0;
  const subs = { sub_ours: expanded('sub_ours'), sub_vibe: expanded('sub_vibe', 'prod_U5vpHSIsRxVExy') };
  const plain = (id, sub) => ({ ...session(id, sub), subscription: sub });
  const stripe = { checkout: { sessions: { list: async () => ({ data: [plain('cs_o', 'sub_ours'), plain('cs_v', 'sub_vibe')] }) } }, subscriptions: { retrieve: async (id) => subs[id] } };
  await watch.checkWebCheckouts({ stripe, db: subsDb({}), now: NOW });
  const out = await watch.checkWebCheckouts({ stripe, db: subsDb({}), now: NOW + 10 * 60_000 });
  assert.deepEqual(out, { completed: 1, missing: 1, reported: 1 });
  assert.deepEqual(reports.map((r) => r.message), ['Stripe checkout completed but no active web subscription was recorded [case cs_o]']);
});

test('when Stripe or the database cannot be asked the watch reports nothing and does not beat', async () => {
  watch._resetForTests(); reports.length = 0; beats.length = 0;
  const broken = { checkout: { sessions: { list: async () => { throw new Error('stripe down'); } } } };
  assert.equal(await watch.checkWebCheckouts({ stripe: broken, db: subsDb({}), now: NOW }), null);
  const dbDown = { from: () => ({ select: () => ({ eq: () => ({ limit: async () => ({ data: null, error: { message: 'db down' } }) }) }) }) };
  assert.equal(await watch.checkWebCheckouts({ stripe: stripeWith([session('cs_1', 'sub_1')]), db: dbDown, now: NOW }), null);
  assert.equal(reports.length, 0);
  assert.equal(beats.length, 0);
  assert.equal(watch.startWebCheckoutWatch({ STRIPE_SECRET_KEY: 'x', NODE_ENV: 'test' }), false);
  assert.equal(watch.startWebCheckoutWatch({}), false);
});

// ------------------------------------------------------------------ daily summary

test('the daily summary puts the last 24 hours next to the 24 hours before', () => {
  const o = (feature, outcome, h, user_id = 'u1') => ({ feature, outcome, ts: ago(h), user_id });
  const s = buildSummary({
    now: NOW,
    authUsers: [{ id: 'a', created_at: ago(2), last_sign_in_at: ago(1) }, { id: 'b', created_at: ago(30), last_sign_in_at: ago(30) }, { id: 'c', created_at: ago(500), last_sign_in_at: ago(3) }],
    outcomes: [o('POST /api/ai/summary', 'ok', 1, 'u1'), o('POST /api/ai/summary', 'server_error', 2, 'u2'), o('POST /api/ai/quiz', 'limit', 3, 'u2'), o('GET /api/notes', 'ok', 4, null),
      o('POST /api/ai/summary', 'ok', 30, 'u3'), o('POST /api/uploads/video-url', 'abandoned', 31, 'u3'), o('GET /api/notes', 'ok', 60, 'u9')],
    notes: [{ source_type: 'video', formatting_status: 'completed', created_at: ago(1) }, { source_type: 'video', formatting_status: 'completed', created_at: ago(5) }, { source_type: 'pdf', created_at: ago(26) },
      { source_type: 'video', created_at: new Date(NOW + 20 * 24 * HOUR).toISOString() }], // a device clock in the future
    aiContent: [{ content_type: 'summary', created_at: ago(1) }, { content_type: 'quiz', created_at: ago(40) }],
    llmCalls: [{ ts: ago(1), source: 'live', model: 'claude-haiku-5-5', ok: true }, { ts: ago(2), source: 'live', model: 'claude-haiku-5-5', ok: false, status: 400 },
      { ts: ago(2), source: 'live', model: 'claude-sonnet-4-6', ok: true }, { ts: ago(3), source: 'probe', model: 'claude-haiku-4-5-20251001', ok: true }, { ts: ago(30), source: 'live', model: 'claude-haiku-5-5', ok: true }],
    metrics: [{ platform: 'web', event_type: 'paywall_viewed', source: 'email', created_at: ago(1) }, { platform: 'web', event_type: 'paywall_viewed', source: null, created_at: ago(2) },
      { platform: 'web', event_type: 'purchase_initiated', source: 'email', created_at: ago(1) }, { platform: 'web', event_type: 'purchase_completed', source: 'email', created_at: ago(30) },
      { platform: 'android', event_type: 'trial_started', created_at: ago(3) }],
    spendByDay: { '2026-12-15': [{ kind: 'formatting', micro: 1_076_691, calls: 31 }, { kind: 'summary', micro: 124_878, calls: 5 }], '2026-12-14': [] },
    countersByDay: { '2026-12-15': [{ key: 'sig:haiku_fallback:formatting:http-400', n: 4 }, { key: 'sig:output_sanity:quiz:partial', n: 1 }], '2026-12-14': [] },
  });
  assert.deepEqual(s.signups, { current: 1, previous: 1 });
  assert.deepEqual(s.activeUsers, { current: 2, previous: 1 });
  assert.deepEqual(s.notesBySource, { current: { video: 2 }, previous: { pdf: 1 } });
  assert.deepEqual(s.aiActions.current, { summary: { requests: 2, ok: 1, failed: 1, refused: 0 }, quiz: { requests: 1, ok: 0, failed: 0, refused: 1 } });
  assert.deepEqual(s.aiActions.previous, { summary: { requests: 1, ok: 1, failed: 0, refused: 0 } });
  assert.deepEqual(s.failuresByFeature, { current: [{ feature: 'POST /api/ai/summary', failed: 1, requests: 2 }], previous: [{ feature: 'POST /api/uploads/video-url', failed: 1, requests: 1 }] });
  assert.deepEqual(s.haiku.current, { calls: 2, failed: 1, failedByStatus: { 400: 1 } });
  assert.deepEqual(s.haiku.previous, { calls: 1, failed: 0, failedByStatus: {} });
  assert.deepEqual(s.haiku.fallbacksByUtcDay['2026-12-15'], { 'formatting:http-400': 4 });
  assert.deepEqual(s.spendUsdByUtcDay['2026-12-15'], { total: 1.2016, byFeature: { formatting: { usd: 1.0767, calls: 31 }, summary: { usd: 0.1249, calls: 5 } } });
  assert.deepEqual(s.web.current, { upgradePageVisits: 2, checkoutStarts: 1, checkoutCompletions: 0, bySource: { 'email:paywall_viewed': 1, 'none:paywall_viewed': 1, 'email:purchase_initiated': 1 } });
  assert.equal(s.web.previous.checkoutCompletions, 1);
  assert.deepEqual(s.subscriptionEvents.current['android:trial_started'], 1);
  assert.deepEqual(s.signalsByUtcDay['2026-12-15'], { 'haiku_fallback:formatting:http-400': 4, 'output_sanity:quiz:partial': 1 });
});

test('a section that cannot be read says so and the others still answer; test accounts are left out', async () => {
  const s = buildSummary({ now: NOW, outcomes: null, notes: [], aiContent: null, llmCalls: null, metrics: null, authUsers: null, spendByDay: null, countersByDay: null });
  assert.deepEqual(s.signups, { error: 'unavailable' });
  assert.deepEqual(s.notesBySource, { current: {}, previous: {} });
  assert.deepEqual(s.haiku.fallbacksByUtcDay, { error: 'unavailable' });

  const tables = {
    feature_outcomes: [{ feature: 'GET /api/notes', outcome: 'ok', ts: ago(1), user_id: 'real' }, { feature: 'GET /api/notes', outcome: 'ok', ts: ago(1), user_id: 'tester' }],
    notes: [{ user_id: 'tester', source_type: 'text', created_at: ago(1) }, { user_id: 'real', source_type: 'video', created_at: ago(1) }],
  };
  const db = {
    from: (t) => ({ select: () => ({ gte: () => ({ range: async () => (t === 'llm_calls' ? { data: null, error: { message: 'boom' } } : { data: tables[t] || [], error: null }) }) }) }),
    rpc: async () => ({ data: ['tester'], error: null }),
    auth: { admin: { listUsers: async ({ page }) => ({ data: { users: page === 1 ? [{ id: 'real', created_at: ago(1) }, { id: 'tester', created_at: ago(1) }] : [], nextPage: null }, error: null }) } },
  };
  const out = await loadDailySummary({ db, store: new MemoryStore(), now: NOW });
  assert.deepEqual(out.activeUsers, { current: 1, previous: 0 });
  assert.deepEqual(out.notesBySource.current, { video: 1 });
  assert.deepEqual(out.signups, { current: 1, previous: 0 });
  assert.deepEqual(out.llm, { error: 'unavailable' });
  assert.equal(out.testAccountsLeftOut, 1);
});
