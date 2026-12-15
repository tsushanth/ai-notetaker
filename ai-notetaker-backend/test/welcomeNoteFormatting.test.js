// The app's built-in welcome note is stored as formatted without a model call (services/noteService.js, formattingService.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const appSource = fs.readFileSync(path.join(__dirname, '../../android/app/src/main/java/com/kreativekoala/scribeai/utils/TutorialContent.kt'), 'utf8');
const WELCOME = appSource.split('const val TUTORIAL_CONTENT = """')[1].split('"""')[0];
const TITLE = 'Welcome to Scribe AI 👋';
const SENTINEL = '00000000-0000-0000-0000-000000000001';

const seen = { inserts: [], updates: [], admitted: 0, model: 0 };
const fake = (rel, exports) => { const p = require.resolve(path.join(__dirname, '../src', rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
let row;
const table = () => {
  const q = {
    insert: (v) => { seen.inserts.push(v); row = { id: 'n1', ...v }; return q; },
    update: (v) => { seen.updates.push(v); return q; },
    select: () => q, eq: () => q, single: async () => ({ data: row, error: null }),
    then: (ok) => ok({ error: null }),
  };
  return q;
};
fake('config/supabase.js', { supabaseAdmin: { from: table } });
fake('config/openai.js', {
  anthropic: { messages: { create: async () => { seen.model++; return { content: [{ type: 'text', text: `## Notes\n${'• a point\n'.repeat(60)}` }], stop_reason: 'end_turn' }; } } },
  MODELS: { GPT4_MINI: 'default-model' }, llmUsage: { withFeature: (f, fn) => fn() },
});
fake('services/signals.js', { haikuFallback() {}, outputSanity() {}, formattingFailed() {} });
fake('middleware/freeTierLimits.js', { admitAutoFormatting: async () => { seen.admitted++; return true; } });
const noteService = require('../src/services/noteService');
const formattingService = require('../src/services/formattingService');

async function create(note) {
  Object.assign(seen, { inserts: [], updates: [], admitted: 0, model: 0 });
  const data = await noteService.createNote('u1', note);
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  return data;
}

test('the welcome note is stored as completed in the one insert: no model call, no formatting allowance used', async () => {
  const data = await create({ id: SENTINEL, title: TITLE, content: WELCOME, source_type: 'tutorial', metadata: { isTutorial: true, version: '1.0' } });
  assert.deepEqual(seen.inserts, [{ user_id: 'u1', title: TITLE, content: WELCOME, source_type: 'tutorial', metadata: { isTutorial: true, version: '1.0' }, formatted_content: WELCOME, formatting_status: 'completed' }]);
  assert.equal(data.formatting_status, 'completed');
  assert.equal(data.formatted_content, WELCOME);
  assert.deepEqual([seen.updates.length, seen.admitted, seen.model], [0, 0, 0]);
});

const OWN = {
  'own note with the same title': { title: TITLE, content: 'My own notes about the app and what I want to study with it this week. '.repeat(6), source_type: 'manual' },
  'the welcome text pasted as an own note': { title: TITLE, content: WELCOME, source_type: 'manual' },
  'the welcome text with one line added': { title: TITLE, content: `${WELCOME}my line`, source_type: 'tutorial' },
  'a welcome text this server does not know': { title: TITLE, content: WELCOME.replace('Welcome aboard', 'Hello'), source_type: 'tutorial', metadata: { isTutorial: true } },
};
for (const [name, note] of Object.entries(OWN)) {
  test(`goes through the model as before: ${name}`, async () => {
    await create(note);
    assert.equal('formatting_status' in seen.inserts[0], false);
    assert.equal('formatted_content' in seen.inserts[0], false);
    assert.equal(seen.admitted, 1);
    assert.equal(seen.model, 1);
    assert.equal(seen.updates.at(-1).formatting_status, 'completed');
  });
}

test('formatting the welcome note again (by hand or by the batch) stores its own text, without a model call', async () => {
  Object.assign(seen, { updates: [], model: 0 });
  row = { id: 'n1', content: WELCOME, source_type: 'tutorial', title: TITLE, metadata: {} };
  const out = await formattingService.formatNoteById('n1');
  assert.equal(out.formattedContent, WELCOME);
  assert.equal(seen.model, 0);
  assert.deepEqual(seen.updates.at(-1), { formatted_content: WELCOME, formatting_status: 'completed' });
});

test('the welcome text uses only markup the apps draw', () => {
  for (const line of WELCOME.split('\n').filter((l) => l.trim())) {
    assert.match(line, /^(?:#{1,3} \S|- \S|\d+\. \S|---$|[^\s#>|`*-]|\*\*[^*]+\*\*)/, line);
  }
  assert.equal(/[|`<>]/.test(WELCOME), false);
});
