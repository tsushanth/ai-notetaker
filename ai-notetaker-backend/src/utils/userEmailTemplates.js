/**
 * Messages for one-off emails to existing app users, one entry per campaign name. Sent by services/userEmailCampaign.js.
 *
 * The wording of 'winback-2026-12' was approved by the owner sentence by sentence: do not reword it here. The test
 * test/userEmailTemplates.test.js checks every sentence in both the text and the HTML version.
 *
 * Unsubscribe: UNSUBSCRIBE_TAG is replaced by SendGrid with that recipient's unsubscribe address (subscription tracking,
 * tracking_settings.subscription_tracking.substitution_tag in the v3 Mail Send API). SendGrid then also adds the
 * List-Unsubscribe header and stops later mail to anyone who used the link.
 */
const { getWebAppUrl } = require('./webAppUrl');

const UNSUBSCRIBE_TAG = '[unsubscribe_url]';

const DEFAULT_FROM_EMAIL = 'hello@scribeai.online';
const DEFAULT_FROM_NAME = 'Sushanth from Scribe AI';
const DEFAULT_REPLY_TO = 'support@scribeai.online';

const trimmed = (v) => String(v || '').trim();
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const isHttpsUrl = (s) => { try { return new URL(s).protocol === 'https:'; } catch { return false; } };

/** From and Reply-To for every user email. Env: USER_EMAIL_FROM_EMAIL, USER_EMAIL_FROM_NAME, USER_EMAIL_REPLY_TO. */
function sender(env = process.env) {
  return {
    from: { email: trimmed(env.USER_EMAIL_FROM_EMAIL) || DEFAULT_FROM_EMAIL, name: trimmed(env.USER_EMAIL_FROM_NAME) || DEFAULT_FROM_NAME },
    replyTo: trimmed(env.USER_EMAIL_REPLY_TO) || DEFAULT_REPLY_TO,
  };
}

const WINBACK = {
  subject: 'ScribeAI is free now',
  greeting: 'Hi,',
  intro: 'You tried ScribeAI a while ago. Two things have changed since then.',
  freeLead: 'It is free.',
  freeBody: 'Recording, transcripts, summaries, quizzes, flashcards and chat with your notes no longer need a subscription. A daily limit applies.',
  youtubeLead: 'YouTube videos become notes.',
  youtubeBody: 'Paste a link and you get the video as organised notes, ready to summarise or turn into a quiz. There is also a Chrome extension that does it from the YouTube page.',
  stillThere: 'Your account and your notes are still there.',
  openLabel: 'Open ScribeAI',
  premium: 'Premium adds the meeting bot, podcasts, infographics and higher daily limits.',
  premiumLabel: 'See Premium',
  signature: 'Sushanth, ScribeAI',
  reason: 'You are getting this because you created a ScribeAI account.',
  unsubscribeLabel: 'Unsubscribe',
};

const DEFAULT_PREMIUM_URL = 'https://scribeai.online/upgrade?plan=yearly&src=winback-email';

/** Where the two links go. The signed-in app lives at /notes on the web app's address (a signed-out visitor is sent to sign in). */
function winbackLinks(env = process.env) {
  const openUrl = `${getWebAppUrl(env)}/notes?src=winback-email`;
  const configured = trimmed(env.WINBACK_PREMIUM_URL);
  if (configured.toLowerCase() === 'none') return { openUrl, premiumUrl: null };
  // Anything that is not an https address falls back to the default, so a typo cannot put a broken link in 585 emails.
  return { openUrl, premiumUrl: configured && isHttpsUrl(configured) ? configured : DEFAULT_PREMIUM_URL };
}

function winbackText(env) {
  const t = WINBACK;
  const { openUrl, premiumUrl } = winbackLinks(env);
  const parts = [
    t.greeting,
    t.intro,
    `${t.freeLead} ${t.freeBody}`,
    `${t.youtubeLead} ${t.youtubeBody}`,
    t.stillThere,
    `${t.openLabel}: ${openUrl}`,
  ];
  if (premiumUrl) parts.push(`${t.premium} ${t.premiumLabel}: ${premiumUrl}`);
  parts.push(t.signature, `${t.reason} ${t.unsubscribeLabel}: ${UNSUBSCRIBE_TAG}`);
  return parts.join('\n\n') + '\n';
}

function winbackHtml(env) {
  const t = WINBACK;
  const { openUrl, premiumUrl } = winbackLinks(env);
  const font = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
  const p = 'margin:0 0 16px 0;';
  const button = 'display:inline-block;padding:11px 20px;background-color:#4f46e5;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;';
  const premium = premiumUrl
    ? `\n    <p style="${p}">${escapeHtml(t.premium)} <a href="${escapeHtml(premiumUrl)}" style="color:#4f46e5;">${escapeHtml(t.premiumLabel)}</a></p>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(t.subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#ffffff;">
  <div style="max-width:560px;margin:0 auto;padding:24px 20px;font-family:${font};font-size:16px;line-height:1.55;color:#1f2937;">
    <p style="${p}">${escapeHtml(t.greeting)}</p>
    <p style="${p}">${escapeHtml(t.intro)}</p>
    <p style="${p}"><strong>${escapeHtml(t.freeLead)}</strong> ${escapeHtml(t.freeBody)}</p>
    <p style="${p}"><strong>${escapeHtml(t.youtubeLead)}</strong> ${escapeHtml(t.youtubeBody)}</p>
    <p style="${p}">${escapeHtml(t.stillThere)}</p>
    <p style="margin:0 0 24px 0;"><a href="${escapeHtml(openUrl)}" style="${button}">${escapeHtml(t.openLabel)}</a></p>${premium}
    <p style="${p}">${escapeHtml(t.signature)}</p>
    <p style="margin:24px 0 0 0;font-size:13px;line-height:1.5;color:#6b7280;">${escapeHtml(t.reason)} <a href="${UNSUBSCRIBE_TAG}" style="color:#6b7280;">${escapeHtml(t.unsubscribeLabel)}</a></p>
  </div>
</body>
</html>
`;
}

const TEMPLATES = {
  'winback-2026-12': (env = process.env) => ({ subject: WINBACK.subject, text: winbackText(env), html: winbackHtml(env) }),
};

/** { subject, text, html } for a campaign, or null when there is no such campaign. */
function buildMessage(campaign, env = process.env) {
  const build = Object.prototype.hasOwnProperty.call(TEMPLATES, campaign) ? TEMPLATES[campaign] : null;
  return build ? build(env) : null;
}

const hasTemplate = (campaign) => Object.prototype.hasOwnProperty.call(TEMPLATES, campaign);

module.exports = { buildMessage, hasTemplate, sender, winbackLinks, UNSUBSCRIBE_TAG, WINBACK, DEFAULT_PREMIUM_URL };
