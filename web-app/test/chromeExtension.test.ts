import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { CHROME_EXTENSION_ID, chromeExtensionUrl } from '../src/lib/chromeExtension.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, '..', p), 'utf8');

test('no link is offered before the store has the extension', () => {
  assert.equal(chromeExtensionUrl('home', false), null);
});

test('once live, the link goes to our listing and says only where on the site it was', () => {
  const url = new URL(chromeExtensionUrl('youtube-page', true)!);
  assert.equal(url.host, 'chromewebstore.google.com');
  assert.equal(url.pathname, `/detail/${CHROME_EXTENSION_ID}`);
  assert.deepEqual([...url.searchParams.keys()], ['utm_source', 'utm_medium', 'utm_campaign']);
  assert.equal(url.searchParams.get('utm_medium'), 'youtube-page');
});

test('a failed action on a note keeps the note on screen', () => {
  const page = read('src/app/(dashboard)/notes/[id]/page.tsx');
  assert.ok(!page.includes('if (error || !currentNote)'), 'an error alone must not replace the page');
  assert.ok(page.includes('if (!currentNote || currentNote.id !== noteId)'));
  assert.ok(page.includes('role="alert"'), 'the error is still shown');
});
