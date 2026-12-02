// End to end through aiService with the model stubbed: the language instruction the model is given, for every surface that writes text.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

process.env.SUPABASE_URL = 'https://dummy.supabase.co';
process.env.SUPABASE_SERVICE_KEY = 'dummy';
process.env.SUPABASE_ANON_KEY = 'dummy';
process.env.ANTHROPIC_API_KEY ||= 'test-placeholder'; // never a real key
process.env.FAILURE_REPORTER_DISABLED = '1';

const swap = (rel, exports) => {
  const full = require.resolve(path.join(__dirname, '..', 'src', rel));
  require.cache[full] = { id: full, filename: full, loaded: true, exports };
};
const modelReplies = [];
const modelCalls = [];
const saved = [];
swap('config/openai.js', {
  anthropic: { messages: { create: async (req) => { modelCalls.push(req); return modelReplies.shift(); } } },
  llmUsage: { withFeature: (_f, fn) => fn() },
  MODELS: { GPT4_MINI: 'test-model' },
  PRICING: { 'test-model': { input: 0, output: 0 } },
});
swap('config/supabase.js', {
  supabaseAdmin: {
    from: (t) => ({
      upsert: (row) => { saved.push([t, row]); return { select: () => ({ single: async () => ({ data: { id: 'ai-1' }, error: null }) }) }; },
      insert: async (row) => { saved.push([t, row]); return { error: null }; },
    }),
  },
});
let note;
swap('services/noteService.js', { getNoteById: async () => note });

const aiService = require('../src/services/aiService');
const resultCache = require('../src/services/resultCache');
const SAMPLES = require('./helpers/languageSamples');

const text = (t) => ({ content: [{ type: 'text', text: t }], usage: { input_tokens: 10, output_tokens: 5 }, stop_reason: 'end_turn' });
const quizJson = JSON.stringify([{ question: 'Q?', options: ['A) 1', 'B) 2', 'C) 3', 'D) 4'], correct_answer: 'A', explanation: 'e' }]);
const cardsJson = JSON.stringify([{ front: 'a', back: 'b' }]);
const mapJson = JSON.stringify({ title: 'T', nodes: [{ id: '1', label: 'Root', level: 0, parentId: null }] });
const PL = `${SAMPLES.pl.long} ${SAMPLES.pl.long}`;
const EN = `${SAMPLES.en.long} ${SAMPLES.en.long}`;
const reset = (content, metadata = {}) => { modelReplies.length = 0; modelCalls.length = 0; saved.length = 0; note = { id: 'n1', title: 'T', content, metadata }; };
const systemOf = (call) => (typeof call.system === 'string' ? call.system : (call.system || []).map((b) => b.text).join('\n'));
const POLISH = /Write all output in Polish \(polski\), the language of the source content\. Do not translate/;

const surfaces = {
  summary: async (o) => { modelReplies.push(text('s')); return aiService.generateSummary('u1', 'n1', o); },
  chat: async (o) => { modelReplies.push(text('a')); return aiService.chatWithNote('u1', 'n1', 'q?', [], o.language, o.language_source, o.ui_locale); },
  suggestions: async (o) => { modelReplies.push(text('["a?","b?","c?"]')); return aiService.generateChatSuggestions('u1', 'n1', o.language, o.language_source, o.ui_locale); },
  quiz: async (o) => { modelReplies.push(text(quizJson)); return aiService.generateQuiz('u1', 'n1', { num_questions: 1, ...o }); },
  flashcards: async (o) => { modelReplies.push(text(cardsJson)); return aiService.generateFlashcards('u1', 'n1', { num_cards: 1, ...o }); },
  mindmap: async (o) => { modelReplies.push(text(mapJson)); return aiService.generateMindMap('u1', 'n1', o); },
  diagram: async (o) => { modelReplies.push(text('graph TD; A-->B')); return aiService.generateDiagram('u1', 'n1', o); },
};

for (const [name, run] of Object.entries(surfaces)) {
  test(`${name}: a Polish source with no language chosen is answered in Polish (the model is told so)`, async () => {
    reset(PL, { transcript_language: 'none' });
    await run({});
    assert.match(systemOf(modelCalls[0]), POLISH);
  });
  test(`${name}: "auto" and a bare legacy "english" follow the source too; the explicit-English marker does not`, async () => {
    reset(PL);
    await run({ language: 'auto' });
    assert.match(systemOf(modelCalls[0]), POLISH);
    reset(PL);
    await run({ language: 'english' });
    assert.match(systemOf(modelCalls[0]), POLISH);
    reset(PL);
    await run({ language: 'english', language_source: 'user' });
    assert.match(systemOf(modelCalls[0]), /Respond entirely in English/);
    assert.doesNotMatch(systemOf(modelCalls[0]), /Polish/);
  });
  test(`${name}: an explicit language other than English beats the source`, async () => {
    reset(PL);
    await run({ language: 'german' });
    assert.match(systemOf(modelCalls[0]), /Respond entirely in german/);
    assert.doesNotMatch(systemOf(modelCalls[0]), /Polish/);
  });
  test(`${name}: an English source with no choice adds no language instruction`, async () => {
    reset(EN);
    await run({});
    assert.doesNotMatch(systemOf(modelCalls[0]), /IMPORTANT: (Write all output|Respond entirely)/);
  });
  test(`${name}: a source too short to tell falls back to the stored language label, then to the UI language`, async () => {
    reset('Tak.', { transcript_language: 'pl' });
    await run({});
    assert.match(systemOf(modelCalls[0]), POLISH);
    reset('Tak.', { transcript_language: 'none' });
    await run({ ui_locale: 'pl-PL,pl;q=0.9' });
    assert.match(systemOf(modelCalls[0]), /Respond entirely in polish/);
  });
}

test('podcast script: the Polish source is answered in Polish', async () => {
  reset(`${PL} ${PL} ${PL} ${PL}`);
  modelReplies.push(text('[HOST 1]: Cześć\n[HOST 2]: Dzień dobry'));
  await aiService.generatePodcast('u1', 'n1', { generate_audio: false }).catch(() => {});
  assert.ok(modelCalls.length >= 1);
  assert.match(systemOf(modelCalls[0]), POLISH);
});

test('every language the detector knows reaches the prompt by its English and native name (summary)', async () => {
  for (const [code, sample] of Object.entries(SAMPLES)) {
    if (sample.key === 'english') continue;
    reset(`${sample.long} ${sample.long}`);
    await surfaces.summary({});
    const system = systemOf(modelCalls[0]);
    assert.match(system, /Write all output in .+, the language of the source content/, code);
  }
});

test('cache key: the summary of the same note is stored per output language, so an English one is never served for a Polish request', async () => {
  process.env.RESULT_CACHE = 'on';
  const store = new Map();
  const reads = [];
  resultCache.setDb({
    from: () => ({
      select: () => ({ eq: (_c, key) => ({ maybeSingle: async () => { reads.push(key); const v = store.get(key); return { data: v ? { value: v, created_at: new Date().toISOString() } : null, error: null }; } }) }),
      upsert: async (row) => { store.set(row.key, row.value); return { error: null }; },
    }),
  });
  try {
    reset(PL);
    modelReplies.push(text('English summary of a Polish video'));
    await aiService.generateSummary('u1', 'n1', { language: 'english', language_source: 'user' });
    assert.equal(store.size, 1, 'the English summary was stored');
    const englishKey = [...store.keys()][0];

    modelCalls.length = 0;
    modelReplies.push(text('Podsumowanie po polsku'));
    const pl = await aiService.generateSummary('u1', 'n1', { language: 'auto' });
    assert.equal(modelCalls.length, 1, 'the model was called: the stored English summary was not served');
    assert.equal(pl.summary, 'Podsumowanie po polsku');
    assert.equal(store.size, 2);
    assert.ok(!reads.slice(1).includes(englishKey), 'the Polish request never looked up the English key');

    modelCalls.length = 0;
    const again = await aiService.generateSummary('u1', 'n1', { language: 'auto' });
    assert.equal(modelCalls.length, 0, 'the same Polish request is served from the cache');
    assert.equal(again.summary, 'Podsumowanie po polsku');

    const aiRow = saved.filter(([t]) => t === 'ai_content').pop();
    assert.equal(aiRow[1].content.language, 'polish', 'the output language is saved with the summary');
  } finally {
    resultCache.setDb(null);
    delete process.env.RESULT_CACHE;
  }
});
