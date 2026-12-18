/**
 * Pub/Sub push requests carry a Google-signed OIDC token ("Authorization: Bearer <jwt>") for the push subscription's
 * service account. Accept a request only when the token is valid for our audience and was issued to that account.
 *
 *   PLAY_RTDN_AUDIENCE                the push subscription's --push-auth-token-audience (the endpoint URL)
 *   PLAY_RTDN_PUSH_SERVICE_ACCOUNT    the push subscription's --push-auth-service-account
 *
 * Both unset: closed (503). Both are public values (fly.toml [env]), not secrets: the signature is what proves the sender.
 */
const { OAuth2Client } = require('google-auth-library');

let client = null;
const defaultVerify = (opts) => (client = client || new OAuth2Client()).verifyIdToken(opts);

async function verifyPushRequest(authorization, { env = process.env, verify = defaultVerify } = {}) {
  const audience = env.PLAY_RTDN_AUDIENCE;
  const email = env.PLAY_RTDN_PUSH_SERVICE_ACCOUNT;
  if (!audience || !email) return { ok: false, status: 503, code: 'NOT_CONFIGURED' };
  const m = /^Bearer (\S+)$/.exec(String(authorization || ''));
  if (!m) return { ok: false, status: 401, code: 'MISSING_TOKEN' };
  let payload;
  try {
    payload = (await verify({ idToken: m[1], audience })).getPayload();
  } catch {
    return { ok: false, status: 401, code: 'BAD_TOKEN' };
  }
  if (!payload || payload.email !== email || payload.email_verified !== true) return { ok: false, status: 403, code: 'WRONG_SENDER' };
  return { ok: true };
}

module.exports = { verifyPushRequest };
