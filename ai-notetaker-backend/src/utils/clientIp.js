'use strict';
/**
 * The address of the person making a request, for per-address limits.
 *
 * On Fly the proxy sets `Fly-Client-IP` and overwrites anything the caller sent. `X-Forwarded-For` is NOT used: this app runs with
 * `trust proxy` on, so the header (and req.ip) can be written by the caller. Outside Fly (tests, local) req.ip is used.
 * IPv6 callers count per /64 (one household or one rented prefix is one caller); IPv4-mapped IPv6 is plain IPv4.
 */
const crypto = require('crypto');

const V4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** "2001:db8:1:2:3:4:5:6" -> "2001:db8:1:2::/64"; IPv4 and unknown values come back as they are (lower case, trimmed). */
function normalizeIp(raw) {
  let ip = String(raw ?? '').trim().toLowerCase();
  if (!ip) return 'unknown';
  if (ip.startsWith('::ffff:') && V4.test(ip.slice(7))) return ip.slice(7);
  if (V4.test(ip)) return ip;
  if (!ip.includes(':')) return ip.slice(0, 64);
  ip = ip.replace(/%.*$/, '');
  let head = ip; let tail = '';
  if (ip.includes('::')) { const [h, t] = ip.split('::'); head = h; tail = t ?? ''; }
  const h = head ? head.split(':') : []; const t = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return ip.slice(0, 64);
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** The address to limit on. `env` is injectable for tests. */
function clientIp(req, env = process.env) {
  if (env.FLY_APP_NAME) {
    const fly = req?.headers?.['fly-client-ip'];
    if (typeof fly === 'string' && fly.trim()) return normalizeIp(fly);
  }
  return normalizeIp(req?.ip || req?.socket?.remoteAddress);
}

/** Short stable label safe to store or log (never the address itself). */
const ipLabel = (ip) => crypto.createHash('sha256').update(`scribe-ip:${ip}`).digest('hex').slice(0, 16);

module.exports = { normalizeIp, clientIp, ipLabel };
