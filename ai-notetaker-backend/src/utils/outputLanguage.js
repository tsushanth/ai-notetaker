'use strict';
/**
 * The language an AI answer (note summary, chat, quiz, flashcards, mind map, podcast, title, formatted text) is written in.
 *
 *   explicit choice by the person  >  language of the source content  >  language label of the source  >  the app's UI language  >  English
 *
 * What counts as an explicit choice: any language other than English sent as `language`; English only when the request also says
 * `language_source: 'user'` or the single value `english_explicit` (released apps send "english" both as their untouched default and as a deliberate pick, so a bare
 * "english" is a default and the content decides). `auto`, an empty value or no value mean "follow the content".
 *
 * Detection is local (utils/languageDetect.js), so this costs no model call.
 */
const { detectLanguage, normalizeHint } = require('./languageDetect');
const { SUPPORTED_LANGUAGES, KEY_BY_ISO, getLanguageInstruction, getSourceLanguageInstruction, getExplicitEnglishInstruction } = require('./languages');

const AUTO = new Set(['', 'auto', 'content', 'source', 'default']);

// 'english_explicit': English chosen on purpose by the person, for clients that cannot send language_source (one value, no extra field).
const EXPLICIT_ENGLISH = 'english_explicit';

function normalizeRequested(value) {
  if (typeof value !== 'string') return 'auto';
  const v = value.trim().toLowerCase();
  if (AUTO.has(v)) return 'auto';
  if (v === EXPLICIT_ENGLISH) return EXPLICIT_ENGLISH;
  return SUPPORTED_LANGUAGES.includes(v) ? v : 'auto';
}

/** First language of an Accept-Language style value ("pl-PL,pl;q=0.9") as a backend key, or null. */
function keyFromLocale(locale) {
  const iso = normalizeHint(typeof locale === 'string' ? locale.split(',')[0].split(';')[0] : null);
  if (!iso) return null;
  if (iso === 'zh') {
    const tag = String(locale).split(',')[0].toLowerCase();
    if (/hk|mo/.test(tag)) return 'chinese_traditional_hk';
    return /tw|hant/.test(tag) ? 'chinese_traditional' : 'chinese';
  }
  return KEY_BY_ISO[iso] || null;
}

/**
 * @param {object} p
 * @param {string} [p.requested]  `language` from the request
 * @param {string} [p.source]     `language_source` from the request ('user' = the person chose it)
 * @param {string} [p.content]    the source text (note content)
 * @param {string} [p.hint]       ISO code the source was labelled with (metadata.transcript_language)
 * @param {string} [p.uiLocale]   Accept-Language style value of the app
 * @returns {{ key: string, reason: 'explicit'|'content'|'hint'|'ui'|'default'|'legacy', instruction: string, detected: object|null }}
 */
function resolveOutputLanguage({ requested, source, content, hint, uiLocale } = {}) {
  // Kill switch: OUTPUT_LANGUAGE_MODE=legacy restores the old rule (the requested language, English when none; the content is not read).
  if (String(process.env.OUTPUT_LANGUAGE_MODE || '').trim().toLowerCase() === 'legacy') {
    const key = normalizeRequested(requested);
    const legacy = key === 'auto' || key === 'english_explicit' ? 'english' : key;
    return { key: legacy, reason: 'legacy', instruction: getLanguageInstruction(legacy), detected: null };
  }
  let asked = normalizeRequested(requested);
  if (asked === EXPLICIT_ENGLISH) { asked = 'english'; source = 'user'; }
  if (asked !== 'auto' && (asked !== 'english' || source === 'user')) {
    return { key: asked, reason: 'explicit', instruction: asked === 'english' ? getExplicitEnglishInstruction() : getLanguageInstruction(asked), detected: null };
  }
  const detected = detectLanguage(content, { hint });
  if (detected.key) return { key: detected.key, reason: 'content', instruction: getSourceLanguageInstruction(detected.key), detected };
  const hinted = normalizeHint(hint);
  if (hinted && KEY_BY_ISO[hinted]) {
    const key = hinted === 'zh' ? 'chinese' : KEY_BY_ISO[hinted];
    return { key, reason: 'hint', instruction: getSourceLanguageInstruction(key), detected };
  }
  const ui = keyFromLocale(uiLocale);
  if (ui) return { key: ui, reason: 'ui', instruction: getLanguageInstruction(ui), detected };
  return { key: 'english', reason: 'default', instruction: '', detected };
}

module.exports = { resolveOutputLanguage, normalizeRequested, keyFromLocale, EXPLICIT_ENGLISH };

/**
 * One sentence for prompts that build a page or lesson FROM source text (create, challenge, learning, formatting): write it in the
 * source's language. '' for English and for text with no clear language (the model then follows the source on its own).
 * `except` names what may override it ("unless the request above asks for another language").
 */
function sourceLanguageRule(text, { hint, except = '' } = {}) {
  const found = resolveOutputLanguage({ requested: 'auto', content: text, hint });
  const instruction = found.reason === 'content' || found.reason === 'hint' ? found.instruction : '';
  return instruction ? `${instruction}${except ? ` ${except}` : ''}` : '';
}

module.exports.sourceLanguageRule = sourceLanguageRule;
