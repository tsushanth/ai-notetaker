// Reads a YouTube video link that arrives in the address bar (for example from the browser extension: /notes/new/youtube?url=...).
// Pure functions, no imports, so they can be tested on their own.
//
// Rules: only a link to ONE video is accepted (watch, youtu.be, shorts, live, embed, v), on youtube.com (www, m, music),
// youtube-nocookie.com or youtu.be. Anything else returns null. The result is always the canonical form
// https://www.youtube.com/watch?v=<id> with an optional &t=<time>; every other parameter (list, si, feature, utm_*) is dropped.
// This is the same set of links the Android share target accepts (utils/YouTubeLink.kt).

const ID_RE = /^[A-Za-z0-9_-]{11}$/;
const T_RE = /^(?:\d{1,6}s?|(?:\d{1,3}h)?(?:\d{1,3}m)?(?:\d{1,3}s)?)$/;
const HOSTS = new Set([
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
  'youtube-nocookie.com', 'www.youtube-nocookie.com',
  'youtu.be', 'www.youtu.be',
]);
const MAX_LENGTH = 400;

function cleanTime(raw: string | null): string | null {
  if (!raw || raw === '0' || raw === '0s') return null;
  return raw.length > 0 && raw.length <= 12 && T_RE.test(raw) ? raw : null;
}

/** The canonical link for the one video in `raw`, or null when `raw` is not a link to a single YouTube video. */
export function parseYoutubeDeepLink(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text || text.length > MAX_LENGTH || /[\u0000-\u001f\u007f]/.test(text)) return null;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!HOSTS.has(host)) return null;

  let id: string | null = null;
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    id = u.pathname.split('/')[1] ?? null;
  } else if (u.pathname === '/watch' || u.pathname === '/watch/') {
    id = u.searchParams.get('v');
  } else {
    const m = /^\/(?:shorts|live|embed|v)\/([^/?#]+)/.exec(u.pathname);
    id = m ? m[1] : null;
  }
  if (!id || !ID_RE.test(id)) return null;

  const t = cleanTime(u.searchParams.get('t'));
  return `https://www.youtube.com/watch?v=${id}${t ? `&t=${t}` : ''}`;
}

/**
 * The video link inside pasted text, in the canonical form, or null. A paste can be a bare link, a link with spaces around it, or
 * the YouTube share text ("Title https://youtu.be/ID"); the first piece of the text that is a link to one video wins.
 * Only ASCII belongs to a link, so a full stop or space from another script after it is dropped.
 */
export function findYoutubeVideoLink(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const whole = parseYoutubeDeepLink(raw);
  if (whole) return whole;
  for (const piece of raw.split(/[\s ​-‍⁠﻿]+/)) {
    const token = piece
      .replace(/^[<(\[{"']+/, '')
      .replace(/[^\x21-\x7e][\s\S]*$/, '')
      .replace(/[.,;:!?)\]}>"']+$/, '');
    if (!token) continue;
    const link = parseYoutubeDeepLink(token);
    if (link) return link;
  }
  return null;
}
