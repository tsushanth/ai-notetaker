'use strict';
/**
 * Quiz and flashcard prompts used when the feature runs on Claude Haiku 5.5 (utils/cheapModel.js).
 *
 * With the older, shorter prompts Haiku 5.5 lost blind comparisons against Sonnet 4.6: it covered less of the note, skipped the
 * later sections and key figures, wrote distractors that were absurd or too easy, and put most correct answers on one letter.
 * These prompts spell out what the larger model did unprompted. The reply keeps the shape utils/aiOutput.js parses; the extra
 * "from" field makes the model place each item in the note before it writes it, and is dropped by the parser.
 */
const LETTERS = ['A', 'B', 'C', 'D'];

/**
 * The option letter that holds the correct answer for each question: every letter about equally often, never the same letter
 * three times in a row. Decided here because a model asked to "vary" the position still clusters on one letter.
 */
function answerKey(count, random = Math.random) {
  const key = [];
  while (key.length < count) {
    const round = LETTERS.slice();
    for (let i = round.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [round[i], round[j]] = [round[j], round[i]];
    }
    // a round is a permutation, so a letter repeats at most twice in a row (across a round boundary)
    key.push(...round);
  }
  return key.slice(0, count);
}

function quizPrompt({ count, difficulty, content, key = answerKey(count) }) {
  return `Create ${count} ${difficulty} multiple-choice quiz questions that test a student on the note below.

Choosing what to ask
1. Read the whole note first, to its last line. Decide what it teaches: its central ideas, and the key figures, names, cases and examples that a teacher would expect a student to remember.
2. Choose the ${count} most important of these, spread over the whole note: at least one from its first third, one from its middle third and one from its final third. Keep them in the order of the note. Do not spend a question on a minor number or a side remark while a main point of the note goes untested.
3. Prefer questions that need understanding (why, how, what follows, which of the note's examples shows it) over questions that only ask for a word. Use the note's own examples and numbers; do not invent new scenarios. No two questions may test the same fact.
4. The question, the correct answer and the explanation must all be stated in or directly follow from the note. Add nothing from outside it. Do not ask about anything the note leaves unclear or that looks garbled.
5. Each question must make sense on its own and have exactly one option that is correct according to the note.

Writing the options
6. Give exactly four options. The three wrong options must be believable to a student who only half remembers the material: the same kind of thing as the correct answer (a number among numbers, a name among names, a cause among causes), close to it in value or meaning, and where possible taken from elsewhere in the same note. No jokes, nothing absurd or off-topic, no "all of the above", no "none of the above", and no pair of options that are simply opposites of each other.
7. All four options have the same grammatical form and about the same length. The correct option must not be the longest or the most detailed: at least one wrong option is as long as it or longer.
8. Put the correct option at these letters, in question order: ${key.join(', ')}.
9. Explanation: one or two sentences saying why the answer is right, using only what the note says. Do not mention option letters in it.

Checking
10. Before you reply, check every question against the note once more: the option you marked correct is what the note says, no other option is also correct, and every label, order ("first", "second", a numbered principle or step), figure and attribution (who said or did what) matches the note. Fix or replace any question that fails.

Format your response as a JSON array with this structure:
[
  {
    "from": "where in the note (beginning, middle or end) and which point this question tests, in a few words",
    "question": "Question text?",
    "options": ["A) Option 1", "B) Option 2", "C) Option 3", "D) Option 4"],
    "correct_answer": "A",
    "explanation": "Brief explanation of why this is correct"
  }
]

Content:
${content}`;
}

function flashcardsPrompt({ count, content }) {
  return `Create ${count} flashcards that let a student learn the note below. Each flashcard has a front (a question or a term) and a back (the answer or definition).

Choosing what goes on the cards
1. Read the whole note first, to its last line. Decide what a student must take away from it: every main section's central idea, the key terms and their definitions, and the important figures, dates, names, formulas, steps, categories and examples.
2. Plan the ${count} cards so that together they cover as much of this as possible, in the order of the note. Every main section gets at least one card, and the final part of the note is covered as fully as its beginning. Do not use a card on a side remark while a main point has no card.
3. When several key points belong together (the items of a list, a set of categories, the steps of a process, a group of thresholds or figures), put them on one card whose front asks for all of them, instead of leaving some out.
4. No two cards may cover the same fact.
5. Everything on a card must be stated in or directly follow from the note. Add nothing from outside it: no extra causes, figures or conclusions. Skip anything the note leaves unclear or that looks garbled.

Writing the cards
6. Front: one specific question or term that has one clear answer and makes sense without seeing the note.
7. Back: the complete answer, as short as it can be while complete: usually one or two sentences, up to about 50 words when it holds a list. Include the exact figures, names and terms the note gives.

Checking
8. Before you reply, check every card against the note once more: each figure, name and count of items matches the note, and each statement is attributed to the person or thing the note attributes it to. Fix or replace any card that fails.

Format your response as a JSON array with this structure:
[
  {
    "from": "which section of the note this card covers, in a few words",
    "front": "Question or term",
    "back": "Answer or definition"
  }
]

Content:
${content}`;
}

module.exports = { answerKey, quizPrompt, flashcardsPrompt };
