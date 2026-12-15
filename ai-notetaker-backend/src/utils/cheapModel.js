'use strict';
/**
 * Which features run on Claude Haiku 5.5 instead of the default model, and how a request is sent to it.
 *
 * Blind tests on real notes (2026-12-14) found Haiku 5.5 level with Sonnet 4.6 on note formatting, summaries, chat and mind
 * maps at about one twentieth of the cost, and worse on quizzes and flashcards with the prompts of that day. With the longer
 * prompts in utils/studyPrompts.js it won or tied most blind comparisons on held-out notes, so quiz and flashcards move too.
 *
 * HAIKU_FEATURES = comma list of feature names (default: formatting,summary,chat,mindmap,quiz,flashcards); "none" sends
 * everything to the default model again, with the prompts that model was tested with. Read on every call, so a changed secret
 * needs only a restart.
 *
 * Haiku 5.5 differs from Sonnet 4.6 in three ways that matter here:
 *   - temperature / top_p / top_k return a 400, so they are removed
 *   - thinking is on by default and counts toward max_tokens. It stays on (adaptive) with THINKING_ROOM added, because every
 *     blind test of these features ran that way: the test harness cannot switch Haiku 5.5's thinking off. A caller can pass
 *     `thinking: false` for a request that must not think.
 *   - the same text is about 30% more tokens, so max_tokens is raised to keep the same room for the answer
 * If the Haiku call fails, is declined, or returns no text, the original request goes to the default model: the user gets
 * an answer either way, and the failure is logged and counted.
 */
const HAIKU_MODEL = 'claude-haiku-5-5';
const DEFAULT_FEATURES = ['formatting', 'summary', 'chat', 'mindmap', 'quiz', 'flashcards'];
const TOKEN_PERCENT = 135; // whole-number percent, so 6000 becomes exactly 8100
const MAX_TOKENS_CEILING = 20000; // non-streaming requests: stay under the SDK's long-request limit
// Quiz and flashcards were tested with Haiku's thinking ON (it used 4,000-6,000 thinking tokens per call, 10,200 at most) and
// were not tested with it off, so they keep it on. Thinking counts toward max_tokens: this is the room added for it.
const THINKING_ROOM = 12000;

function haikuFeatures(env = process.env) {
  const v = String(env.HAIKU_FEATURES ?? '').trim().toLowerCase();
  if (!v) return new Set(DEFAULT_FEATURES);
  if (['none', 'off', 'false', '0', 'no'].includes(v)) return new Set();
  return new Set(v.split(',').map((s) => s.trim()).filter(Boolean));
}

/** The model a feature's result should be labelled and cached under. */
function modelFor(feature, defaultModel, env = process.env) {
  return haikuFeatures(env).has(feature) ? HAIKU_MODEL : defaultModel;
}

function haikuParams(params, { thinking = false, effort } = {}) {
  // eslint-disable-next-line no-unused-vars
  const { temperature, top_p, top_k, ...rest } = params;
  const out = { ...rest, model: HAIKU_MODEL, thinking: { type: thinking ? 'adaptive' : 'disabled' } };
  if (effort) out.output_config = { ...rest.output_config, effort };
  if (Number.isFinite(rest.max_tokens)) out.max_tokens = Math.min(Math.ceil(rest.max_tokens * TOKEN_PERCENT / 100) + (thinking ? THINKING_ROOM : 0), Math.max(MAX_TOKENS_CEILING, rest.max_tokens));
  return out;
}

/**
 * client.messages.create for a feature. Returns the completion with only its text blocks in `content`, so callers that read
 * content[0].text keep working whatever else the model returns. Haiku's thinking is left on (adaptive) with room added for it
 * unless the caller passes `thinking: false`; a reply that spends the whole budget thinking has no text and falls back like any other empty reply.
 * `effort` ('low'...'max', the API's default is medium) limits how much of the budget goes to thinking; only Haiku gets it.
 * `fallbackParams` is the request the default model gets on a fallback when it should differ (its own prompt).
 */
async function createFor(client, feature, params, { env = process.env, onFallback, thinking = true, effort, fallbackParams = params } = {}) {
  if (!haikuFeatures(env).has(feature)) return client.messages.create(params);
  let reason;
  try {
    const completion = await client.messages.create(haikuParams(params, { thinking, effort }));
    const text = (completion?.content || []).filter((b) => b && b.type === 'text' && typeof b.text === 'string' && b.text.length > 0);
    if (completion?.stop_reason !== 'refusal' && text.length) return { ...completion, content: text };
    reason = completion?.stop_reason === 'refusal' ? 'refusal' : 'no-text';
  } catch (error) {
    reason = error?.status ? `http-${error.status}` : (error?.name || 'error');
  }
  if (onFallback) { try { onFallback({ feature, reason }); } catch { /* reporting must never break the request */ } }
  return client.messages.create(fallbackParams);
}

module.exports = { HAIKU_MODEL, DEFAULT_FEATURES, THINKING_ROOM, haikuFeatures, modelFor, haikuParams, createFor };
