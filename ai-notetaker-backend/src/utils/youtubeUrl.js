/**
 * Finds the YouTube video in whatever an app sent as `url` and turns it into one plain link:
 * https://www.youtube.com/watch?v=<11-character id>.
 *
 * Older Android releases (58.33/58.34, still in use) send the text that was typed or pasted as it is, for example
 * "Video title https://youtu.be/<id>?si=..." or "youtube.com/watch?v=<id>" without https://. Joi's uri() check refused
 * those with a bare 400 (11 refusals for 4 people, 2026-12-06..15). Newer apps already send a clean link; it stays the
 * same video after this.
 *
 * Accepted: watch?v= (any parameter order, also playlist links that carry v=), youtu.be/, shorts/, live/, embed/, v/, e/
 * on youtube.com (any subdomain: www, m, music, gaming) and youtube-nocookie.com, with or without https://, inside
 * share text, HTML-escaped (&amp;), and wrapped in a Google redirect or a YouTube attribution_link (URL-encoded).
 * Not videos (null): channel, playlist-only, search, home page. A bare 11-character id is not accepted (an ordinary
 * 11-letter word looks the same).
 */
const ID = '[A-Za-z0-9_-]{11}';
const HOST = '(?:[a-z0-9-]+\\.)*(?:youtube\\.com|youtube-nocookie\\.com)';
const END = '(?![A-Za-z0-9_-])';

const PATTERNS = [
  new RegExp(`(?:^|[^A-Za-z0-9.-])(?:https?://)?(?:www\\.)?youtu\\.be/(${ID})${END}`, 'i'),
  new RegExp(`(?:^|[^A-Za-z0-9.-])(?:https?://)?${HOST}/watch/?\\?(?:[^#\\s]*?&)?v=(${ID})${END}`, 'i'),
  new RegExp(`(?:^|[^A-Za-z0-9.-])(?:https?://)?${HOST}/(?:shorts|live|embed|v|e)/(${ID})${END}`, 'i'),
];

function idIn(text) {
  for (const p of PATTERNS) {
    const m = p.exec(text);
    if (m) return m[1];
  }
  return null;
}

function safeDecode(text) {
  try { return decodeURIComponent(text); } catch { return text.replace(/%3A/gi, ':').replace(/%2F/gi, '/').replace(/%3F/gi, '?').replace(/%3D/gi, '=').replace(/%26/gi, '&'); }
}

/** The 11-character video id in [text], or null. */
function findYouTubeVideoId(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const plain = text.replace(/&amp;/gi, '&');
  // attribution_link?u=/watch%3Fv%3D<id> keeps the path without a host.
  const attribution = /youtube\.com\/attribution_link\?(?:[^#\s]*&)?u=([^&#\s]+)/i.exec(plain);
  if (attribution) {
    const inner = /\/watch\?(?:[^#\s]*&)?v=([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/i.exec(safeDecode(attribution[1]));
    if (inner) return inner[1];
  }
  return idIn(plain) || (/%2F|%3F|%3D/i.test(plain) ? idIn(safeDecode(plain)) : null);
}

/** https://www.youtube.com/watch?v=<id> for the video in [text], or null when there is no video link in it. */
function normalizeYouTubeVideoUrl(text) {
  const id = findYouTubeVideoId(text);
  return id ? `https://www.youtube.com/watch?v=${id}` : null;
}

module.exports = { findYouTubeVideoId, normalizeYouTubeVideoUrl };
