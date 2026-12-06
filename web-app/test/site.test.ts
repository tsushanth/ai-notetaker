import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SITE_URL, sharedNoteCtaUrl, sharedNoteMetadata } from '../src/lib/site.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('the shared-note buttons go to our own site with the share-loop tags', () => {
  for (const placement of ['header', 'footer', 'expired'] as const) {
    const url = new URL(sharedNoteCtaUrl(placement));
    assert.equal(url.origin, 'https://scribeai.online');
    assert.equal(url.searchParams.get('utm_source'), 'share');
    assert.equal(url.searchParams.get('utm_medium'), 'note');
    assert.equal(url.searchParams.get('utm_campaign'), 'shared_note');
    assert.equal(url.searchParams.get('utm_content'), placement);
  }
  assert.equal(SITE_URL, 'https://scribeai.online');
});

test('the shared-note page uses the helper and links to no other site', () => {
  const page = readFileSync(join(here, '..', 'src', 'app', 'shared', '[token]', 'page.tsx'), 'utf8');
  assert.equal((page.match(/sharedNoteCtaUrl\(/g) || []).length, 3);
  const hrefs = [...page.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(hrefs.filter((h) => /^https?:/.test(h)), []);
});

test('no web source file links to scribeai.app (a different company)', () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  const offenders = walk(join(here, '..', 'src')).filter((f) => /\.(tsx?|css)$/.test(f) && readFileSync(f, 'utf8').includes('scribeai.app'));
  assert.deepEqual(offenders, []);
});

test('the privacy policy names the services the product actually sends data to', () => {
  const page = readFileSync(join(here, '..', 'src', 'app', '(marketing)', 'privacy', 'page.tsx'), 'utf8');
  for (const name of ['Deepgram', 'Anthropic', 'Supabase', 'Firebase', 'Meta', 'TikTok', 'advertising ID', 'Stripe']) {
    assert.ok(page.includes(name), `privacy page should mention ${name}`);
  }
  assert.ok(!/mobile application/i.test(page), 'privacy page should cover the website as well as the app');
});

test('public files carry no App Store link and the sitemap is declared', () => {
  const root = join(here, '..', 'public');
  assert.ok(!readFileSync(join(root, 'llms.txt'), 'utf8').includes('apps.apple.com'));
  assert.ok(readFileSync(join(root, 'robots.txt'), 'utf8').includes('Sitemap: https://scribeai.online/sitemap.xml'));
});

test('next.config sets the baseline security headers', () => {
  const cfg = readFileSync(join(here, '..', 'next.config.ts'), 'utf8');
  for (const h of ['Strict-Transport-Security', 'X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy']) assert.ok(cfg.includes(h), h);
});

test('a shared note gets its own title, a self canonical and noindex', () => {
  const m = sharedNoteMetadata('abc123', '  Biology week 3 ');
  assert.equal(m.title, 'Biology week 3 | Scribe AI');
  assert.equal(m.alternates.canonical, 'https://scribeai.online/shared/abc123');
  assert.deepEqual(m.robots, { index: false, follow: false });
  assert.equal(m.openGraph.title, m.title);
  assert.equal(sharedNoteMetadata('abc123', null).title, 'Shared note | Scribe AI');
  assert.equal(sharedNoteMetadata('a/b', 'x').alternates.canonical, 'https://scribeai.online/shared/a%2Fb');
});
