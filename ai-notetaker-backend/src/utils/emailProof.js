/**
 * Does this request prove that the person controls the account's email address?
 *
 * Email + password sign-up confirms the address without checking it (routes/auth.js, and the mobile apps sign up with
 * Supabase directly), so "the account's email equals X" is NOT proof on its own. Anything that hands out something
 * belonging to an address (the creator record: free Premium, earnings, payout onboarding) must ask here first.
 *
 * Proven:
 *   - Google through POST /api/auth/google: our own token carries the top-level claim email_proof = 'google'.
 *   - Google / Apple in the mobile apps (Supabase session, amr "oauth") when the account has a Google/Apple identity
 *     with this same address.
 *   - A Supabase session opened from an emailed code or link (amr "otp", "recovery", "magiclink", ...).
 *   - Email + password, once the password has been set through the emailed reset link: the account then carries
 *     app_metadata.email_proven_at (written by POST /api/auth/password/update) and POST /api/auth/login copies it into
 *     its token as email_proof = 'recovery'. Setting the password that way also ends any password somebody else chose.
 * Not proven: a plain email + password session, an anonymous session, anything unknown.
 *
 * Only top-level token claims and app_metadata are read: user_metadata can be edited by the user.
 */
const PROVEN_CLAIMS = new Set(['google', 'apple', 'recovery']);
// Supabase "amr" methods that can only be reached through the mailbox.
const EMAILED_METHODS = new Set(['otp', 'recovery', 'magiclink', 'invite', 'email/signup']);
const EMAIL_PROVEN_KEY = 'email_proven_at';

/** Payload of a JWT, unverified: only for tokens that Supabase (or jwt.verify) has already accepted. */
function tokenPayload(token) {
  try {
    const part = String(token).split('.')[1];
    const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return payload && typeof payload === 'object' ? payload : {};
  } catch {
    return {};
  }
}

/** The "amr" methods of a Supabase access token, e.g. ['password'] or ['oauth']. */
function amrMethods(token) {
  const amr = tokenPayload(token).amr;
  if (!Array.isArray(amr)) return [];
  return amr.map((m) => (typeof m === 'string' ? m : m && m.method)).filter((m) => typeof m === 'string');
}

/** True when the token came from an emailed code or link. */
const openedFromEmail = (token) => amrMethods(token).some((m) => EMAILED_METHODS.has(m));

function oauthIdentityMatches(user) {
  const email = String(user.email || '').trim().toLowerCase();
  if (!email) return false;
  return (user.identities || []).some((i) => {
    if (!i || i.provider === 'email' || i.provider === 'phone') return false;
    const data = i.identity_data || {};
    return String(data.email || '').trim().toLowerCase() === email && data.email_verified !== false;
  });
}

/**
 * The proof for an authenticated request, or null: 'google' | 'apple' | 'oauth' | 'emailed' | 'recovery'.
 * Reads req.authMethod, req.user and req.token as set by middleware/auth.js.
 */
function emailProof(req) {
  const user = req && req.user;
  if (!user) return null;

  if (req.authMethod === 'custom_jwt') {
    return PROVEN_CLAIMS.has(user.email_proof) ? user.email_proof : null;
  }
  if (req.authMethod !== 'supabase') return null;
  if (user.is_anonymous) return null;

  const methods = amrMethods(req.token);
  // A phone number can also sign in with a code, which says nothing about the email address.
  if (!user.phone && methods.some((m) => EMAILED_METHODS.has(m))) return 'emailed';
  if (methods.includes('oauth') && oauthIdentityMatches(user)) return 'oauth';
  if (user.app_metadata && user.app_metadata[EMAIL_PROVEN_KEY]) return 'recovery';
  return null;
}

/**
 * The proof the creator link asks for. The check is switched OFF until sign-in emails go through Resend (owner, 2026-12-15:
 * "just disable the stricter check for now"): password reset mails are what an email + password creator needs to prove the
 * address, and they are not reliable yet. Off: an unproven sign-in still links, as before this check existed, and is logged
 * as 'not_required'. On: CREATOR_LINK_REQUIRE_PROOF=on in fly.toml.
 */
const creatorProofRequired = (env = process.env) => String(env.CREATOR_LINK_REQUIRE_PROOF || '').toLowerCase() === 'on';
function creatorLinkProof(req, env = process.env) {
  const proof = emailProof(req);
  if (proof) return proof;
  if (!req || !req.user || req.user.is_anonymous) return null;
  return creatorProofRequired(env) ? null : 'not_required';
}

module.exports = { emailProof, creatorLinkProof, creatorProofRequired, amrMethods, openedFromEmail, tokenPayload, EMAIL_PROVEN_KEY };
