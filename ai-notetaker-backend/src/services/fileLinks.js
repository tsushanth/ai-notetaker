/**
 * Links to stored files: the only place that builds, reads or signs them. Plan and switch-over: docs/private-files-plan.md.
 *
 * FILE_LINKS=public (default)  rows and answers carry the permanent public link, exactly as before this file existed.
 * FILE_LINKS=signed            new rows hold a reference (storage://<bucket>/<path>) and every answer carries a link that
 *                              expires, made from that reference or from the public link an older row holds.
 *
 * Routes do not call this. signFileLinks() wraps res.json, finds strings that are a link to our own storage and replaces them,
 * so a new route cannot forget it. (A redirect is not JSON: use linkFor.)
 *
 * The service role may sign anything, and source_url is text the client can set, so a link is signed only when the PATH
 * belongs to the signed-in account (ownerOf). Anything else is passed on untouched.
 *
 * If signing fails, the answer carries the public link: it works while the buckets are public and is dead once they are
 * private, and the failure is reported. An answer is never held back or failed because of a link.
 */
const { logger } = require('../utils/logger');
const { isCleanPath } = require('./noteFileCleanup');

const REF = 'storage://';
const DEFAULT_TTL_S = 24 * 3600;
const SIGN_TIMEOUT_MS = 3000;
const BATCH = 100;
const MAX_CACHED = 5000;

const baseUrl = () => String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const filesBucket = () => process.env.SUPABASE_STORAGE_BUCKET || 'notetaker-files';
const signing = () => process.env.FILE_LINKS === 'signed';
const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

/** Lifetime in seconds: one hour to seven days. */
function ttlSeconds() {
  const n = parseInt(process.env.FILE_LINK_TTL_SECONDS, 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 3600), 7 * 24 * 3600) : DEFAULT_TTL_S;
}

const publicLink = (bucket, path) => `${baseUrl()}/storage/v1/object/public/${bucket}/${encodePath(path)}`;

/** What a database row stores for a file. */
const storedLink = (bucket, path) => (signing() ? `${REF}${bucket}/${encodePath(path)}` : publicLink(bucket, path));

/** { bucket, path } of a reference, a public link or an (even expired) signed link to OUR storage; null for anything else. */
function parseLink(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  let rest = null;
  if (value.startsWith(REF)) rest = value.slice(REF.length);
  else if (baseUrl()) {
    for (const kind of ['public', 'sign']) {
      const prefix = `${baseUrl()}/storage/v1/object/${kind}/`;
      if (value.startsWith(prefix)) rest = value.slice(prefix.length);
    }
  }
  const m = rest && /^([^/?#]+)\/([^?#]+)/.exec(rest);
  if (!m) return null;
  let path;
  try { path = decodeURIComponent(m[2]); } catch { return null; }
  return isCleanPath(path) ? { bucket: m[1], path } : null;
}

/** The account a stored file belongs to, read from its path, or null for a path the server does not write for a user. */
function ownerOf({ bucket, path }) {
  const seg = path.split('/');
  if (seg.length < 3) return null;
  if (bucket === 'documents') return ['uploads', 'pdfs', 'scans'].includes(seg[0]) ? seg[1] : null;
  if (bucket === 'audio') return ['tts', 'podcasts'].includes(seg[0]) ? seg[1] : null;
  if (bucket === filesBucket()) return ['infographics', 'meetings'].includes(seg[0]) ? seg[1] : seg[0];
  return null;
}

const ownedBy = (file, userId) => Boolean(userId) && String(ownerOf(file)).toLowerCase() === String(userId).toLowerCase();

/** A link that is about to be stored. One that points at our storage (a client can send one back) becomes the stored form. */
function toStored(value) {
  const file = parseLink(value);
  return file ? storedLink(file.bucket, file.path) : value;
}

const cache = new Map(); // "<bucket>/<path>" -> { url, expiresAt }

function count(reason, n = 1) {
  try { for (let i = 0; i < n; i++) require('./signals').count('file_link_unsigned', [reason]); } catch { /* never breaks an answer */ }
}

async function signBatch(admin, bucket, paths, ttl) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), SIGN_TIMEOUT_MS); });
  try {
    const { data, error } = await Promise.race([admin.storage.from(bucket).createSignedUrls(paths, ttl), late]);
    if (error) throw error;
    return data || [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Signed links for files already checked to belong to the caller. Returns Map("<bucket>/<path>" -> url); a file that is
 * missing or could not be signed is left out. A link is reused until half its life is gone: lists stay cheap, and players
 * and image caches, which go by the address, are not made to load the file again.
 */
async function signFiles(files, { admin = require('../config/supabase').supabaseAdmin, now = Date.now() } = {}) {
  const ttl = ttlSeconds();
  const out = new Map();
  const todo = new Map();
  for (const { bucket, path } of files) {
    const key = `${bucket}/${path}`;
    const hit = cache.get(key);
    if (hit && hit.expiresAt - now >= (ttl * 1000) / 2) out.set(key, hit.url);
    else (todo.get(bucket) || todo.set(bucket, new Set()).get(bucket)).add(path);
  }
  const batches = [];
  for (const [bucket, set] of todo) {
    const paths = [...set];
    for (let i = 0; i < paths.length; i += BATCH) batches.push([bucket, paths.slice(i, i + BATCH)]);
  }
  await Promise.all(batches.map(async ([bucket, paths]) => {
    try {
      const rows = await signBatch(admin, bucket, paths, ttl);
      for (const path of paths) {
        const row = rows.find((r) => r.path === path);
        if (!row?.signedUrl || row.error) { count('missing'); continue; }
        const key = `${bucket}/${path}`;
        if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value);
        cache.delete(key);
        cache.set(key, { url: row.signedUrl, expiresAt: now + ttl * 1000 });
        out.set(key, row.signedUrl);
      }
    } catch (error) {
      count('sign_failed', paths.length);
      logger.error('File links could not be signed', { bucket, files: paths.length, error: error.message });
      try { require('../utils/failureReporter').reportCounted('file_links', 'File links could not be signed', { bucket }); } catch { /* same */ }
    }
  }));
  return out;
}

/** Replaces every string that `swap` maps to another one. Copies only what changes: the caller's objects are never modified. */
function replaceStrings(node, swap) {
  if (typeof node === 'string') return swap(node);
  if (Array.isArray(node)) {
    let copy = null;
    node.forEach((v, i) => { const r = replaceStrings(v, swap); if (r !== v) (copy = copy || node.slice())[i] = r; });
    return copy || node;
  }
  if (node && typeof node === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(node))) {
    let copy = null;
    for (const k of Object.keys(node)) { const r = replaceStrings(node[k], swap); if (r !== node[k]) (copy = copy || { ...node })[k] = r; }
    return copy || node;
  }
  return node;
}

/** The links in `body` that belong to `userId`, as Map(string as found -> { bucket, path }). */
function findOwnLinks(body, userId) {
  const found = new Map();
  if (!userId) return found;
  replaceStrings(body, (s) => {
    if (found.has(s)) return s;
    const file = parseLink(s);
    if (!file) return s;
    // With signing off a public link is already right; only a reference stored while it was on needs turning back.
    if (!signing() && !s.startsWith(REF)) return s;
    if (ownedBy(file, userId)) found.set(s, file);
    else count('not_owner');
    return s;
  });
  return found;
}

async function linksFor(found, opts) {
  const signed = signing() ? await signFiles([...found.values()], opts) : new Map();
  return new Map([...found].map(([s, f]) => [s, signed.get(`${f.bucket}/${f.path}`) || publicLink(f.bucket, f.path)]));
}

/** One stored link as `userId` may open it now. A link that is not this account's comes back as it went in. */
async function linkFor(value, userId, opts) {
  const links = await linksFor(findOwnLinks(value, userId), opts);
  return links.get(value) || value;
}

/** Express middleware: every JSON answer leaves with links its signed-in user can open. Mount it before the routes. */
function signFileLinks(opts) {
  return (req, res, next) => {
    const send = res.json.bind(res);
    res.json = (body) => {
      let found;
      try { found = findOwnLinks(body, req.userId); } catch (error) { logger.error('File link scan failed', { error: error.message }); }
      if (!found?.size) return send(body);
      linksFor(found, opts)
        .then((links) => send(replaceStrings(body, (s) => links.get(s) || s)))
        .catch(next);
      return res;
    };
    next();
  };
}

const _resetForTests = () => cache.clear();

module.exports = { publicLink, storedLink, toStored, parseLink, ownerOf, linkFor, signFiles, signFileLinks, ttlSeconds, _resetForTests };
