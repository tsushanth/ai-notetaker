// A language is named only when the text itself is written in it: a few letters of another script, a second language in the same
// document, or an unreadable page must never make the formatter translate a note. (utils/languageDetect.js, utils/outputLanguage.js)
// Every string here is made up for the test.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { detectLanguage } = require('../src/utils/languageDetect');
const { resolveOutputLanguage, sourceLanguageRule } = require('../src/utils/outputLanguage');

const FR = 'Les enzymes sont des protéines qui accélèrent les réactions chimiques dans la cellule. Chaque enzyme possède un site actif où se fixe le substrat. La vitesse de la réaction dépend de la température et de la concentration. ';
const EN = 'Enzymes are proteins that speed up chemical reactions inside the cell. Each enzyme has an active site where the substrate binds. The rate of the reaction depends on the temperature and on the concentration. ';
const KM = 'អង់ស៊ីមជាប្រូតេអ៊ីនដែលជួយពន្លឿនប្រតិកម្មគីមីនៅក្នុងកោសិកា។ មេរៀននេះពន្យល់អំពីតួនាទីរបស់វា។ ';
const HI = 'आज हम इस अध्याय में रासायनिक अभिक्रिया के बारे में पढ़ेंगे और यह समझेंगे कि यह कैसे होती है। सबसे पहले हम इसकी परिभाषा देखते हैं और फिर कुछ उदाहरण करते हैं। ';
const ID = 'Halo teman-teman, dalam video kali ini saya mau membahas kenapa kita harus belajar dengan sungguh-sungguh karena ilmu itu sangat penting bagi kehidupan kita semua. ';
const times = (s, n) => s.repeat(n);

test('French with Greek letters in formulas (α, β, Δ) is French, never Greek', () => {
  const text = times(`${FR}La sous-unité α se lie à la sous-unité β, ΔG = ΔH − TΔS, λ = 340 nm, μ et σ. `, 40);
  const r = detectLanguage(text);
  assert.equal(r.code, 'fr');
  assert.equal(r.mixed, false);
  assert.match(sourceLanguageRule(text, { preserve: true }), /French \(français\)/);
});

test('a short Latin line with a few Greek letters is not Greek either', () => {
  for (const s of [`${FR}α β γ δ ε`, `${EN}α-helix and β-sheet, Δ and Ω`]) assert.notEqual(detectLanguage(s).code, 'el');
});

test('real Greek is still Greek', () => {
  const r = detectLanguage(times('Τα ένζυμα είναι πρωτεΐνες που επιταχύνουν τις χημικές αντιδράσεις μέσα στο κύτταρο. ', 20));
  assert.equal(r.key, 'greek');
  assert.equal(r.mixed, false);
});

test('French course notes with Khmer passages: no language of another script, and the formatter names none', () => {
  const text = times(`${FR}${KM}`, 40);
  const r = detectLanguage(text);
  assert.ok(r.code === 'fr' || r.code === null, `got ${r.code}`);
  if (r.code) assert.equal(r.mixed, true);
  assert.equal(sourceLanguageRule(text, { preserve: true }), '');
});

test('text that is mostly in a script we have no language for (Khmer) is unknown, not the language of its few Latin words', () => {
  const text = times(`${KM}${KM}${KM}enzyme substrate `, 30);
  assert.equal(detectLanguage(text).code, null);
  assert.equal(sourceLanguageRule(text, { preserve: true }), '');
  assert.equal(sourceLanguageRule(text), '');
});

test('English with a few Devanagari glosses is English, never Hindi', () => {
  const text = times(`${EN}(एंजाइम) `, 40);
  const r = detectLanguage(text);
  assert.equal(r.code, 'en');
  assert.doesNotMatch(sourceLanguageRule(text, { preserve: true }), /Hindi/);
});

test('Hindi with English terms in Latin letters is still plain Hindi', () => {
  const text = times(`${HI}exothermic reaction, pH, catalyst. `, 30);
  const r = detectLanguage(text);
  assert.equal(r.key, 'hindi');
  assert.equal(r.mixed, false);
  assert.match(sourceLanguageRule(text, { preserve: true }), /Hindi/);
});

test('a document half in one language and half in another is marked mixed: the formatter names no language', () => {
  for (const text of [times(FR, 30) + times(EN, 25), times(HI, 30) + times(EN, 30)]) {
    const r = detectLanguage(text);
    if (r.code) assert.equal(r.mixed, true, `mixed for ${r.code}`);
    assert.equal(sourceLanguageRule(text, { preserve: true }), '');
  }
});

test('one readable passage in an otherwise unreadable text does not name the language of the whole', () => {
  const noise = times('bxq (a) zrk (b) vmt (c) qpd (d) xjw kfz 1 2 3 ', 400);
  const text = noise + times(HI, 2);
  assert.equal(detectLanguage(text).code, null);
  assert.equal(sourceLanguageRule(text, { preserve: true }), '');
});

test('formatter: English is named, so the model does not pick another language on its own', () => {
  const rule = sourceLanguageRule(times(EN, 30), { preserve: true });
  assert.match(rule, /Write all output in English/);
  assert.match(rule, /Do not translate/);
  assert.equal(sourceLanguageRule(times(EN, 30)), '', 'page builders keep no rule for English');
});

test('formatter: the label alone never names a language; it only settles related pairs', () => {
  assert.equal(sourceLanguageRule('', { hint: 'el', preserve: true }), '');
  assert.equal(sourceLanguageRule('ok 123', { hint: 'tl', preserve: true }), '');
  assert.match(sourceLanguageRule(times(EN, 30), { hint: 'el', preserve: true }), /English/);
  assert.match(sourceLanguageRule(times(ID, 20), { hint: 'id', preserve: true }), /Indonesian/);
  assert.doesNotMatch(sourceLanguageRule(times(ID, 20), { hint: 'id', preserve: true }), /Malay/);
});

test('a language chosen by the person still wins over everything', () => {
  const text = times(`${FR}α β γ ${KM}`, 30);
  assert.deepEqual([resolveOutputLanguage({ requested: 'spanish', content: text }).key, resolveOutputLanguage({ requested: 'spanish', content: text }).reason], ['spanish', 'explicit']);
  assert.equal(resolveOutputLanguage({ requested: 'english', source: 'user', content: times(HI, 20) }).reason, 'explicit');
  assert.equal(resolveOutputLanguage({ requested: 'greek', content: times(EN, 20) }).key, 'greek');
});

test('summaries and chat: mixed text still gets its main language; unknown text falls back to the label, then the app language', () => {
  assert.equal(resolveOutputLanguage({ content: times(`${FR}α β `, 30) }).key, 'french');
  const unknown = times(KM, 60);
  assert.deepEqual([resolveOutputLanguage({ content: unknown, uiLocale: 'fr-FR' }).key, resolveOutputLanguage({ content: unknown, uiLocale: 'fr-FR' }).reason], ['french', 'ui']);
  assert.equal(resolveOutputLanguage({ content: unknown }).reason, 'default');
});

test('the note formatter asks for the strict rule and passes the stored transcript language', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/formattingService.js'), 'utf8');
  assert.match(src, /sourceLanguageRule\(rawContent, \{ hint: languageHint, preserve: true \}\) \|\| '\\n\\nKeep the notes in the language they are written in/);
  assert.match(src, /note\.metadata\?\.transcript_language/);
});
