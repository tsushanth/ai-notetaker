// When the backend says "this needs Pro", show the upgrade prompt instead of a generic error. Pure, no React.
//
// Two answers carry details.upgradeRequired === true:
//  - HTTP 403 SUBSCRIPTION_REQUIRED: a free user opened a Pro feature (podcast, infographic, meeting bot).
//  - HTTP 429 DAILY_LIMIT_REACHED with reason "daily_allowance_reached": a free user has used today's free allowance
//    (new sources or AI actions; backend FREE_DAILY_ALLOWANCE). The server text already says what was used and when it resets.
// A 429 WITHOUT that flag (a paying user at the higher limit, or an abuse limit) is plain information: never an upgrade prompt.
import { ApiError } from './api.ts';

export const UPGRADE_PATH = '/subscription';

export interface UpgradeOffer {
  kind: 'allowance' | 'pro_feature';
  title: string;
  message: string;
  /** What ran out or what is Pro-only, as the backend names it (for example "upload", "ai_generations", "podcast"). */
  feature: string | null;
}

const ALLOWANCE_FALLBACK = "You have used today's free allowance. Upgrade to Pro for more, or come back tomorrow.";
const PRO_FALLBACK = 'This feature is part of ScribeAI Pro.';

/** The upgrade prompt to show for a failed call, or null when the failure is not an upgrade moment. */
export function upgradeOffer(err: unknown): UpgradeOffer | null {
  if (!(err instanceof ApiError)) return null;
  if (err.details?.upgradeRequired !== true) return null;
  const feature = typeof err.details.feature === 'string' ? err.details.feature : null;
  const text = err.message.trim();
  if (err.status === 429) {
    return { kind: 'allowance', title: "You've used today's free allowance", message: text || ALLOWANCE_FALLBACK, feature };
  }
  if (err.status === 403 || err.status === 402) {
    return { kind: 'pro_feature', title: 'This is a Pro feature', message: text || PRO_FALLBACK, feature };
  }
  return null;
}
