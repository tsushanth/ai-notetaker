'use strict';
/**
 * Sources too long for one formatting request (services/formattingService.js): split into parts, and join the formatted parts
 * into one note. Pure text in, text out.
 *
 * Why these numbers (2026-12-14). One reply holds at most 20,000 tokens, so the formatter asks for about 12,000.
 *   PART_TOKENS      27,000 estimated source tokens (about 80,000 characters of English, 36,000 of Hindi) leaves about 45% of the
 *                    source's length for the notes; the old single request had 35% at 100,000 characters and stopped there.
 *   MAX_PART_TOKENS  40,000: a part may grow to this before anything is left out. 30% of it is still 12,000 tokens; above it
 *                    the 30% floor of the length rule would ask for more than a reply holds and the ending would be lost.
 *   MAX_PARTS        9, so 360,000 estimated tokens, over a million characters of English. Cost on Sonnet 5.5: $0.14 to $0.21 a
 *                    part, so about $2.70 for the largest note; about $3.40 if every part falls back to Sonnet 4.6. One note must
 *                    stay well under the $10 daily alert.
 *                    (A part whose reply is broken or cut off is done again in two halves, which adds two requests for that part.)
 *                    Time: with 3 at once it is three rounds of 50 to 155 seconds.
 */
const PART_TOKENS = 27000;
const MAX_PART_TOKENS = 40000;
const MAX_PARTS = 9;
const CUT_WINDOW = 0.08; // a cut may move this share of a part away from the even split to find a good place

const ASCII_WEIGHT = 1 / 3;
const OTHER_WEIGHT = 0.75;

/** Rough token count without a tokenizer: about 3 ASCII characters per token, 0.75 tokens per other character (measured on Hindi, Arabic and Portuguese notes). */
function estimateTokens(text) {
  let ascii = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) < 128) ascii++;
  return Math.round(ascii / 3 + (text.length - ascii) * 0.75);
}

// Places to cut, best first. A match ends where the next part starts.
const BREAKS = [
  /\n[^\S\n]*\n\s*/g,                                                   // paragraph
  /[.!?।॥؟۔…]["'”’»)\]]*\s+|[。！？｡]["'”’」』）]*\s*/g, // sentence
  /\n+/g,
  /[,;:،؛]\s+|[，、；：]\s*/g,
  /\s+/g,
];

/** Never inside a surrogate pair, before a combining mark, or inside a joined emoji. */
function safeIndex(text, at) {
  let i = at;
  while (i > 0 && i < text.length) {
    const code = text.charCodeAt(i);
    const inPair = code >= 0xdc00 && code <= 0xdfff;
    if (!inPair && text[i - 1] !== '‍' && !/^[\p{M}‍\u{1f3fb}-\u{1f3ff}]/u.test(String.fromCodePoint(text.codePointAt(i)))) break;
    i++;
  }
  return i;
}

function cutNear(text, lo, target, hi) {
  const window = text.slice(lo, hi);
  for (const re of BREAKS) {
    let best = -1;
    for (const m of window.matchAll(re)) {
      const at = lo + m.index + m[0].length;
      if (at > lo && at < text.length && (best < 0 || Math.abs(at - target) < Math.abs(best - target))) best = at;
    }
    if (best > 0) return best;
  }
  return safeIndex(text, target);
}

/** Cuts `text` into `n` pieces of about equal weight that together are the text, or its first `limit` estimated tokens. */
function splitInto(text, n, limit = Infinity) {
  const total = Math.min(estimateTokens(text), limit);
  const size = total / n;
  const last = total < estimateTokens(text) ? n : n - 1; // cuts to make: the final one only when the end is left out
  const marks = [];
  for (let k = 1; k <= last; k++) for (const d of [-CUT_WINDOW, 0, k === n ? 0 : CUT_WINDOW]) marks.push(size * (k + d));
  const at = [];
  let weight = 0;
  for (let i = 0; i < text.length && at.length < marks.length; i++) {
    while (at.length < marks.length && weight >= marks[at.length]) at.push(i);
    weight += text.charCodeAt(i) < 128 ? ASCII_WEIGHT : OTHER_WEIGHT;
  }
  while (at.length < marks.length) at.push(text.length);
  const pieces = [];
  let from = 0;
  for (let k = 0; k < last; k++) {
    const to = Math.max(from, cutNear(text, at[3 * k], at[3 * k + 1], at[3 * k + 2]));
    pieces.push(text.slice(from, to));
    from = to;
  }
  if (last < n) pieces.push(text.slice(from));
  return pieces.filter((p) => p.trim());
}

/** { parts, coveredPercent }: the parts in order; coveredPercent is under 100 when the source is above the cap and its end is left out. */
function splitSource(text) {
  const tokens = estimateTokens(text);
  const n = Math.min(MAX_PARTS, Math.max(2, Math.ceil(tokens / PART_TOKENS)));
  const limit = MAX_PARTS * MAX_PART_TOKENS;
  const parts = splitInto(text, n, limit);
  const covered = tokens <= limit ? 100 : Math.min(99, Math.max(1, Math.floor(100 * parts.join('').length / text.length)));
  return { parts, coveredPercent: covered };
}

// Parts after the first put their overview points on lines that start with this mark; joinParts moves them to the one overview.
const OVERVIEW_MARK = '@@';

/** What a part is told on top of the normal instructions. `index` counts from 0. */
function partRule(index, count) {
  const common = `\n\nPART OF A LONGER SOURCE: The source is too long for one reply, so it was split into ${count} consecutive parts that are formatted separately and then joined into one document. You are given part ${index + 1} of ${count}. Format everything in it and nothing else. Never mention parts, the split, or anything missing before or after. The text may begin or end in the middle of a topic, a sentence or a problem: start and stop where it does, without a recap, an introduction or a guess about the rest. Use at most 10 ## sections for this text and put everything smaller under ### headings.

ACCURACY: Knowing the subject makes it easy to fill a gap from memory without noticing. Do not: every number, name, term, property and cause in your notes must be stated in the text you are given. Where a word is garbled and the text does not settle what it was, keep the wording or stay general; never put a specific term, name or place in its stead. Before you reply, go through your notes once against the text and take out or correct every number and detail you cannot find there.`;
  if (index === 0) return `${common} Start with the overview section as described above.`;
  return `${common}
The overview already stands at the start of the document, so do NOT write an overview, introduction or summary section, whatever the structure rules above say. Instead, begin your reply with one or two lines in exactly this form, each naming one main topic of this text in at most 15 words:
${OVERVIEW_MARK} topic
Then the notes themselves, starting with a ## heading for the first topic.`;
}

/** Takes the overview lines out of a formatted part and makes its edges safe to join. */
function readPart(formatted) {
  const overview = [];
  const lines = [];
  for (const line of formatted.split('\n')) {
    const m = line.match(/^\s*(?:[•*-]\s+)?@@\s*(.*)$/);
    if (!m) lines.push(line);
    else if (m[1].trim()) overview.push(m[1].replace(/\|/g, '/').trim());
  }
  let text = lines.join('\n').trim().replace(/^(?:(?:---|\*\*\*|___)\s*\n\s*)+/, '').replace(/(?:\n\s*(?:---|\*\*\*|___)\s*)+$/, '').trim();
  // A code block left open would swallow everything that follows.
  if (lines.filter((l) => l.trim().startsWith('```')).length % 2) text += '\n```';
  return { text, overview };
}

const OVERVIEW_MAX_LINES = 12; // a longer first section is not an overview

/** Adds the later parts' points to the end of the first section, if that is an overview. */
function addToOverview(text, points) {
  const lines = text.split('\n');
  if (!points.length || !/^#{1,2}\s/.test(lines[0])) return text;
  let end = lines.findIndex((l, i) => i > 0 && /^\s*(?:#{1,6}\s|---\s*$|\*\*\*\s*$|___\s*$)/.test(l));
  if (end < 0) return text;
  while (end > 1 && !lines[end - 1].trim()) end--;
  if (end < 2 || lines.slice(1, end).filter((l) => l.trim()).length > OVERVIEW_MAX_LINES) return text;
  // The same bullet as the overview uses: in markdown a "•" line after "- " lines would run into the last of them.
  const bullet = (lines[end - 1].match(/^([-*•]) /) || [])[1] || '•';
  lines.splice(end, 0, ...points.map((p) => `${bullet} ${p}`));
  return lines.join('\n');
}

const headingOf = (line) => (/^#{1,6}\s/.test(line || '') ? line.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase() : '');

/**
 * One note from the parts in order. Each piece is { formatted } or, when it could not be formatted, { raw } (its source text,
 * shown after a short notice). `coveredPercent` under 100 puts the "only the first part" notice at the top and at the end.
 */
function joinParts(pieces, { coveredPercent = 100, language } = {}) {
  const points = [];
  let out = '';
  let lastHeading = '';
  pieces.forEach((piece, i) => {
    let text;
    if (piece.raw !== undefined) {
      text = `${MARK}${notice('unformatted', language)}\n\n${piece.raw.trim()}`;
    } else {
      const part = readPart(piece.formatted);
      text = part.text;
      if (i > 0) points.push(...part.overview);
      // The cut fell inside a section and both sides named it the same: one heading, no divider.
      const [first, ...rest] = text.split('\n');
      if (i > 0 && headingOf(first) && headingOf(first) === lastHeading) { out += `\n\n${rest.join('\n').trim()}`; text = null; }
    }
    if (text !== null) out += `${out ? '\n\n---\n\n' : ''}${text}`;
    if (piece.raw !== undefined) lastHeading = '';
    else lastHeading = headingOf(out.split('\n').filter((l) => /^##\s/.test(l)).pop());
  });
  if (pieces[0] && pieces[0].raw === undefined) out = addToOverview(out, points);
  return coveredPercent < 100 ? addCappedNotice(out, coveredPercent, language) : out;
}

// Shown inside the note, so in the note's language (backend language key) where we have it, else English. The quoted word is the
// label of the apps' switch to the original text (web: English only; Android: res/values-*/strings.xml "raw"). Both apps draw "> " as a quote box.
const NOTICES = {
  english: { capped: 'This text is very long, so only the first part (about {p}%) is formatted here. The complete original text is still in this note: choose “Raw” to read it.', unformatted: 'This section could not be formatted, so it is shown as the original text.' },
  spanish: { capped: 'Este texto es muy largo, así que aquí solo está formateada la primera parte (alrededor del {p} %). El texto original completo sigue en esta nota: elige «Sin formato» (Raw) para leerlo.', unformatted: 'No se pudo dar formato a esta sección, por lo que se muestra el texto original.' },
  portuguese: { capped: 'Este texto é muito longo, por isso só a primeira parte (cerca de {p}%) está formatada aqui. O texto original completo continua nesta nota: escolha “Bruto” (Raw) para ler.', unformatted: 'Não foi possível formatar esta seção, por isso ela aparece com o texto original.' },
  french: { capped: 'Ce texte est très long : seule la première partie (environ {p} %) est mise en forme ici. Le texte original complet est toujours dans cette note : choisissez « Brut » (Raw) pour le lire.', unformatted: 'Cette section n’a pas pu être mise en forme ; le texte original est affiché.' },
  german: { capped: 'Dieser Text ist sehr lang, deshalb ist hier nur der erste Teil (etwa {p} %) formatiert. Der vollständige Originaltext ist weiterhin in dieser Notiz: Wähle „Unformatiert“ (Raw), um ihn zu lesen.', unformatted: 'Dieser Abschnitt konnte nicht formatiert werden und wird als Originaltext angezeigt.' },
  russian: { capped: 'Этот текст очень длинный, поэтому здесь оформлена только первая часть (около {p}%). Полный исходный текст сохранён в этой заметке: выберите «Исходный» (Raw), чтобы прочитать его.', unformatted: 'Этот раздел не удалось оформить, поэтому показан исходный текст.' },
  hindi: { capped: 'यह टेक्स्ट बहुत लंबा है, इसलिए यहाँ केवल पहला हिस्सा (लगभग {p}%) फ़ॉर्मेट किया गया है। पूरा मूल टेक्स्ट इसी नोट में मौजूद है: उसे पढ़ने के लिए “कच्चा” (Raw) चुनें।', unformatted: 'इस हिस्से को फ़ॉर्मेट नहीं किया जा सका, इसलिए मूल टेक्स्ट दिखाया गया है।' },
  arabic: { capped: 'هذا النص طويل جدًا، لذلك تم تنسيق الجزء الأول فقط هنا (حوالي {p}%). النص الأصلي الكامل ما زال محفوظًا في هذه الملاحظة: اختر «خام» (Raw) لقراءته.', unformatted: 'تعذر تنسيق هذا القسم، لذلك يظهر النص الأصلي.' },
  tamil: { capped: 'இந்த உரை மிக நீளமானது, எனவே முதல் பகுதி (சுமார் {p}%) மட்டுமே இங்கே வடிவமைக்கப்பட்டுள்ளது. முழு மூல உரையும் இந்தக் குறிப்பில் உள்ளது: அதைப் படிக்க “மூலம்” (Raw) என்பதைத் தேர்ந்தெடுக்கவும்.', unformatted: 'இந்தப் பகுதியை வடிவமைக்க முடியவில்லை, எனவே மூல உரை காட்டப்படுகிறது.' },
  indonesian: { capped: 'Teks ini sangat panjang, jadi hanya bagian pertama (sekitar {p}%) yang diformat di sini. Teks asli lengkap tetap ada di catatan ini: pilih “Mentah” (Raw) untuk membacanya.', unformatted: 'Bagian ini tidak dapat diformat, jadi teks aslinya yang ditampilkan.' },
  chinese: { capped: '这段文字很长，因此这里只整理了前面的部分（约 {p}%）。完整的原文仍保存在这条笔记中：选择“原文”(Raw) 即可阅读。', unformatted: '这一部分无法整理，因此显示原文。' },
};

const MARK = '> ⚠️ ';

function notice(kind, language) {
  return (Object.prototype.hasOwnProperty.call(NOTICES, language || '') ? NOTICES[language] : NOTICES.english)[kind];
}

/** The formatted text with the "only the first part is formatted" notice at its top and end. */
function addCappedNotice(formatted, coveredPercent, language) {
  const note = MARK + notice('capped', language).replace('{p}', coveredPercent);
  // A code block left open (a reply cut off at its size limit) would swallow the closing notice.
  const open = formatted.split('\n').filter((l) => l.trim().startsWith('```')).length % 2;
  return `${note}\n\n${formatted.trim()}${open ? '\n```' : ''}\n\n---\n\n${note}`;
}

const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ANY_CAPPED = `${MARK}(?:${Object.values(NOTICES).map((n) => n.capped.split('{p}').map(escaped).join('\\d+')).join('|')})`;
const AT_TOP = new RegExp(`^${ANY_CAPPED}\\s*`);
const AT_END = new RegExp(`\\s*---\\s*${ANY_CAPPED}\\s*$`);

/** The note without that notice, for uses where it is not content: the source text of a generated game, page or lesson, and a short preview. */
function withoutNotice(text) {
  return text.replace(AT_TOP, '').replace(AT_END, '');
}

module.exports = { PART_TOKENS, MAX_PART_TOKENS, MAX_PARTS, estimateTokens, splitInto, splitSource, partRule, joinParts, notice, addCappedNotice, withoutNotice, NOTICES };
