/**
 * Connecting a Google Drive: the on/off switch, the texts people see, and the signed `state` of the Google round trip.
 *
 * GOOGLE_DRIVE_CONNECT_ENABLED (fly.toml) may be "true" only while this holds in the Google Cloud project that owns
 * GOOGLE_CLIENT_ID; otherwise Google refuses every connect attempt with redirect_uri_mismatch:
 *   1. The OAuth client lists the redirect address https://ai-notetaker-backend.fly.dev/api/integrations/google-drive/callback
 *   2. GOOGLE_REDIRECT_URI holds exactly that address, and GOOGLE_CLIENT_SECRET belongs to the same client.
 *   3. The Google Drive API is enabled.
 *   4. The OAuth consent screen is published ("In production") and lists the scope .../auth/drive.file.
 */
const crypto = require('crypto');
const { AppError } = require('../middleware/errorHandler');

const STATE_TTL_MS = 15 * 60_000;

const isConnectEnabled = (env = process.env) => env.GOOGLE_DRIVE_CONNECT_ENABLED === 'true';

// Not a JWT on purpose: `authenticate` accepts any JWT signed with JWT_SECRET, and this value travels in an address.
const sign = (payload) => {
  if (!process.env.JWT_SECRET) throw new AppError('JWT_SECRET is not set', 500);
  return crypto.createHmac('sha256', process.env.JWT_SECRET).update(`google-drive-connect:${payload}`).digest('base64url');
};

/** The account that asked to connect. Signed, so nobody can attach their own Drive to someone else's account. */
function createState(userId, now = Date.now()) {
  const payload = `${userId}.${now + STATE_TTL_MS}`;
  return `${payload}.${sign(payload)}`;
}

/** The account id, or null when the value was altered, made up or is too old. */
function readState(state, now = Date.now()) {
  const parts = typeof state === 'string' ? state.split('.') : [];
  if (parts.length !== 3) return null;
  const [userId, expires, signature] = parts;
  const expected = Buffer.from(sign(`${userId}.${expires}`));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  return Number(expires) > now ? userId : null;
}

// 400 on purpose: the released Android and iOS apps show the server's text for a 400 only.
const driveError = (code, message) => Object.assign(new AppError(message, 400), { publicCode: code });

const unavailableError = () => driveError('GOOGLE_DRIVE_UNAVAILABLE',
  'Saving to Google Drive is not available yet. Export the note as PDF or Word and save that file to Drive instead.');

const notConnectedError = () => (isConnectEnabled()
  ? driveError('GOOGLE_DRIVE_NOT_CONNECTED', 'Google Drive is not connected. Sign in at scribeai.online/settings with this account, connect Google Drive there, then try again.')
  : unavailableError());

const reconnectError = () => (isConnectEnabled()
  ? driveError('GOOGLE_DRIVE_RECONNECT', 'Google Drive needs to be connected again. Sign in at scribeai.online/settings with this account, reconnect Google Drive, then try again.')
  : unavailableError());

module.exports = { isConnectEnabled, createState, readState, unavailableError, notConnectedError, reconnectError, STATE_TTL_MS };
