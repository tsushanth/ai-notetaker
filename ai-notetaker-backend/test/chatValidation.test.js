// Chat with Note on Android 58.45 got three HTTP 400s in a row (2026-12-19): the app has no input limit and sends its whole
// chat history, while the server refused questions over 1000 characters and history bubbles with empty text.
const test = require('node:test');
const assert = require('node:assert/strict');
const { schemas } = require('../src/middleware/validation');
const { boundedHistory } = require('../src/utils/promptCache');

const NOTE = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

test('a long pasted question is accepted (up to 4000 characters)', () => {
  assert.equal(schemas.chatWithNote.validate({ note_id: NOTE, question: 'x'.repeat(2500), language: 'english' }).error, undefined);
  assert.ok(schemas.chatWithNote.validate({ note_id: NOTE, question: 'x'.repeat(4001) }).error);
  assert.ok(schemas.chatWithNote.validate({ note_id: NOTE, question: '   ' }).error); // blank is still refused
});

test('an empty bubble in the history does not refuse the question, and is not sent to the model', () => {
  const history = [{ text: 'What is osmosis?', isUser: true }, { text: '', isUser: false }, { text: 'Water moving...', isUser: false }];
  const { error, value } = schemas.chatWithNote.validate({ note_id: NOTE, question: 'And diffusion?', conversation_history: history });
  assert.equal(error, undefined);
  assert.deepEqual(boundedHistory(value.conversation_history, {}).map((m) => m.text), ['What is osmosis?', 'Water moving...']);
});
