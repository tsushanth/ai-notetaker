/**
 * Cloudflare Web Analytics (RUM) beacon for the public marketing pages. scribeai.online is DNS-only on Cloudflare (served by Fly), so
 * Cloudflare cannot inject it; it is rendered into the server HTML instead. Server component on purpose: the tag must be in the HTML
 * the server sends, not added by client code.
 *
 * Mounted only by the marketing layout and the homepage. Never on signed-in app pages (PostHog runs there), admin, token pages
 * (/shared, /learn, /reset-password) or the sign-in pages. `"spa": false` stops the beacon from following client-side navigation, so a
 * visitor who goes from the homepage into the app (or onto a /learn/<session> link) does not send those paths to Cloudflare.
 * Adds to Gaugemint and PostHog; replaces neither. No CSP is sent (next.config.ts), so nothing to allow.
 */
export const CLOUDFLARE_BEACON_TOKEN = '09e0c6f6f78945c79e7be33d635d5538'; // public beacon token, ships in page HTML. gitleaks:allow

export default function CloudflareBeacon() {
  return (
    <script
      defer
      src="https://static.cloudflareinsights.com/beacon.min.js"
      data-cf-beacon={JSON.stringify({ token: CLOUDFLARE_BEACON_TOKEN, spa: false })}
    />
  );
}
