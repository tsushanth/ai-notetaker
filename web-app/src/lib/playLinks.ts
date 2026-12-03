// Every Google Play link on this site goes through playUrl(), so each install can be traced to the placement that sent it.
// Convention (same on all our sites): referrer = utm_source=<app>_web & utm_medium=web & utm_campaign=<placement>, URL-encoded.
// Do not put these links behind a redirect or shortener: it can drop the referrer. Do not add &listing= (not documented to
// work together with &referrer=).
export const PLAY_PACKAGE = 'com.kreativekoala.scribeai';
export const PLAY_UTM_SOURCE = 'scribeai_web';

export type PlayPlacement = 'hero' | 'footer' | 'nav' | 'creators' | 'checkout_success' | 'llms';

export function playUrl(placement: PlayPlacement): string {
  const referrer = `utm_source=${PLAY_UTM_SOURCE}&utm_medium=web&utm_campaign=${placement}`;
  return `https://play.google.com/store/apps/details?id=${PLAY_PACKAGE}&referrer=${encodeURIComponent(referrer)}`;
}

/**
 * A Play link with its own tags, for a landing page that is measured as one campaign (owner-chosen values, so the Play Console acquisition
 * report and any install-referrer reader can tell that page apart). Same mechanism as playUrl(): the tags travel in &referrer=, URL-encoded,
 * on the direct Play URL (no redirect, no shortener).
 */
export interface PlayCampaign {
  source: string;
  medium: string;
  campaign: string;
}

export function playUrlWithCampaign({ source, medium, campaign }: PlayCampaign): string {
  const referrer = `utm_source=${source}&utm_medium=${medium}&utm_campaign=${campaign}`;
  return `https://play.google.com/store/apps/details?id=${PLAY_PACKAGE}&referrer=${encodeURIComponent(referrer)}`;
}

/** The FlashTube-alternative page (/flashtube-alternative). */
export const FLASHTUBE_ALT_CAMPAIGN: PlayCampaign = { source: 'web', medium: 'alt-page', campaign: 'flashtube-alt' };
