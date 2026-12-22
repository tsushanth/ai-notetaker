'use strict';
/**
 * Prompt caching and input bounds for the note-based model calls.
 *
 * PROMPT_CACHE = off | chat | all     (default off: requests are byte-for-byte what they were)
 *   chat  the note chat marks its system prompt (the note plus fixed instructions) as cacheable: the text is unchanged, so the
 *         answer cannot change; later turns on the same note within 5 minutes read it at 10% of the input price.
 *   all   chat, plus the summary puts the note first and the instruction after it (cacheable across short / medium / long and
 *         regenerations). That changes the order of the prompt, so it is the one setting that could change wording: not checked
 *         against model output here (no model calls are made from tests).
 * A cache WRITE costs 1.25x the input price and a READ 0.1x, so caching pays only when the same prefix is used again within 5
 * minutes: breakeven is a reuse probability of about 28% (1 + p = 1.25 + 0.1p; see estimateSavings). Prefixes under MIN_CACHE_CHARS (about 1,024
 * tokens, the smallest cacheable prompt on the Sonnet models used here) are never marked.
 */
const MIN_CACHE_CHARS = 5000; // about 1,250 tokens at 4 characters per token

const cacheMode = (env = process.env) => {
  const v = String(env.PROMPT_CACHE ?? '').trim().toLowerCase();
  return ['chat', 'all'].includes(v) ? v : 'off';
};

/** A system prompt as one cacheable block, or the plain string when caching is off / the text is too short. */
function cachedSystem(text, { env = process.env, scope = 'chat' } = {}) {
  const mode = cacheMode(env);
  const on = mode === 'all' || (mode === 'chat' && scope === 'chat');
  if (!on || typeof text !== 'string' || text.length < MIN_CACHE_CHARS) return text;
  return [{ type: 'text', text, cache_control: { type: 'ephemeral' } }];
}

/** A user message made of a stable prefix (cacheable) and a changing suffix; the plain string when caching is off. */
function cachedUser(prefix, suffix, { env = process.env } = {}) {
  if (cacheMode(env) !== 'all' || prefix.length < MIN_CACHE_CHARS) return null;
  return [{ type: 'text', text: prefix, cache_control: { type: 'ephemeral' } }, { type: 'text', text: suffix }];
}

/** Bounds on what a request may make us send: the chat history the client supplies, and the note text. */
function boundedHistory(history, env = process.env) {
  const n = (v, d) => { const x = Number.parseInt(String(v ?? '').trim(), 10); return Number.isFinite(x) && x >= 0 ? x : d; };
  const maxMessages = n(env.CHAT_HISTORY_MAX_MESSAGES, 40);
  const maxChars = n(env.CHAT_HISTORY_MAX_CHARS, 8000);
  if (!Array.isArray(history)) return [];
  let list = history.filter((m) => m && typeof m.text === 'string' && m.text.trim() !== ''); // an empty turn would be refused by the model API
  if (maxMessages > 0 && list.length > maxMessages) list = list.slice(-maxMessages);
  if (maxChars > 0) list = list.map((m) => (m.text.length > maxChars ? { ...m, text: m.text.slice(0, maxChars) } : m));
  return list;
}

const maxContentChars = (dflt, env = process.env) => {
  const x = Number.parseInt(String(env.AI_MAX_CONTENT_CHARS ?? '').trim(), 10);
  return Number.isFinite(x) && x >= 10000 ? x : dflt;
};

/**
 * Unit-level cost estimate (no API calls): `turns` requests that each send `inputTokens` of the same prefix plus `freshTokens` of new
 * text, with and without caching. Prices in USD per million tokens (default: Sonnet 4.6 as used by this backend).
 */
function estimateSavings({ inputTokens, freshTokens = 0, turns, outputTokens = 0, price = { in: 3, out: 15, cw: 3.75, cr: 0.3 } }) {
  const uncached = turns * ((inputTokens + freshTokens) * price.in + outputTokens * price.out) / 1e6;
  const cached = (inputTokens * price.cw + (turns - 1) * inputTokens * price.cr + turns * (freshTokens * price.in + outputTokens * price.out)) / 1e6;
  return { uncached, cached, saved: uncached - cached, savedPct: uncached ? (uncached - cached) / uncached : 0 };
}

module.exports = { MIN_CACHE_CHARS, cacheMode, cachedSystem, cachedUser, boundedHistory, maxContentChars, estimateSavings };
