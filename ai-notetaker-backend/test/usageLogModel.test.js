// usage_logs must record and price the model that actually answered. Chat, summaries and mind maps run on Claude Haiku 5.5
// and fall back to the default model (utils/cheapModel.js); before, every row was priced as the default model.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

process.env.SUPABASE_URL = 'https://dummy.supabase.co';
process.env.SUPABASE_SERVICE_KEY = 'dummy';
process.env.SUPABASE_ANON_KEY = 'dummy';
process.env.FAILURE_REPORTER_DISABLED = '1';
delete process.env.HAIKU_FEATURES; // default: formatting, summary, chat, mindmap on Haiku 5.5

const swap = (rel, exports) => {
  const full = require.resolve(path.join(__dirname, '..', 'src', rel));
  require.cache[full] = { id: full, filename: full, loaded: true, exports };
};

const SONNET = 'claude-sonnet-4-6';
const HAIKU = 'claude-haiku-5-5';
const PRICING = { [SONNET]: { input: 0.003, output: 0.015 }, [HAIKU]: { input: 0.0001, output: 0.0005 } };
const modelCalls = [];
let reply = (req) => ({ model: req.model, content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1000, output_tokens: 1000 }, stop_reason: 'end_turn' });
const inserts = [];
swap('config/openai.js', {
  anthropic: { messages: { create: async (req) => { modelCalls.push(req.model); return reply(req); } } },
  llmUsage: { withFeature: (_f, fn) => fn() },
  MODELS: { GPT4_MINI: SONNET },
  PRICING
});
swap('config/supabase.js', {
  supabaseAdmin: {
    from: (t) => ({
      upsert: (row) => { inserts.push([t, row]); return { select: () => ({ single: async () => ({ data: { id: 'ai-1' }, error: null }) }) }; },
      insert: async (row) => { inserts.push([t, row]); return { error: null }; }
    })
  }
});
swap('services/noteService.js', { getNoteById: async () => ({ id: 'n1', content: 'Photosynthesis converts light into chemical energy.' }) });
let cached = null;
swap('services/resultCache.js', { keyFor: () => 'k', lookup: async () => cached, store: async () => {} });

const aiService = require('../src/services/aiService');
const usageRows = () => inserts.filter(([t]) => t === 'usage_logs').map(([, row]) => row);
const reset = () => { inserts.length = 0; modelCalls.length = 0; cached = null; };
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
const SONNET_COST = 1000 * 0.003 / 1000 + 1000 * 0.015 / 1000; // 0.018
const HAIKU_COST = 1000 * 0.0001 / 1000 + 1000 * 0.0005 / 1000; // 0.0006

test('a summary answered by Haiku 5.5 is logged and priced as Haiku 5.5', async () => {
  reset();
  await aiService.generateSummary('u1', 'n1', {});
  const [row] = usageRows();
  assert.deepEqual(modelCalls, [HAIKU]);
  assert.equal(row.metadata.model, HAIKU);
  assert.equal(row.tokens_used, 2000);
  near(row.cost_usd, HAIKU_COST);
});

test('a dated model id from the API is priced as its family entry', async () => {
  reset();
  const plain = reply;
  reply = (req) => ({ ...plain(req), model: `${req.model}-20261101` });
  try { await aiService.chatWithNote('u1', 'n1', 'What is this about?', []); } finally { reply = plain; }
  const [row] = usageRows();
  assert.equal(row.metadata.model, HAIKU);
  near(row.cost_usd, HAIKU_COST);
});

test('when Haiku fails and the default model answers, the row follows the default model', async () => {
  reset();
  const plain = reply;
  reply = (req) => { if (req.model === HAIKU) throw Object.assign(new Error('overloaded'), { status: 529 }); return plain(req); };
  try { await aiService.generateSummary('u1', 'n1', {}); } finally { reply = plain; }
  const [row] = usageRows();
  assert.deepEqual(modelCalls, [HAIKU, SONNET]);
  assert.equal(row.metadata.model, SONNET);
  near(row.cost_usd, SONNET_COST);
});

test('a summary served from the result cache made no model call: zero tokens, zero cost, not labelled as a model', async () => {
  reset();
  cached = { summary: 'stored summary' };
  const out = await aiService.generateSummary('u1', 'n1', {});
  assert.equal(out.summary, 'stored summary');
  assert.equal(modelCalls.length, 0);
  const [row] = usageRows();
  assert.equal(row.tokens_used, 0);
  assert.equal(row.cost_usd, 0);
  assert.equal(row.metadata.model, 'result-cache');
});

test('mind map: a retry answered by another model is priced call by call', async () => {
  reset();
  const plain = reply;
  const map = JSON.stringify({ title: 'T', nodes: [{ id: '1', label: 'Root', content: 'c', level: 0, parentId: null, color: '#BB86FC', isExploratory: false }] });
  let n = 0;
  reply = (req) => {
    if (req.model === HAIKU && ++n === 2) throw Object.assign(new Error('overloaded'), { status: 529 }); // second try: Haiku fails, default answers
    return { ...plain(req), content: [{ type: 'text', text: n === 1 ? 'not json' : map }] };
  };
  try { await aiService.generateMindMap('u1', 'n1', {}); } finally { reply = plain; }
  const [row] = usageRows();
  assert.equal(row.tokens_used, 4000);
  near(row.cost_usd, HAIKU_COST + SONNET_COST);
  assert.equal(row.metadata.model, SONNET);
  assert.deepEqual(row.metadata.models, [HAIKU, SONNET]);
});

test('features that stay on the default model, and callers that pass no model, are priced as before', async () => {
  reset();
  await aiService.logUsage('u1', 'podcast', { input_tokens: 1000, output_tokens: 1000 });
  await aiService.logUsage('u1', 'diagram', { input_tokens: 1000, output_tokens: 1000 }, SONNET);
  await aiService.logUsage('u1', 'quiz', null, []);
  const rows = usageRows();
  assert.equal(rows[0].metadata.model, SONNET);
  near(rows[0].cost_usd, SONNET_COST);
  near(rows[1].cost_usd, SONNET_COST);
  assert.equal(rows[2].tokens_used, 0);
  assert.equal(rows[2].metadata.models, undefined);
});

test('the real price table has the Haiku 5.5 entry this relies on', () => {
  const src = require('node:fs').readFileSync(path.join(__dirname, '..', 'src', 'config', 'openai.js'), 'utf8');
  assert.match(src, /'claude-haiku-5-5':\s*\{\s*input:/);
});
