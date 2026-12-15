const h = require('./helpers/routeHarness');
h.install();
const test = require('node:test');
const assert = require('node:assert/strict');
const { storable } = require('../src/utils/storableText');

test('NUL characters and half surrogates go, everything else stays', () => {
  assert.equal(storable('\u0000H\u0000i 📚 नमस्ते\n\ttab'), 'Hi 📚 नमस्ते\n\ttab');
  assert.equal(storable('cut \ud83d'), 'cut �');
  const date = new Date();
  assert.deepEqual(storable({ a: ['x\u0000', 1, null, true], b: { c: 'y\u0000' }, d: date, e: undefined }), { a: ['x', 1, null, true], b: { c: 'y' }, d: date, e: undefined });
  for (const v of [null, undefined, 0, false, '']) assert.equal(storable(v), v);
});

test('a note made from such a document is stored, not lost', async () => {
  delete require.cache[require.resolve('../src/services/noteService')];
  const noteService = require('../src/services/noteService');
  h.resetDb();
  const note = await noteService.createNote('u1', { title: 'T\u0000', content: 'Some\u0000 text', source_type: 'pdf', metadata: { pages: ['a\u0000'] } }, { skipFormatting: true });
  assert.equal(note.title, 'T');
  assert.equal(note.content, 'Some text');
  assert.deepEqual(note.metadata, { pages: ['a'] });
});
