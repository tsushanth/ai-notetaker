'use strict';
/**
 * What language is this text in? Used to decide the language a note, summary, chat answer, quiz or flashcard set is written in
 * when the person did not pick one, and to label a stored transcript with its real language.
 *
 * Method (no network, no model call):
 *   1. Clean the text: decode HTML entities (caption files carry &amp;#39;), drop URLs, timestamps, [Music] cues, digits, symbols.
 *   2. Count letters per script. A script that belongs to one language settles it (Hangul, Thai, Hebrew, Greek, Bengali, Tamil, ...);
 *      kana means Japanese; Han alone means Chinese, split into Simplified, Traditional (Taiwan) and Traditional (Hong Kong).
 *   3. Scripts shared by several languages (Latin, Cyrillic, Arabic, Devanagari) go to the statistical detector `tinyld` (MIT, pure
 *      JavaScript, already a dependency for Read Aloud), restricted to the candidates of that script, with letter and word rules for
 *      the pairs it cannot separate (Persian/Urdu/Arabic, Russian/Ukrainian/Bulgarian, Czech/Slovak, Croatian/Serbian/Bosnian,
 *      Indonesian/Malay, Hindi/Marathi/Nepali).
 *   4. Long text is voted over slices spread through it, so a transcript that code-switches reports its dominant language.
 * Text with too few letters, or a split vote, answers { code: null }: the caller falls back to a hint, the UI locale, then English.
 *
 * A language is only ever named when its own script is the main script of the text. The statistical detector answers "Greek" (or
 * Khmer, Hindi, Icelandic) with full confidence for a French page that holds five Greek letters (α, β in a formula) or a few Khmer
 * words, because one letter of a script it ties to one language outweighs everything else. So it is shown the letters of the main
 * script only, and an answer written in another script is thrown away. Letters of scripts this file has no language for (Khmer,
 * Lao, Burmese, Sinhala, ...) are counted as 'other', so a page that is mostly Khmer is "unknown", not whatever its Latin words say.
 * `mixed` marks text with a real second language (see MIXED_* below): callers that must not translate name no language then.
 */
const tinyld = require('tinyld');
const { KEY_BY_ISO } = require('./languages');

const SLICE_CHARS = 500;
const MAX_SLICES = 12;
const MIN_LETTERS_ALPHABETIC = 25; // fewer Latin/Cyrillic/Arabic letters than this is too little to tell Czech from Slovak
const MIN_LATIN_ACCURACY = 0.4;   // tinyld's own score: 1 = sure, about 0.05 = noise
const MIN_LETTERS_DENSE = 4;       // CJK, Hangul, Thai: a character carries a syllable or word
const MIN_COVERAGE = 0.5;          // the winning language must account for at least half of ALL sampled letters, unsure slices included
const MIXED_FOREIGN_SHARE = 0.05;  // this share of letters in a script the winner is not written in = a second language is present
const MIXED_LATIN_SHARE = 0.3;     // Latin inside Hindi, Arabic, Russian... is mostly terms and names; this much is whole passages
const MIXED_CONFIDENCE = 0.85;     // below this share of the vote, another language holds real passages

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** Decodes HTML entities, also when escaped twice (&amp;#39; in caption files). */
function decodeEntities(text) {
  let out = String(text ?? '');
  for (let i = 0; i < 3 && out.includes('&'); i++) {
    const next = out.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, name) => {
      if (name[0] === '#') {
        const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
      }
      const hit = NAMED[name.toLowerCase()];
      return hit === undefined ? m : hit;
    });
    if (next === out) break;
    out = next;
  }
  return out;
}

function clean(text) {
  return decodeEntities(text)
    .replace(/https?:\/\/\S+|www\.\S+|[^\s@]{1,64}@[^\s@]{1,253}\.\S+/g, ' ')
    .replace(/\[[^\]\n]{0,40}\]|\([^)\n]{0,20}\)/g, ' ')   // [Music], [Applause], (laughs)
    // Symbols and punctuation are noise to the statistics (a title with "||" in it was read as Hindi); keep letters, marks, ' and -.
    .replace(/[^\p{L}\p{M}\s'’\-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // The statistics are case sensitive: an ALL-CAPS title ("MUSISZ WIEDZIEĆ") was read as Hindi.
    .toLowerCase();
}

const SCRIPT_TESTS = [
  ['kana', /[\p{Script=Hiragana}\p{Script=Katakana}]/gu],
  ['han', /\p{Script=Han}/gu],
  ['hangul', /\p{Script=Hangul}/gu],
  ['thai', /\p{Script=Thai}/gu],
  ['hebrew', /\p{Script=Hebrew}/gu],
  ['greek', /\p{Script=Greek}/gu],
  ['arabic', /\p{Script=Arabic}/gu],
  ['devanagari', /\p{Script=Devanagari}/gu],
  ['bengali', /\p{Script=Bengali}/gu],
  ['tamil', /\p{Script=Tamil}/gu],
  ['telugu', /\p{Script=Telugu}/gu],
  ['gujarati', /\p{Script=Gujarati}/gu],
  ['gurmukhi', /\p{Script=Gurmukhi}/gu],
  ['kannada', /\p{Script=Kannada}/gu],
  ['malayalam', /\p{Script=Malayalam}/gu],
  ['armenian', /\p{Script=Armenian}/gu],
  ['georgian', /\p{Script=Georgian}/gu],
  ['ethiopic', /\p{Script=Ethiopic}/gu],
  ['cyrillic', /\p{Script=Cyrillic}/gu],
  ['latin', /\p{Script=Latin}/gu],
];
// Letters of every other script (Khmer, Lao, Burmese, Sinhala, Tibetan, ...): no language of ours, but they must count as letters.
SCRIPT_TESTS.push(['other', new RegExp(`(?!${SCRIPT_TESTS.map(([, re]) => re.source).join('|')})\\p{L}`, 'gu')]);

const KEEP_ONLY = {};
/** The text with the letters of every other script removed, for the statistics and the letter rules of one script. */
function onlyScript(text, script) {
  const source = SCRIPT_TESTS.find(([name]) => name === script)[1].source;
  KEEP_ONLY[script] = KEEP_ONLY[script] || new RegExp(`(?!${source}|\\p{Script=Inherited})[\\p{L}\\p{M}]`, 'gu');
  return text.replace(KEEP_ONLY[script], ' ').replace(/\s+/g, ' ').trim();
}

const ONE_LANGUAGE_SCRIPT = {
  hangul: 'ko', thai: 'th', hebrew: 'he', greek: 'el', bengali: 'bn', tamil: 'ta', telugu: 'te', gujarati: 'gu', gurmukhi: 'pa',
  kannada: 'kn', malayalam: 'ml', armenian: 'hy', georgian: 'ka', ethiopic: 'am',
};

function scriptCounts(text) {
  const counts = {};
  let total = 0;
  for (const [name, re] of SCRIPT_TESTS) {
    const n = (text.match(re) || []).length;
    if (n) { counts[name] = n; total += n; }
  }
  // Japanese text is mostly Han plus kana; the Han characters are counted once, under kana.
  return { counts, total };
}

const SIMPLIFIED = '们这说语时为发过国对学还没点开关东车见长门问间电话来会个爱们边变别产长称从当达带单导岛灯电动断队饭费风该刚岗个给钩构购观规贵过号后护划画怀换回级记济几计价间坚简讲脚节结进经惊旧举觉开课块宽况乐类礼里连联粮两亮疗领龙楼录论妈买卖满猫贸们梦面难鸟农盘谱齐气启亲穷区确让热认师时实适书术数双丝岁孙态汤题体条铁听团围问无务习戏系现线乡响项协写医艺应营优邮游远园运杂灾则责战张执质终种众专转装状准总组';
const TRADITIONAL = '們這說語時為發過國對學還沒點開關東車見長門問間電話來會個愛們邊變別產長稱從當達帶單導島燈電動斷隊飯費風該剛崗個給鉤構購觀規貴過號後護劃畫懷換回級記濟幾計價間堅簡講腳節結進經驚舊舉覺開課塊寬況樂類禮裡連聯糧兩亮療領龍樓錄論媽買賣滿貓貿們夢麵難鳥農盤譜齊氣啟親窮區確讓熱認師時實適書術數雙絲歲孫態湯題體條鐵聽團圍問無務習戲係現線鄉響項協寫醫藝應營優郵遊遠園運雜災則責戰張執質終種眾專轉裝狀準總組';
const CANTONESE = /[嘅咗唔冇啲係喺佢哋嗰咁乜嘢啱揾呢嚟吓㗎咩俾嘥靚睇傾]/gu;

function chineseKey(text) {
  let simplified = 0;
  let traditional = 0;
  for (const ch of text) {
    if (SIMPLIFIED.includes(ch) && !TRADITIONAL.includes(ch)) simplified++;
    else if (TRADITIONAL.includes(ch) && !SIMPLIFIED.includes(ch)) traditional++;
  }
  if (traditional > simplified) return (text.match(CANTONESE) || []).length >= 2 ? 'chinese_traditional_hk' : 'chinese_traditional';
  return 'chinese';
}

const ISO3 = { eng: 'en', jpn: 'ja', cmn: 'zh', kor: 'ko', tha: 'th', vie: 'vi', ind: 'id', tgl: 'tl', ben: 'bn', tam: 'ta', hin: 'hi', urd: 'ur', guj: 'gu', kan: 'kn', tel: 'te', fra: 'fr', deu: 'de', spa: 'es', por: 'pt', ita: 'it', nld: 'nl', ces: 'cs', srp: 'sr', ell: 'el', mkd: 'mk', slk: 'sk', dan: 'da', swe: 'sv', fin: 'fi', nob: 'no', isl: 'is', hun: 'hu', ron: 'ro', bul: 'bg', bel: 'be', rus: 'ru', ukr: 'uk', pol: 'pl', lit: 'lt', est: 'et', lvs: 'lv', hye: 'hy', tur: 'tr', heb: 'he', ara: 'ar', pes: 'fa', kaz: 'kk', afr: 'af', amh: 'am' };
const norm = (code) => {
  if (!code) return null;
  const c = ISO3[code] || code;
  return c === 'nb' || c === 'nn' ? 'no' : c;
};

const CANDIDATES = {
  arabic: ['ar', 'fa', 'ur'],
  cyrillic: ['ru', 'uk', 'bg', 'be', 'mk', 'sr', 'kk'],
};
// Languages that are not written in Latin letters: never an answer for Latin-script text.
const NOT_LATIN = new Set(['el', 'ru', 'uk', 'bg', 'be', 'mk', 'kk', 'ky', 'mn', 'tg', 'ar', 'fa', 'ur', 'ps', 'ug', 'sd', 'ckb', 'he', 'yi',
  'hi', 'mr', 'ne', 'sa', 'bn', 'as', 'ta', 'te', 'gu', 'pa', 'kn', 'ml', 'or', 'si', 'th', 'lo', 'km', 'my', 'bo', 'dz', 'ko', 'ja', 'zh',
  'yue', 'hy', 'ka', 'am', 'ti']);
function guess(text, only) {
  const all = tinyld.detectAll(text, only ? { only } : undefined);
  return all.map((r) => ({ code: norm(r.lang), accuracy: r.accuracy })).filter((r) => only || !NOT_LATIN.has(r.code));
}

// Letters that settle a pair the statistics blur.
const PERSIAN_ONLY = /[پچژگ]/gu;
const URDU_ONLY = /[ٹڈڑںےھ]/gu;
const UKRAINIAN_ONLY = /[їєґі]/giu;
const RUSSIAN_ONLY = /[ыэё]/giu;
const tokens = (text) => text.toLowerCase().split(/[^\p{L}\p{M}]+/u).filter(Boolean);
const countIn = (list, set) => list.reduce((n, t) => n + (set.has(t) ? 1 : 0), 0);
const set = (words) => new Set(words.split(/\s+/));
const BULGARIAN_WORDS = set('е са съм ще това който които също като защото при');
const MARATHI_WORDS = set('आपण कशी आहोत आहे आणि नाही मला याबद्दल करते बोलणार पाहणार आपल्या काय तुम्ही पासून मध्ये वर ते होते झाले केली');
const NEPALI_WORDS = set('छ छन् हुन्छ गर्छ गर्न गर्नेछौं हामी तपाईं भन्ने बारेमा कुरा यस हेर्नेछौं कसरी भएको गर्ने हुने थियो छौं');
const HINDI_WORDS = set('है हैं में का की के को हम कैसे और से पर यह इस था थी हो करते करती होता');
const CZECH_ONLY = /[ěřů]/giu;
const SLOVAK_ONLY = /[ľĺŕôäďťň]/giu;
const ACUTE = /[áéíóúý]/giu;
const EKAVIAN = /(?:^|\s)(?:mleko|hleb|vreme|lepo|lep|lepa|hiljad\w*|takođe|srpsk\w*|reka|dete|deca|devojk\w*|razumem|ovde|gde)(?=\s|$)/giu;
const IJEKAVIAN = /(?:^|\s)(?:mlijeko|kruh|vrijeme|lijep\w*|tisuć\w*|također|hrvatsk\w*|rijeka|dijete|djeca|djevojk\w*|razumijem|ovdje|gdje|točno|kazalo|mlijeka)(?=\s|$)/giu;
const SOUTH_SLAVIC_LATIN = /[čćđšž]/giu;
// Words only one of the two uses (the rest of the vocabulary is shared)
const MALAY_ONLY = set('boleh tak dah nak kerana awak anda hendak macam kenapa sangat perlu ialah bercakap tentang berfungsi saluran membincangkan punca kewangan bermula sehingga serangan ingatan otak kuliah mari belajar kami');
const INDONESIAN_ONLY = set('bisa sudah nggak gak karena aku kamu banget dong belum jangan membahas penyebab keuangan hingga kanal berbicara tentu pembicaraan bekerja mulai penyerbuan memori kuliah sebuah kalian');
const count = (re, text) => (text.match(re) || []).length;

function refineArabicScript(text, ranked) {
  const fa = count(PERSIAN_ONLY, text);
  const ur = count(URDU_ONLY, text);
  if (ur >= 2 && ur >= fa) return 'ur';
  if (fa >= 2) return ranked[0]?.code === 'ur' ? 'ur' : 'fa';
  return ranked[0]?.code || 'ar';
}

function refineCyrillic(text, ranked) {
  if (count(UKRAINIAN_ONLY, text) >= 2 && /[їєґ]/iu.test(text)) return 'uk';
  if (count(RUSSIAN_ONLY, text) >= 2) return 'ru';
  const top = ranked[0]?.code || 'ru';
  if (top === 'ru' && countIn(tokens(text), BULGARIAN_WORDS) >= 3) return 'bg';
  return top;
}

function refineDevanagari(text) {
  const t = tokens(text);
  const mr = countIn(t, MARATHI_WORDS) + (text.includes('ळ') ? 1 : 0);
  const ne = countIn(t, NEPALI_WORDS);
  const hi = countIn(t, HINDI_WORDS);
  if (ne >= 2 && ne > mr && ne > hi) return 'ne';
  if (mr >= 2 && mr > hi) return 'mr';
  return 'hi';
}

function refineLatin(text, ranked) {
  const top = ranked[0]?.code;
  if (!top) return null;
  // Czech and Slovak share most words; their own letters decide.
  if (top === 'cs' || top === 'sk') {
    const cz = count(CZECH_ONLY, text);
    const sk = count(SLOVAK_ONLY, text);
    if (cz > sk) return 'cs';
    if (sk > cz) return 'sk';
  }
  // Croatian, Serbian (Latin) and Bosnian share the Latin script, have no acute vowels and no Czech/Slovak letters; the statistics
  // call them sk, sl or sr. Ekavian words (mleko, hleb, vreme) mean Serbian; ijekavian ones (mlijeko, kruh, vrijeme) Croatian/Bosnian.
  if (['sk', 'cs', 'sr', 'sl', 'hr'].includes(top) && count(SOUTH_SLAVIC_LATIN, text) >= 1
      && count(ACUTE, text) === 0 && count(CZECH_ONLY, text) === 0 && count(SLOVAK_ONLY, text) === 0) {
    const ekavian = count(EKAVIAN, text);
    const ijekavian = count(IJEKAVIAN, text);
    return ekavian > ijekavian ? 'sr' : 'hr';
  }
  if (top === 'id' || top === 'ms') {
    const t = tokens(text);
    const ms = countIn(t, MALAY_ONLY);
    const id = countIn(t, INDONESIAN_ONLY);
    return ms > id ? 'ms' : 'id';
  }
  return top;
}

const NORDIC_PAIR = new Set(['da,no', 'no,da']);
// Languages whose ordinary text is often pure ASCII; for any other, ASCII-only text is not evidence ("graph theory notes" read as Czech).
const ASCII_OK = new Set(['en', 'da', 'no', 'id', 'ms', 'tl', 'sw', 'nl', 'it', 'es', 'pt', 'fr', 'de', 'af', 'ca', 'la']);

/** Is the statistical answer for Latin-script text strong enough to override the default? */
function trustedLatin(text, ranked) {
  const top = ranked[0];
  if (!top) return false;
  const second = ranked[1];
  let sure = top.accuracy >= MIN_LATIN_ACCURACY
    || (top.accuracy >= 0.15 && top.accuracy >= 2 * (second?.accuracy ?? 0))
    || (second && NORDIC_PAIR.has(`${top.code},${second.code}`) && top.accuracy + second.accuracy >= 0.25);
  if (sure && top.code !== 'en' && !/[^\x00-\x7F]/.test(text) && !ASCII_OK.has(top.code)) sure = false;
  return sure;
}

function detectOne(text) {
  const { counts, total } = scriptCounts(text);
  if (!total) return null;
  const letters = total;
  const kana = counts.kana || 0;
  const han = counts.han || 0;
  const share = (n) => n / letters;

  if (kana && share(kana) >= 0.08 && kana + han >= MIN_LETTERS_DENSE) return { code: 'ja', script: 'kana', weight: letters, strong: true };
  for (const [script, code] of Object.entries(ONE_LANGUAGE_SCRIPT)) {
    if (share(counts[script] || 0) >= 0.5 && counts[script] >= MIN_LETTERS_DENSE) return { code, script, weight: letters, strong: true };
  }
  if (share(han) >= 0.5 && han >= MIN_LETTERS_DENSE) {
    const key = chineseKey(text);
    return { code: 'zh', key, script: 'han', weight: letters, strong: true };
  }
  const dominant = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  const [script, n] = dominant;
  if (n / letters < 0.5) return null;
  // From here on only the letters of the main script are read: a few letters of another script must not decide the language.
  text = onlyScript(text, script);
  if (n < MIN_LETTERS_ALPHABETIC) {
    // A very short run: only the unambiguous cases are trusted.
    if (script === 'devanagari' && n >= 8) return { code: refineDevanagari(text), script, weight: letters, strong: false };
    if (script === 'arabic' && n >= 8) return { code: refineArabicScript(text, guess(text, CANDIDATES.arabic)), script, weight: letters, strong: false };
    if (script === 'cyrillic' && n >= 15) { const r = guess(text, CANDIDATES.cyrillic); return { code: refineCyrillic(text, r), script, weight: letters, strong: false }; }
    if (script === 'latin' && n >= 12) {
      const r = guess(text);
      return trustedLatin(text, r) ? { code: refineLatin(text, r), script, weight: letters, strong: false } : null;
    }
    return null;
  }
  if (script === 'arabic') return { code: refineArabicScript(text, guess(text, CANDIDATES.arabic)), script, weight: letters, strong: true };
  if (script === 'cyrillic') return { code: refineCyrillic(text, guess(text, CANDIDATES.cyrillic)), script, weight: letters, strong: true };
  if (script === 'devanagari') return { code: refineDevanagari(text), script, weight: letters, strong: true };
  if (script === 'latin') {
    const ranked = guess(text);
    // Jargon, names and code ("Photosynthesis converts light energy..." scored Hungarian at 0.05) give no real signal: no answer.
    if (!trustedLatin(text, ranked)) return null;
    // Low margin between the top two on short text = unsure
    const second = ranked[1]?.accuracy ?? 0;
    const margin = ranked[0].accuracy - second;
    const strong = n >= 80 || margin >= 0.15;
    return { code: refineLatin(text, ranked), script, weight: letters, strong };
  }
  return null;
}

function slices(text) {
  if (text.length <= SLICE_CHARS * 1.5) return [text];
  const out = [text.slice(0, SLICE_CHARS)];
  const rest = text.length - SLICE_CHARS;
  const n = Math.min(MAX_SLICES - 1, Math.floor(rest / SLICE_CHARS));
  for (let i = 1; i <= n; i++) {
    const start = SLICE_CHARS + Math.floor((rest - SLICE_CHARS) * (i - 1) / Math.max(1, n - 1 || 1));
    out.push(text.slice(start, start + SLICE_CHARS));
  }
  return out;
}

// Pairs the statistics confuse on ordinary text: a hint may choose between them, and a vote split between them is one language.
const RELATED = [['id', 'ms'], ['hr', 'sr'], ['hr', 'bs'], ['sr', 'bs'], ['cs', 'sk'], ['no', 'da'], ['no', 'sv'], ['ru', 'uk'], ['ru', 'bg'], ['uk', 'be'], ['hi', 'mr'], ['hi', 'ne'], ['ar', 'fa'], ['fa', 'ur']];
const related = (x, y) => RELATED.some(([a, b]) => (a === x && b === y) || (b === x && a === y));

const SCRIPTS_OF = { ja: ['kana', 'han'], zh: ['han'], hi: ['devanagari'], mr: ['devanagari'], ne: ['devanagari'] };
for (const [name, code] of Object.entries(ONE_LANGUAGE_SCRIPT)) SCRIPTS_OF[code] = [name];
for (const [name, codes] of Object.entries(CANDIDATES)) for (const code of codes) SCRIPTS_OF[code] = [name];
/** The scripts a language is written in (as named in SCRIPT_TESTS); Latin for every language not listed. */
const scriptsOf = (code) => SCRIPTS_OF[code] || ['latin'];

/**
 * @param {string} text
 * @param {{hint?: string}} [opts]  hint: an ISO code from metadata (caption track, video language); breaks ties between related languages only
 * @returns {{ code: string|null, key: string|null, confidence: number, script: string|null, letters: number, mixed?: boolean }}
 *   code: ISO 639-1; key: the backend language key (chinese, chinese_traditional, polish, ...); both null when unsure.
 *   mixed: true when the text also holds real passages in another language or script (code is then the main one).
 */
function detectLanguage(text, { hint } = {}) {
  const cleaned = clean(text);
  const none = { code: null, key: null, confidence: 0, script: null, letters: (cleaned.match(/\p{L}/gu) || []).length };
  if (!cleaned) return none;

  const votes = new Map();
  let voted = 0;
  let strongVotes = 0;
  let script = null;
  let sampled = 0;
  const byScript = {};
  for (const piece of slices(cleaned)) {
    const { counts, total } = scriptCounts(piece);
    sampled += total;
    for (const [name, n] of Object.entries(counts)) byScript[name] = (byScript[name] || 0) + n;
    const r = detectOne(piece);
    if (!r || !r.code) continue;
    const id = r.key || r.code;
    votes.set(id, (votes.get(id) || 0) + r.weight);
    voted += r.weight;
    if (r.strong) strongVotes += r.weight;
    script = script || r.script;
  }
  if (!voted) return none;
  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  let [winner, weight] = ranked[0];
  const confidence = weight / voted;
  // A split vote between two languages is not an answer, except between the pairs a hint can settle.
  if (confidence < 0.5) return { ...none, confidence };
  if (strongVotes === 0 && confidence < 0.7) return { ...none, confidence };
  // One clear slice in a text that is otherwise unreadable (a scan, a legacy font, a list of symbols) does not speak for the whole.
  if (sampled && weight / sampled < MIN_COVERAGE) return { ...none, confidence };

  // Hint settles related pairs only
  const h = normalizeHint(hint);
  if (h && h !== winner && related(h, winner)) winner = h;

  const key = winner.startsWith('chinese') ? winner : KEY_BY_ISO[winner] || null;
  const code = winner.startsWith('chinese') ? 'zh' : winner;
  // A second language is present when another language won real passages, or when enough letters are in a script the winner is not
  // written in. Latin letters inside a non-Latin text are mostly terms and names ("API", "pH"), so they get a higher bar.
  const own = scriptsOf(code).reduce((n, name) => n + (byScript[name] || 0), 0);
  const latin = scriptsOf(code).includes('latin') ? 0 : byScript.latin || 0;
  const foreign = sampled - own - latin;
  const family = ranked.reduce((n, [id, w]) => n + (id === ranked[0][0] || related(id, ranked[0][0]) ? w : 0), 0);
  const mixed = family / voted < MIXED_CONFIDENCE || foreign / sampled >= MIXED_FOREIGN_SHARE || latin / sampled >= MIXED_LATIN_SHARE;
  return { code, key, confidence: Math.round(confidence * 100) / 100, script, letters: none.letters, mixed };
}

// Everyday Hindi/Urdu words in Latin letters that are not English words. The statistics call a lecture English when half of it is
// ("acceleration direction same hoti hai"); fuller Hinglish gets no answer from them at all.
const ROMAN_HINDI = set('hai hain nahi nahin kya kyunki matlab yeh hota hoti hote karte karna karenge theek thik toh bhi aur mein iska uska samajh lekin agar');
const ROMAN_HINDI_SHARE = 0.015; // of all words: a quoted line in an English lecture stays below it, code-mixed speech is at 5% or more

/**
 * Is this text clearly English, all of it? False when the language is unknown, when the text holds real passages in another language
 * (`mixed`), and for Hindi-English mixed speech in Latin letters. A label on the source is not asked: it is wrong too often.
 */
function isClearlyEnglish(text) {
  const { code, mixed } = detectLanguage(text);
  if (code !== 'en' || mixed) return false;
  const words = tokens(clean(text));
  const hindi = countIn(words, ROMAN_HINDI);
  return hindi < 3 || hindi / words.length < ROMAN_HINDI_SHARE;
}

/** 'pl-PL', 'PL', 'pt_BR', 'zh-Hant' to a base code; 'none', 'auto', '', unknown garbage to null. */
function normalizeHint(value) {
  if (typeof value !== 'string') return null;
  const tag = value.trim().toLowerCase().replace(/_/g, '-');
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8}){0,2}$/.test(tag)) return null;
  const base = tag.split('-')[0];
  if (['none', 'auto', 'und', 'zxx', 'mul'].includes(base)) return null;
  return base === 'nb' || base === 'nn' ? 'no' : base === 'iw' ? 'he' : base === 'in' ? 'id' : base === 'fil' ? 'tl' : base;
}

module.exports = { detectLanguage, isClearlyEnglish, decodeEntities, normalizeHint, clean };
