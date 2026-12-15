// services/fileLinks.js: reading every link format, signing only the caller's own files, expiry, reuse and failures.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.SUPABASE_URL = 'https://proj.supabase.co';
process.env.FAILURE_REPORTER_DISABLED = '1';
delete process.env.SUPABASE_STORAGE_BUCKET;
const full = require.resolve('../src/utils/logger');
require.cache[full] = { id: full, filename: full, loaded: true, exports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } };
const links = require('../src/services/fileLinks');

const U = '11111111-1111-4111-8111-111111111111';
const V = '22222222-2222-4222-8222-222222222222';
const PUB = 'https://proj.supabase.co/storage/v1/object/public';
const SIGNED = 'https://proj.supabase.co/storage/v1/object/sign';

let calls;
function admin({ missing = [], fail = null, hang = false } = {}) {
  calls = [];
  return { storage: { from: (bucket) => ({ createSignedUrls: async (paths, ttl) => {
    calls.push({ bucket, paths, ttl });
    if (hang) return new Promise(() => {});
    if (fail) return { data: null, error: new Error(fail) };
    return { data: paths.map((p) => (missing.includes(p)
      ? { path: p, error: 'Either the object does not exist or you do not have access to it', signedUrl: null }
      : { path: p, error: null, signedUrl: encodeURI(`${SIGNED}/${bucket}/${p}?token=t${calls.length}`) })), error: null };
  } }) } };
}

test.beforeEach(() => { links._resetForTests(); process.env.FILE_LINKS = 'signed'; delete process.env.FILE_LINK_TTL_SECONDS; });

test('every format a row or a client can hold is read back to bucket and path', () => {
  const want = { bucket: 'documents', path: `scans/${U}/1_a.pdf` };
  for (const v of [`${PUB}/documents/scans/${U}/1_a.pdf`, `${PUB}/documents/scans/${U}/1_a.pdf?download=x`, `${PUB}/documents/scans/${U}/1_a.pdf#p2`,
    `${SIGNED}/documents/scans/${U}/1_a.pdf?token=expired`, `storage://documents/scans/${U}/1_a.pdf`]) {
    assert.deepEqual(links.parseLink(v), want, v);
  }
});

test('names with non-ASCII letters and reserved characters survive storing and reading, encoded or not', () => {
  const p = `uploads/${U}/Übung 1 #2?हिन्दी 100%.pdf`;
  for (const mode of ['signed', 'public']) {
    process.env.FILE_LINKS = mode;
    assert.deepEqual(links.parseLink(links.storedLink('documents', p)), { bucket: 'documents', path: p });
  }
  assert.equal(links.parseLink(`${PUB}/documents/uploads/${U}/Übung.pdf`).path, `uploads/${U}/Übung.pdf`);
});

test('anything that is not a clean link to our own storage is not ours', () => {
  for (const v of [null, 5, '', 'hello', 'https://www.youtube.com/watch?v=x', `https://evil.test/storage/v1/object/public/documents/uploads/${U}/a.pdf`,
    `https://proj.supabase.co.evil.test/storage/v1/object/public/documents/uploads/${U}/a.pdf`, `see ${PUB}/documents/uploads/${U}/a.pdf`,
    `${PUB}/documents/uploads/${U}/../${V}/a.pdf`, `${PUB}/documents/uploads/${U}/%2e%2e/${V}/a.pdf`, `${PUB}/documents/uploads/${U}%2f..%2f${V}/a.pdf`,
    `${PUB}/documents/uploads/${U}/%zz.pdf`, `${PUB}/documents`, 'storage://documents', 'storage://']) {
    assert.equal(links.parseLink(v), null, String(v));
  }
});

test('the owner is read from the path for every folder the server writes', () => {
  const owner = (bucket, p) => links.ownerOf({ bucket, path: p });
  for (const [b, p] of [['documents', `uploads/${U}/a`], ['documents', `pdfs/${U}/a`], ['documents', `scans/${U}/a`], ['audio', `tts/${U}/a`], ['audio', `podcasts/${U}/a`],
    ['notetaker-files', `${U}/recordings/a`], ['notetaker-files', `${U}/pdfs/a`], ['notetaker-files', `infographics/${U}/n/a`], ['notetaker-files', `meetings/${U}/m/a`]]) {
    assert.equal(owner(b, p), U, `${b}/${p}`);
  }
  assert.equal(owner('audio', 'tts/shared/welcome/x.mp3'), 'shared');
  assert.equal(owner('other', `${U}/recordings/a`), null);
  assert.equal(owner('documents', `${U}/a/b`), null);
});

test('a file of another account is never signed, whatever form the link has', async () => {
  const a = admin();
  for (const v of [`${PUB}/documents/uploads/${V}/a.pdf`, `${SIGNED}/documents/uploads/${V}/a.pdf?token=x`, `storage://notetaker-files/${V}/recordings/a.m4a`,
    `storage://documents/uploads/${U}/../${V}/a.pdf`, 'storage://audio/tts/shared/welcome/x.mp3', `${PUB}/private/${U}/a/b`]) {
    assert.equal(await links.linkFor(v, U, { admin: a }), v);
  }
  assert.equal(await links.linkFor(`${PUB}/documents/uploads/${U}/a.pdf`, undefined, { admin: a }), `${PUB}/documents/uploads/${U}/a.pdf`);
  assert.equal(calls.length, 0);
});

test('a link is reused until half its life is gone, then made again', async () => {
  const a = admin(); const v = `${PUB}/audio/tts/${U}/a.mp3`; const t0 = 1_800_000_000_000; const H = 3600_000;
  const first = await links.linkFor(v, U, { admin: a, now: t0 });
  assert.match(first, /\/object\/sign\/audio\/tts\/.*token=/);
  assert.equal(calls[0].ttl, 86400);
  assert.equal(await links.linkFor(`storage://audio/tts/${U}/a.mp3`, U, { admin: a, now: t0 + 12 * H }), first);
  assert.equal(calls.length, 1);
  assert.notEqual(await links.linkFor(v, U, { admin: a, now: t0 + 12 * H + 1 }), first);
  assert.equal(calls.length, 2);
});

test('the lifetime can be set, within one hour to seven days', () => {
  for (const [v, want] of [['7200', 7200], ['5', 3600], ['99999999', 604800], ['abc', 86400], ['', 86400]]) {
    process.env.FILE_LINK_TTL_SECONDS = v; assert.equal(links.ttlSeconds(), want, v);
  }
});

test('a long list needs one call per bucket and 100 files', async () => {
  const files = [...Array.from({ length: 130 }, (_, i) => ({ bucket: 'documents', path: `pdfs/${U}/${i}.pdf` })), { bucket: 'audio', path: `tts/${U}/a.mp3` }, { bucket: 'audio', path: `tts/${U}/a.mp3` }];
  const out = await links.signFiles(files, { admin: admin() });
  assert.equal(out.size, 131);
  assert.deepEqual(calls.map((c) => [c.bucket, c.paths.length]), [['documents', 100], ['documents', 30], ['audio', 1]]);
});

test('missing file, storage error and no answer: the public link goes out, nothing throws', async (t) => {
  const p = `uploads/${U}/gone.pdf`; const ref = `storage://documents/${p}`; const pub = `${PUB}/documents/${p}`;
  assert.equal(await links.linkFor(ref, U, { admin: admin({ missing: [p] }) }), pub);
  assert.equal(await links.linkFor(ref, U, { admin: admin({ fail: 'boom' }) }), pub);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waiting = links.linkFor(ref, U, { admin: admin({ hang: true }) });
  t.mock.timers.tick(3000);
  assert.equal(await waiting, pub);
});

test('switched off: rows get the permanent link, and a reference stored while it was on still opens', async () => {
  process.env.FILE_LINKS = 'public';
  const pub = `${PUB}/documents/scans/${U}/1_a.pdf`;
  assert.equal(links.storedLink('documents', `scans/${U}/1_a.pdf`), pub);
  const a = admin();
  assert.equal(await links.linkFor(`storage://documents/scans/${U}/1_a.pdf`, U, { admin: a }), pub);
  assert.equal(await links.linkFor(pub, U, { admin: a }), pub);
  assert.equal(links.toStored(`${SIGNED}/documents/scans/${U}/1_a.pdf?token=x`), pub);
  assert.equal(calls.length, 0);
});

test('the answer is copied, not changed in place, and the rest of it is left alone', async () => {
  const date = new Date(0); const res = {}; const sent = [];
  res.json = (b) => { sent.push(b); return res; };
  const req = { userId: U };
  links.signFileLinks({ admin: admin() })(req, res, () => {});
  const body = { data: [{ source_url: `${PUB}/documents/pdfs/${U}/a.pdf`, at: date, other: null }, { source_url: 'https://youtu.be/x' }] };
  const before = JSON.stringify(body);
  res.json(body);
  await new Promise((r) => setImmediate(r));
  assert.equal(JSON.stringify(body), before);
  assert.match(sent[0].data[0].source_url, /object\/sign/);
  assert.equal(sent[0].data[0].at, date);
  assert.equal(sent[0].data[1], body.data[1]);
  const plain = { ok: true };
  res.json(plain);
  assert.equal(sent[1], plain); // no link: sent at once, the same object
});

test('no other source file makes or reads a public storage link', () => {
  const root = path.join(__dirname, '..', 'src');
  const bad = fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.js') && !/services[\\/](fileLinks|noteFileCleanup)\.js$/.test(f))
    .filter((f) => /getPublicUrl|createSignedUrls?\(|object\/(public|sign)/.test(fs.readFileSync(path.join(root, f), 'utf8')));
  assert.deepEqual(bad, []);
});

test('the server mounts the link signing before its routes', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  assert.ok(app.indexOf('signFileLinks()') > 0 && app.indexOf('signFileLinks()') < app.indexOf("app.use('/api/notes'"));
});
