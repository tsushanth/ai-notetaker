import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYoutubeDeepLink } from '../src/lib/youtubeLink.ts';
import { loginUrl, safeNext } from '../src/lib/session.ts';

const ID = 'dQw4w9WgXcQ';
const CANON = `https://www.youtube.com/watch?v=${ID}`;

test('every single-video shape becomes the canonical watch link', () => {
  for (const raw of [
    CANON,
    `http://youtube.com/watch?v=${ID}`,
    `https://m.youtube.com/watch?v=${ID}`,
    `https://music.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?si=abc`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/live/${ID}`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `www.youtube.com/watch?v=${ID}`,
    `https://www.youtube.com/watch?feature=share&v=${ID}`,
    `  ${CANON}  `,
  ]) assert.equal(parseYoutubeDeepLink(raw), CANON, raw);
});

test('tracking and playlist parameters are dropped, a start time is kept when it is well formed', () => {
  assert.equal(parseYoutubeDeepLink(`${CANON}&list=PL123&index=2&si=zz&utm_source=x&pp=abc`), CANON);
  assert.equal(parseYoutubeDeepLink(`${CANON}&t=90`), `${CANON}&t=90`);
  assert.equal(parseYoutubeDeepLink(`${CANON}&t=90s`), `${CANON}&t=90s`);
  assert.equal(parseYoutubeDeepLink(`${CANON}&t=1h2m3s`), `${CANON}&t=1h2m3s`);
  assert.equal(parseYoutubeDeepLink(`https://youtu.be/${ID}?t=42`), `${CANON}&t=42`);
  for (const bad of ['0', '0s', 'abc', '1x', '<script>', '9999999', '']) assert.equal(parseYoutubeDeepLink(`${CANON}&t=${encodeURIComponent(bad)}`), CANON, bad);
});

test('anything that is not one YouTube video is refused', () => {
  for (const bad of [
    null, undefined, '', '   ', 'hello', 'https://example.com/watch?v=' + ID,
    'https://www.youtube.com/', 'https://www.youtube.com/playlist?list=PL123', 'https://www.youtube.com/@someone',
    'https://www.youtube.com/results?search_query=x', 'https://www.youtube.com/watch', 'https://www.youtube.com/watch?v=short',
    `https://www.youtube.com/watch?v=${ID}extra`, `https://youtu.be/`, `https://youtu.be/short`,
    `javascript:alert(1)`, `ftp://www.youtube.com/watch?v=${ID}`, `https://user:pw@www.youtube.com/watch?v=${ID}`,
    `https://www.youtube.com.evil.com/watch?v=${ID}`, `https://evilyoutube.com/watch?v=${ID}`, `https://youtube.com@evil.com/watch?v=${ID}`,
    `https://www.youtube.com/watch?v=${ID}\u0001`, 'https://www.youtube.com/watch?v=' + ID + 'x'.repeat(500),
  ]) assert.equal(parseYoutubeDeepLink(bad as string), null, String(bad).slice(0, 60));
});

test('the sign-in redirect can carry the whole deep link and still be accepted as a same-site path', () => {
  const here = `/notes/new/youtube?url=${encodeURIComponent(CANON)}&utm_source=ext-scribeai-youtube&utm_medium=toolbar&utm_campaign=bridge`;
  assert.equal(safeNext(here), here);
  assert.equal(loginUrl(here), `/login?next=${encodeURIComponent(here)}`);
  const back = new URLSearchParams(loginUrl(here).split('?')[1]).get('next');
  assert.equal(parseYoutubeDeepLink(new URLSearchParams(back!.split('?')[1]).get('url')), CANON);
});

import { findYoutubeVideoLink } from '../src/lib/youtubeLink.ts';

test('a link is found inside share text, with spaces, brackets and trailing punctuation', () => {
  for (const raw of [
    `How to learn fast https://youtu.be/${ID}?si=abc`,
    `How to learn fast\nhttps://youtu.be/${ID}`,
    `  ${CANON}  `,
    `<${CANON}>`,
    `(see ${CANON}).`,
    `${CANON}।`,
    `${CANON} check this out`,
    `https://m.youtube.com/shorts/${ID}`,
    `https://music.youtube.com/watch?v=${ID}`,
    `https://www.youtube.com/live/${ID}`,
    `youtu.be/${ID}`,
    `https://example.com/page https://youtu.be/${ID}`,
  ]) assert.equal(findYoutubeVideoLink(raw), CANON, raw);
});

test('text without exactly a video link finds nothing', () => {
  for (const raw of [
    '', '   ', 'just words', `https://www.youtube.com/@channel`, `https://www.youtube.com/playlist?list=PL1234567890A`,
    `https://vimeo.com/123456789`, `https://www.youtube.com/watch?v=short`, ID,
  ]) assert.equal(findYoutubeVideoLink(raw), null, raw);
  assert.equal(findYoutubeVideoLink(null), null);
});
