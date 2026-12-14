// The public /upgrade page: link parameters, the plans it shows and where its buttons go.
// Pure functions, no React, so they can be tested with `node --test`.
//
// The link an email carries is /upgrade?plan=yearly&src=winback-email
//   plan  'yearly' | 'monthly'  preselects that plan (anything else: yearly)
//   src   a tag for where the visitor came from, recorded with the visit, the checkout start and the finished checkout
// `checkout=1` is added only by this page, for the trip through sign-in: it means "the person already pressed the plan
// button", so the page opens Stripe checkout as soon as they are back and signed in.

export type PlanKey = 'monthly' | 'yearly';

export interface ApiPrice {
  id: string;
  plan?: string | null;
  amount: number | null;
  currency: string | null;
  interval: string | null;
  trialDays?: number | null;
}

export interface UpgradePlan {
  key: PlanKey;
  name: string;
  /** "$29.99" or null when the price could not be read (the amount is then shown by Stripe before paying). */
  price: string | null;
  /** "/year" or "/month" */
  period: string;
  trialDays: number | null;
}

const SOURCE_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/; // same shape the backend accepts (cleanSource in utils/stripeCheckout.js)

export function parsePlan(raw: string | null | undefined): PlanKey | null {
  return raw === 'yearly' || raw === 'monthly' ? raw : null;
}

/** The source tag of a link, lower-cased, or null when it is missing or not a safe tag. */
export function cleanSource(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  return SOURCE_RE.test(s) ? s : null;
}

export interface UpgradeLink {
  plan: PlanKey | null;
  source: string | null;
  /** The person pressed a plan button before signing in. */
  checkout: boolean;
  cancelled: boolean;
}

export function parseUpgradeLink(search: string): UpgradeLink {
  let q: URLSearchParams;
  try {
    q = new URLSearchParams(search);
  } catch {
    q = new URLSearchParams();
  }
  const plan = parsePlan(q.get('plan'));
  return {
    plan,
    source: cleanSource(q.get('src')),
    checkout: q.get('checkout') === '1' && plan !== null,
    cancelled: q.get('cancelled') === 'true',
  };
}

/** /upgrade with its parameters, in a fixed order. */
export function upgradePath(opts: { plan?: PlanKey | null; source?: string | null; checkout?: boolean } = {}): string {
  const q = new URLSearchParams();
  if (opts.plan) q.set('plan', opts.plan);
  const src = cleanSource(opts.source);
  if (src) q.set('src', src);
  if (opts.checkout && opts.plan) q.set('checkout', '1');
  const s = q.toString();
  return s ? `/upgrade?${s}` : '/upgrade';
}

/** Where a signed-out visitor goes after pressing a plan button: the existing sign-in page, which returns them to checkout. */
export function signInThenCheckoutUrl(plan: PlanKey, source: string | null): string {
  return `/login?next=${encodeURIComponent(upgradePath({ plan, source, checkout: true }))}`;
}

export function formatAmount(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() }).format(amount / 100);
  } catch {
    return `${(amount / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

function planOf(p: ApiPrice): PlanKey | null {
  const named = parsePlan(p.plan ?? null);
  if (named) return named;
  if (p.interval === 'year') return 'yearly';
  if (p.interval === 'month') return 'monthly';
  return null;
}

const PLAN_NAMES: Record<PlanKey, string> = { yearly: 'Yearly', monthly: 'Monthly' };
const PLAN_PERIODS: Record<PlanKey, string> = { yearly: '/year', monthly: '/month' };

/**
 * The two plans, yearly first, with the amounts the prices endpoint returned (the same call the Settings page makes).
 * Both plans are always offered, because the backend can open checkout for either by name; a plan whose amount the
 * endpoint did not return has `price: null`, and no amount is ever written here.
 */
export function upgradePlans(prices: ApiPrice[] | null | undefined): UpgradePlan[] {
  const found = new Map<PlanKey, ApiPrice>();
  for (const p of prices || []) {
    const key = planOf(p);
    if (key && !found.has(key)) found.set(key, p);
  }
  return (['yearly', 'monthly'] as PlanKey[]).map((key) => {
    const p = found.get(key);
    const ok = !!p && typeof p.amount === 'number' && p.amount > 0 && !!p.currency;
    return {
      key,
      name: PLAN_NAMES[key],
      price: ok ? formatAmount(p!.amount as number, p!.currency as string) : null,
      period: PLAN_PERIODS[key],
      trialDays: p && typeof p.trialDays === 'number' && p.trialDays > 0 ? p.trialDays : null,
    };
  });
}

/** "$2.50/month" for a yearly amount, or null. Arithmetic on the real price only. */
export function perMonth(prices: ApiPrice[] | null | undefined): string | null {
  const y = (prices || []).find((p) => planOf(p) === 'yearly');
  if (!y || typeof y.amount !== 'number' || y.amount <= 0 || !y.currency) return null;
  return `${formatAmount(Math.round(y.amount / 12), y.currency)}/month`;
}

export interface AccessLike {
  isSubscribed?: boolean;
  platform?: string | null;
}

/** True when the account has an active subscription (from any store or the web): the page then shows no plan button. */
export function alreadySubscribed(access: AccessLike | null | undefined): boolean {
  return !!access && access.isSubscribed === true;
}

/** Where an existing subscription is managed, in the words the Settings page uses. */
export function manageHint(platform: string | null | undefined): string {
  if (platform === 'web') return 'You can manage it in Settings.';
  if (platform === 'ios') return 'Manage your subscription in the App Store where you subscribed.';
  if (platform === 'android') return 'Manage your subscription in the Play Store where you subscribed.';
  return 'Manage your subscription in the app where you subscribed.';
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
export const VISITOR_KEY = 'upgrade_visitor_id';

/** A random id kept in this browser, so repeat visits by one signed-out person can be told from different people. Never throws. */
export function visitorId(storage: StorageLike | null, random: () => string): string | null {
  try {
    if (!storage) return null;
    const existing = storage.getItem(VISITOR_KEY);
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
    const id = random().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
    if (id.length < 8) return null;
    storage.setItem(VISITOR_KEY, id);
    return id;
  } catch {
    return null;
  }
}
