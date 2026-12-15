'use strict';
/**
 * The notice in a formatted note whose source was too long to format completely (services/formattingService.js). Pure text in, text out.
 *
 * Shown inside the note, so in the note's language (backend language key) where we have it, else English. The quoted word is the label
 * of the apps' switch to the original text (web: English only; Android: string "raw"). Both apps draw "> " as a quote box.
 */
const NOTICES = {
  english: { capped: 'This text is very long, so only the first part (about {p}%) is formatted here. The complete original text is still in this note: choose “Raw” to read it.' },
  spanish: { capped: 'Este texto es muy largo, así que aquí solo está formateada la primera parte (alrededor del {p} %). El texto original completo sigue en esta nota: elige «Sin formato» (Raw) para leerlo.' },
  portuguese: { capped: 'Este texto é muito longo, por isso só a primeira parte (cerca de {p}%) está formatada aqui. O texto original completo continua nesta nota: escolha “Bruto” (Raw) para ler.' },
  french: { capped: 'Ce texte est très long : seule la première partie (environ {p} %) est mise en forme ici. Le texte original complet est toujours dans cette note : choisissez « Brut » (Raw) pour le lire.' },
  german: { capped: 'Dieser Text ist sehr lang, deshalb ist hier nur der erste Teil (etwa {p} %) formatiert. Der vollständige Originaltext ist weiterhin in dieser Notiz: Wähle „Unformatiert“ (Raw), um ihn zu lesen.' },
  russian: { capped: 'Этот текст очень длинный, поэтому здесь оформлена только первая часть (около {p}%). Полный исходный текст сохранён в этой заметке: выберите «Исходный» (Raw), чтобы прочитать его.' },
  hindi: { capped: 'यह टेक्स्ट बहुत लंबा है, इसलिए यहाँ केवल पहला हिस्सा (लगभग {p}%) फ़ॉर्मेट किया गया है। पूरा मूल टेक्स्ट इसी नोट में मौजूद है: उसे पढ़ने के लिए “कच्चा” (Raw) चुनें।' },
  arabic: { capped: 'هذا النص طويل جدًا، لذلك تم تنسيق الجزء الأول فقط هنا (حوالي {p}%). النص الأصلي الكامل ما زال محفوظًا في هذه الملاحظة: اختر «خام» (Raw) لقراءته.' },
  tamil: { capped: 'இந்த உரை மிக நீளமானது, எனவே முதல் பகுதி (சுமார் {p}%) மட்டுமே இங்கே வடிவமைக்கப்பட்டுள்ளது. முழு மூல உரையும் இந்தக் குறிப்பில் உள்ளது: அதைப் படிக்க “மூலம்” (Raw) என்பதைத் தேர்ந்தெடுக்கவும்.' },
  indonesian: { capped: 'Teks ini sangat panjang, jadi hanya bagian pertama (sekitar {p}%) yang diformat di sini. Teks asli lengkap tetap ada di catatan ini: pilih “Mentah” (Raw) untuk membacanya.' },
  chinese: { capped: '这段文字很长，因此这里只整理了前面的部分（约 {p}%）。完整的原文仍保存在这条笔记中：选择“原文”(Raw) 即可阅读。' },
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

module.exports = { notice, addCappedNotice, withoutNotice, NOTICES };
