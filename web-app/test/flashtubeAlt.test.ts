import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { FLASHTUBE_ALT_CAMPAIGN, PLAY_PACKAGE, playUrl, playUrlWithCampaign } from '../src/lib/playLinks.ts';

const here = dirname(fileURLToPath(import.meta.url));
const page = readFileSync(join(here, '..', 'src', 'app', '(marketing)', 'flashtube-alternative', 'page.tsx'), 'utf8');
const sitemap = readFileSync(join(here, '..', 'src', 'app', 'sitemap.ts'), 'utf8');

test('the alternative page Play link carries the owner-chosen campaign in an encoded referrer, on the direct Play URL', () => {
  const url = new URL(playUrlWithCampaign(FLASHTUBE_ALT_CAMPAIGN));
  assert.equal(url.origin + url.pathname, 'https://play.google.com/store/apps/details');
  assert.equal(url.searchParams.get('id'), PLAY_PACKAGE);
  const ref = new URLSearchParams(url.searchParams.get('referrer') ?? '');
  assert.equal(ref.get('utm_source'), 'web');
  assert.equal(ref.get('utm_medium'), 'alt-page');
  assert.equal(ref.get('utm_campaign'), 'flashtube-alt');
  assert.ok(!url.search.includes('&utm_'), 'tags must be inside the encoded referrer, not loose query params');
});

test('the existing placements still use the scribeai_web convention', () => {
  const ref = new URLSearchParams(new URL(playUrl('hero')).searchParams.get('referrer') ?? '');
  assert.equal(ref.get('utm_source'), 'scribeai_web');
  assert.equal(ref.get('utm_medium'), 'web');
  assert.equal(ref.get('utm_campaign'), 'hero');
});

test('the page is in the sitemap and uses the helper for every Play link', () => {
  assert.match(sitemap, /'\/flashtube-alternative'/);
  assert.equal((page.match(/play\.google\.com\/store/g) || []).length, 1, 'only the downloadUrl in the structured data is a literal; buttons use PLAY_URL');
  assert.equal((page.match(/href=\{PLAY_URL\}/g) || []).length, 2);
});

test('copy rules: FlashTube named only in the title and meta, the intro, the one verified sentence, the FAQ and the disclaimer; no vendor, model, price or claim words', () => {
  const body = page.replace(/\/\/[^\n]*\n/g, '\n');
  const mentions = body.match(/FlashTube/g) || [];
  assert.ok(mentions.length <= 12, 'FlashTube is named sparingly (' + mentions.length + ')');
  assert.ok(body.includes("FlashTube&apos;s Android app is no longer listed on Google Play."));
  assert.ok(body.includes('not affiliated with FlashTube'));
  for (const bad of [/claude|anthropic|openai|gpt|gemini|llm|deepseek|assembly|deepgram/i, /\$\s?\d/, /\bbetter than\b|\bworse\b|\bbest\b|\b#1\b|\bcrushes\b/i, /testimonial|\brated\b|\bstars?\b|users love|\d[\d,]*\+? (users|downloads|installs)/i, /\bimmigration|\bhealth|\bmedical/i]) {
    assert.ok(!bad.test(body), 'forbidden pattern ' + bad);
  }
});
