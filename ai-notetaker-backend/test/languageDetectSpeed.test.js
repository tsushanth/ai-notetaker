'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { detectLanguage, isClearlyEnglish } = require('../src/utils/languageDetect');

// Chinese and Thai are written without spaces, so a pattern such as \S+@ rescans the whole text from every character.
// At 99,000 characters that held the server for 10 seconds.
const CASES = {
  chinese: '光合作用是植物利用光能把二氧化碳和水转化为有机物并释放氧气的过程它为地球上几乎所有的生命提供了能量来源和氧气',
  thai: 'การสังเคราะห์ด้วยแสงเป็นกระบวนการที่พืชใช้พลังงานแสงเปลี่ยนคาร์บอนไดออกไซด์และน้ำให้เป็นสารอินทรีย์',
  'at signs': '光合作用@',
};
for (const [name, piece] of Object.entries(CASES)) {
  test(`long text without spaces is checked quickly: ${name}`, () => {
    const text = piece.repeat(Math.ceil(99000 / piece.length));
    const start = process.cpuUsage().user;
    assert.equal(isClearlyEnglish(text), false);
    detectLanguage(text);
    const ms = (process.cpuUsage().user - start) / 1000;
    assert.ok(ms < 2000, `took ${Math.round(ms)} ms`);
  });
}

test('an e-mail address still does not count as text', () => {
  const zh = CASES.chinese.repeat(3);
  assert.equal(detectLanguage(`${zh} someone.with.a.long.name@example-company.com ${zh}`).code, detectLanguage(zh).code);
});
