'use strict';
/**
 * Cheap checks on a model result before it is stored or shown. Pure: text in, a fixed word or null out.
 * They are deliberately loose: a check that rejects a good note costs the user their formatted note, so each one only
 * catches a result that is plainly broken.
 */

// A reply that opens like this and is short is the model talking about the task instead of doing it.
const REFUSAL_START = /^\W{0,3}(i['’]?m (sorry|unable|not able)|i am (sorry|unable|not able)|i can(['’]?t|not) |i (won['’]?t|will not) |i apologi[sz]e|sorry,? (but )?i |unfortunately,? i |as an ai\b|i do(n['’]?t| not) (see|have|feel) )/i;
const REFUSAL_MAX_CHARS = 1500;

const SHORT_CHECK_FROM_CHARS = 1000; // sources shorter than this are not checked for length
const SHORT_SOURCE_CAP = 40000;      // very long sources are condensed on purpose (see lengthRule in formattingService)
// 5% of the source. Of 459 notes formatted in production in the 30 days to 2026-12-15 (most with the older, summarising
// prompt) the shortest was 9% of its source, so none would have been rejected; a stub or an apology is far below this.
const SHORT_RATIO = 0.05;

/**
 * A formatted note. Returns null when it looks usable, else 'empty' | 'refusal' | 'too_short'.
 * `source` is the text that was sent for formatting; `stopReason` the completion's stop_reason.
 */
function checkFormattedNote({ source, formatted, stopReason } = {}) {
  const out = typeof formatted === 'string' ? formatted.trim() : '';
  if (!out) return 'empty';
  if (stopReason === 'refusal') return 'refusal';
  // Formatted notes start with a heading; a refusal does not.
  if (out.length <= REFUSAL_MAX_CHARS && !out.startsWith('#') && REFUSAL_START.test(out)) return 'refusal';
  const src = typeof source === 'string' ? source.trim().length : 0;
  if (src >= SHORT_CHECK_FROM_CHARS && out.length < Math.max(80, SHORT_RATIO * Math.min(src, SHORT_SOURCE_CAP))) return 'too_short';
  return null;
}

/** A plain-text answer (summary, chat). Returns null, 'empty' or 'refusal' (stop reason only: a short honest answer is fine). */
function checkTextAnswer({ text, stopReason } = {}) {
  if (typeof text !== 'string' || !text.trim()) return 'empty';
  if (stopReason === 'refusal') return 'refusal';
  return null;
}

module.exports = { checkFormattedNote, checkTextAnswer, REFUSAL_START };
