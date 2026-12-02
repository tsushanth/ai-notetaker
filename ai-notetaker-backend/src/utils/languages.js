/**
 * Languages the AI can write in. The client sends the lowercase key; the prompt uses the value, so the model is told
 * exactly which script and region to use. Chinese is three languages here: Simplified, Traditional (Taiwan) and
 * Traditional (Hong Kong). Old clients that only send 'chinese' keep getting Simplified.
 */
const LANGUAGE_NAMES = Object.freeze({
  // Major World Languages
  english: 'english', spanish: 'spanish', french: 'french', german: 'german', portuguese: 'portuguese', italian: 'italian',
  chinese: 'Simplified Chinese',
  chinese_traditional: 'Traditional Chinese (Taiwan)',
  chinese_traditional_hk: 'Traditional Chinese (Hong Kong)',
  japanese: 'japanese', korean: 'korean',
  // South Asian Languages
  hindi: 'hindi', bengali: 'bengali', tamil: 'tamil', telugu: 'telugu', urdu: 'urdu', marathi: 'marathi', gujarati: 'gujarati', punjabi: 'punjabi',
  // European Languages
  dutch: 'dutch', polish: 'polish', russian: 'russian', ukrainian: 'ukrainian', swedish: 'swedish', norwegian: 'norwegian',
  danish: 'danish', finnish: 'finnish', greek: 'greek', czech: 'czech', romanian: 'romanian', hungarian: 'hungarian',
  // Added with content-language detection: languages a video or document can be in without being a UI choice
  bulgarian: 'bulgarian', slovak: 'slovak', croatian: 'croatian', serbian: 'serbian', bosnian: 'bosnian', slovenian: 'slovenian',
  lithuanian: 'lithuanian', latvian: 'latvian', estonian: 'estonian', catalan: 'catalan', belarusian: 'belarusian',
  kannada: 'kannada', malayalam: 'malayalam', nepali: 'nepali', afrikaans: 'afrikaans', kazakh: 'kazakh', albanian: 'albanian',
  macedonian: 'macedonian', icelandic: 'icelandic', armenian: 'armenian', georgian: 'georgian', amharic: 'amharic',
  // Middle Eastern & African Languages
  arabic: 'arabic', hebrew: 'hebrew', turkish: 'turkish', persian: 'persian', swahili: 'swahili',
  // Southeast Asian Languages
  thai: 'thai', vietnamese: 'vietnamese', indonesian: 'indonesian', malay: 'malay', tagalog: 'tagalog',
});

const SUPPORTED_LANGUAGES = Object.keys(LANGUAGE_NAMES);

/** Backend language key to ISO 639-1 code (the Chinese variants share 'zh'). */
const LANGUAGE_ISO = Object.freeze({
  english: 'en', spanish: 'es', french: 'fr', german: 'de', portuguese: 'pt', italian: 'it',
  chinese: 'zh', chinese_traditional: 'zh', chinese_traditional_hk: 'zh', japanese: 'ja', korean: 'ko',
  hindi: 'hi', bengali: 'bn', tamil: 'ta', telugu: 'te', urdu: 'ur', marathi: 'mr', gujarati: 'gu', punjabi: 'pa',
  dutch: 'nl', polish: 'pl', russian: 'ru', ukrainian: 'uk', swedish: 'sv', norwegian: 'no', danish: 'da', finnish: 'fi',
  greek: 'el', czech: 'cs', romanian: 'ro', hungarian: 'hu', arabic: 'ar', hebrew: 'he', turkish: 'tr', persian: 'fa', swahili: 'sw',
  thai: 'th', vietnamese: 'vi', indonesian: 'id', malay: 'ms', tagalog: 'tl',
  bulgarian: 'bg', slovak: 'sk', croatian: 'hr', serbian: 'sr', bosnian: 'bs', slovenian: 'sl', lithuanian: 'lt', latvian: 'lv',
  estonian: 'et', catalan: 'ca', belarusian: 'be', kannada: 'kn', malayalam: 'ml', nepali: 'ne', afrikaans: 'af', kazakh: 'kk',
  albanian: 'sq', macedonian: 'mk', icelandic: 'is', armenian: 'hy', georgian: 'ka', amharic: 'am',
});

/** ISO code to key; the Chinese variants are chosen by the caller (see languageDetect.js). */
const KEY_BY_ISO = Object.freeze(Object.fromEntries(Object.entries(LANGUAGE_ISO).filter(([k]) => !k.startsWith('chinese_')).map(([k, v]) => [v, k])));

const NATIVE_OVERRIDES = Object.freeze({
  chinese: '简体中文', chinese_traditional: '繁體中文（台灣）', chinese_traditional_hk: '繁體中文（香港）',
  tagalog: 'Tagalog', // the platform names tl "Filipino"; the app and its users say Tagalog
});

/** English and native name of a language key, for prompts: { key, iso, english, native, label } or null for an unknown key. */
function languageInfo(key) {
  if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(LANGUAGE_NAMES, key)) return null;
  const iso = LANGUAGE_ISO[key];
  let english = LANGUAGE_NAMES[key];
  let native = NATIVE_OVERRIDES[key];
  try {
    if (!NATIVE_OVERRIDES[key]) {
      english = new Intl.DisplayNames(['en'], { type: 'language' }).of(iso) || english;
      native = new Intl.DisplayNames([iso], { type: 'language' }).of(iso) || english;
    }
  } catch { /* old ICU: fall back to the plain names */ }
  english = english.charAt(0).toUpperCase() + english.slice(1);
  native = native || english;
  return { key, iso, english, native, label: native === english ? english : `${english} (${native})` };
}

/**
 * Prompt suffix for a language that was decided from the source itself (no explicit choice by the user): names the language in
 * English and in its own script, and forbids translating. Empty for English (the model's default) and for unknown keys.
 */
function getSourceLanguageInstruction(key) {
  if (key === 'english') return '';
  const info = languageInfo(key);
  if (!info) return '';
  return `\n\nIMPORTANT: Write all output in ${info.label}, the language of the source content. Do not translate it into English or any other language.`;
}

/** Same, when the person chose English on purpose and the source may be in another language. */
function getExplicitEnglishInstruction() {
  return '\n\nIMPORTANT: Respond entirely in English. All output must be in English.';
}

/**
 * Prompt suffix asking for output in [language]. Empty for English and for anything not on the list (the value can
 * come straight from a query string, so it is never copied into the prompt; own-property lookup only).
 */
function getLanguageInstruction(language) {
  if (typeof language !== 'string' || language === 'english') return '';
  if (!Object.prototype.hasOwnProperty.call(LANGUAGE_NAMES, language)) return '';
  const name = LANGUAGE_NAMES[language];
  return `\n\nIMPORTANT: Respond entirely in ${name}. All output must be in ${name}.`;
}

module.exports = { LANGUAGE_NAMES, LANGUAGE_ISO, KEY_BY_ISO, SUPPORTED_LANGUAGES, getLanguageInstruction, getSourceLanguageInstruction, getExplicitEnglishInstruction, languageInfo };
