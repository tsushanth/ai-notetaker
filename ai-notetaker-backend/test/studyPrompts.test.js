// Prompts used when quiz and flashcards run on Haiku 5.5.
const test = require('node:test');
const assert = require('node:assert/strict');
const { answerKey, quizPrompt, flashcardsPrompt } = require('../src/utils/studyPrompts');
const { parseQuiz, parseFlashcards } = require('../src/utils/aiOutput');

test('answer key: every letter about equally often, never three in a row, any length', () => {
  for (let run = 0; run < 200; run++) {
    const key = answerKey(10);
    assert.equal(key.length, 10);
    const counts = Object.fromEntries(['A', 'B', 'C', 'D'].map((l) => [l, key.filter((k) => k === l).length]));
    for (const l of 'ABCD') assert.ok(counts[l] >= 2 && counts[l] <= 3, `${l}: ${counts[l]}`);
    for (let i = 2; i < key.length; i++) assert.ok(!(key[i] === key[i - 1] && key[i] === key[i - 2]), key.join(''));
  }
  assert.deepEqual(answerKey(0), []);
  assert.equal(new Set(answerKey(4)).size, 4);
  assert.deepEqual(answerKey(3, () => 0.999), ['A', 'B', 'C']);
});

test('quiz prompt: count, difficulty, the answer key and the note are in it; the reply shape is the one the parser reads', () => {
  const p = quizPrompt({ count: 3, difficulty: 'hard', content: 'NOTE TEXT', key: ['C', 'A', 'D'] });
  assert.match(p, /^Create 3 hard multiple-choice quiz questions/);
  assert.match(p, /in question order: C, A, D\./);
  assert.ok(p.endsWith('Content:\nNOTE TEXT'));
  const example = p.slice(p.indexOf('[\n  {'), p.indexOf('\n\nContent:'));
  assert.deepEqual(parseQuiz(example), [{ question: 'Question text?', options: ['A) Option 1', 'B) Option 2', 'C) Option 3', 'D) Option 4'], correct_answer: 'A', explanation: 'Brief explanation of why this is correct' }]);
});

test('flashcards prompt: count and note are in it; the "from" field is dropped by the parser', () => {
  const p = flashcardsPrompt({ count: 7, content: 'NOTE TEXT' });
  assert.match(p, /^Create 7 flashcards/);
  assert.match(p, /Plan the 7 cards/);
  assert.ok(p.endsWith('Content:\nNOTE TEXT'));
  const example = p.slice(p.indexOf('[\n  {'), p.indexOf('\n\nContent:'));
  assert.deepEqual(parseFlashcards(example), [{ front: 'Question or term', back: 'Answer or definition' }]);
});
