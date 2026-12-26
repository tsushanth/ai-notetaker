// POST /api/uploads/example-video: the "Try this video" example is a copy of a note written in advance. No allowance slot, no
// model or captions call, one copy per person, quiz and flashcards already there.
const h = require('./helpers/routeHarness');
h.install();
const test = require('node:test');
const assert = require('node:assert/strict');

const example = require('../src/data/exampleVideo');
const { isPublishable, openExampleNote } = require('../src/services/exampleVideo');

let server;
test.before(async () => { server = await h.listen(h.makeApp({ '/api/uploads': require('../src/routes/uploads') })); });
test.after(() => server.close());

test('the bundled example is complete', () => {
  assert.ok(isPublishable(example));
  assert.match(example.url, /^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/);
  assert.ok(example.url.endsWith(example.videoId));
  assert.ok(example.summary.startsWith('## '));
  assert.ok(!example.summary.includes('—'), 'no long dashes in the notes');
  for (const q of example.quiz) {
    assert.equal(q.options.length, 4);
    assert.ok(['A', 'B', 'C', 'D'].includes(q.correct_answer));
    assert.ok(q.options[q.correct_answer.charCodeAt(0) - 65].startsWith(`${q.correct_answer})`));
  }
  for (const c of example.flashcards) assert.ok(c.front && c.back);
});

test('first open copies the note with its quiz and flashcards and books no allowance; the second open returns the same note', async () => {
  h.resetDb();
  const send = () => h.call(server, 'POST', '/api/uploads/example-video', { user: 'u-ex', body: {} });
  const first = await send();
  assert.equal(first.status, 201);
  const note = first.body.data.note;
  assert.equal(note.user_id, 'u-ex');
  assert.equal(note.source_type, 'video');
  assert.equal(note.formatting_status, 'completed');
  assert.equal(note.formatted_content, example.summary);
  assert.equal(note.metadata.example, true);
  assert.equal(first.body.data.example, true);
  const study = (h.db.ai_content || []).map((r) => r.content_type).sort();
  assert.deepEqual(study, ['flashcards', 'quiz']);
  assert.equal((h.db.usage_tracking || []).length, 0);
  assert.equal((h.calls.video || []).length, 0);

  const second = await send();
  assert.equal(second.status, 200);
  assert.equal(second.body.data.reused, true);
  assert.equal(second.body.data.note.id, note.id);
  assert.equal((h.db.notes || []).length, 1);
  assert.equal((h.db.ai_content || []).length, 2);
});

test('each person gets their own copy', async () => {
  h.resetDb();
  await h.call(server, 'POST', '/api/uploads/example-video', { user: 'a', body: {} });
  await h.call(server, 'POST', '/api/uploads/example-video', { user: 'b', body: {} });
  assert.deepEqual((h.db.notes || []).map((n) => n.user_id).sort(), ['a', 'b']);
});

test('switched off: 404 EXAMPLE_UNAVAILABLE and nothing written', async () => {
  h.resetDb();
  await assert.rejects(openExampleNote('u', { example: { ...example, ready: false } }), (e) => e.statusCode === 404 && e.publicCode === 'EXAMPLE_UNAVAILABLE');
  assert.equal((h.db.notes || []).length, 0);
});

test('a new example key gives a fresh copy', async () => {
  h.resetDb();
  await openExampleNote('u', { example });
  const r = await openExampleNote('u', { example: { ...example, key: 'next' } });
  assert.equal(r.reused, false);
  assert.equal((h.db.notes || []).length, 2);
});

test('needs a signed-in user', async () => {
  const r = await h.call(server, 'POST', '/api/uploads/example-video', { body: {} });
  assert.equal(r.status, 401);
});
