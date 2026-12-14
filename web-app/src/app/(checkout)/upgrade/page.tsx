'use client';

import { useCallback, useEffect, useMemo, useRef, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuthStore } from '@/store/authStore';
import { subscriptionApi } from '@/lib/api';
import { FREE_FOR_EVERYONE, PREMIUM_PERKS } from '@/lib/freeTier';
import {
  alreadySubscribed,
  manageHint,
  parseUpgradeLink,
  perMonth,
  signInThenCheckoutUrl,
  upgradePath,
  upgradePlans,
  visitorId,
  type ApiPrice,
  type PlanKey,
} from '@/lib/upgrade';
import { reportWebFailure } from '@/components/WebFailureReporter';
import { isUnexpectedFeatureFailure } from '@/lib/reportable';

// The public plans page. A link such as /upgrade?plan=yearly&src=winback-email preselects the plan and tags the visit.
// Signed out: a plan button goes through the sign-in page and comes back straight into Stripe checkout.
// Signed in: a plan button opens Stripe checkout. Already subscribed: the page says so and shows no button.

type Access = { isSubscribed: boolean; platform?: string | null };

function Spinner() {
  return (
    <svg className="animate-spin h-4 w-4" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
    </svg>
  );
}

function UpgradeContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { token, isLoading: authLoading, isAuthenticated } = useAuthStore();
  const link = useMemo(() => parseUpgradeLink(searchParams.toString()), [searchParams]);
  const signedIn = isAuthenticated && !!token;

  const [prices, setPrices] = useState<ApiPrice[]>([]);
  const [pricesLoaded, setPricesLoaded] = useState(false);
  const [access, setAccess] = useState<Access | null>(null);
  const [accessLoaded, setAccessLoaded] = useState(false);
  const [checkingOut, setCheckingOut] = useState<PlanKey | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Prices: the same call the Settings page makes.
  useEffect(() => {
    let cancelled = false;
    subscriptionApi
      .getPrices()
      .then((r) => { if (!cancelled && r.success && Array.isArray(r.data)) setPrices(r.data); })
      .catch(() => { /* the plans are still offered; Stripe shows the amount before paying */ })
      .finally(() => { if (!cancelled) setPricesLoaded(true); });
    return () => { cancelled = true; };
  }, []);

  // Is this account subscribed already?
  useEffect(() => {
    if (authLoading) return;
    if (!signedIn || !token) {
      setAccess(null);
      setAccessLoaded(true);
      return;
    }
    let cancelled = false;
    setAccessLoaded(false);
    subscriptionApi
      .getAccess(token)
      .then((r) => { if (!cancelled && r.success) setAccess(r.data as Access); })
      .catch(() => { /* an expired session is sent to sign-in by the session watcher; otherwise the server refuses a second subscription */ })
      .finally(() => { if (!cancelled) setAccessLoaded(true); });
    return () => { cancelled = true; };
  }, [authLoading, signedIn, token]);

  // One visit, counted once, with the link's source. Not counted again on the way back from sign-in or from a cancelled checkout.
  const counted = useRef(false);
  useEffect(() => {
    if (authLoading || counted.current) return;
    counted.current = true;
    if (link.checkout || link.cancelled) return;
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { storage = null; }
    const deviceId = visitorId(storage, () => (window.crypto?.randomUUID ? window.crypto.randomUUID() : `${Date.now()}${Math.random()}`.replace('.', '')));
    subscriptionApi.trackUpgradeView({ token: signedIn ? token : null, source: link.source, plan: link.plan, deviceId }).catch(() => {});
  }, [authLoading, link, signedIn, token]);

  const startCheckout = useCallback(async (plan: PlanKey) => {
    if (!token) return;
    setCheckingOut(plan);
    setError(null);
    try {
      const response = await subscriptionApi.createCheckout(token, plan, undefined, link.source);
      if (response.success && response.data.url) {
        window.location.href = response.data.url;
        return;
      }
      throw new Error('Failed to create checkout session');
    } catch (err) {
      if (isUnexpectedFeatureFailure(err)) reportWebFailure('Purchase Subscription', err);
      setError(err instanceof Error && err.message ? err.message : 'Failed to start checkout. Please try again.');
      setCheckingOut(null);
    }
  }, [token, link.source]);

  const choosePlan = (plan: PlanKey) => {
    if (!signedIn) {
      router.push(signInThenCheckoutUrl(plan, link.source));
      return;
    }
    void startCheckout(plan);
  };

  const subscribed = alreadySubscribed(access);

  // Back from sign-in after pressing a plan button: open checkout without another click (once, and never for a subscriber).
  const resumed = useRef(false);
  useEffect(() => {
    if (!link.checkout || !link.plan || resumed.current) return;
    if (authLoading || !signedIn || !accessLoaded) return;
    resumed.current = true;
    // Drop checkout=1 from the address first, so the browser's Back button from Stripe shows this page instead of
    // sending the person to checkout again.
    window.history.replaceState(null, '', upgradePath({ plan: link.plan, source: link.source }));
    if (!subscribed) void startCheckout(link.plan);
  }, [link, authLoading, signedIn, accessLoaded, subscribed, startCheckout]);

  // Coming back from Stripe with the Back button can restore this page as it was left: make the buttons usable again.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) setCheckingOut(null); };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  const plans = upgradePlans(prices);
  const selected: PlanKey = link.plan || 'yearly';
  const yearlyPerMonth = perMonth(prices);
  const waiting = authLoading || !accessLoaded || (link.checkout && signedIn && !subscribed && !error);

  return (
    <div className="max-w-lg mx-auto px-4 py-8">
      <div className="text-center mb-8">
        <h1 className="text-2xl font-bold text-gray-900 mb-2">ScribeAI Premium</h1>
        <p className="text-gray-600 text-sm">
          ScribeAI is free to use. Premium adds podcasts, infographics, the meeting bot and higher daily limits.
        </p>
      </div>

      {link.cancelled && !subscribed && (
        <div role="status" className="mb-4 p-3 rounded-lg bg-white border border-gray-200 text-gray-700 text-sm">
          Checkout was cancelled. You have not been charged.
        </div>
      )}

      {subscribed ? (
        <div className="bg-white rounded-xl border-2 border-[var(--brand-ink)] p-5 mb-8 text-center">
          <p className="font-semibold text-gray-900 mb-1">You already have ScribeAI Premium</p>
          <p className="text-sm text-gray-600 mb-4">{manageHint(access?.platform)}</p>
          <Link
            href={access?.platform === 'web' ? '/settings' : '/notes'}
            className="inline-block py-3 px-6 bg-[var(--brand-yellow)] text-[#14110a] font-semibold rounded-xl hover:bg-[var(--brand-yellow-hover)] transition-colors"
          >
            {access?.platform === 'web' ? 'Open Settings' : 'Go to your notes'}
          </Link>
        </div>
      ) : waiting ? (
        <div className="flex items-center justify-center gap-2 text-[var(--brand-ink)] mb-8 py-6" role="status">
          <Spinner />
          <span className="text-sm">{link.checkout && signedIn ? 'Redirecting to checkout...' : 'Loading...'}</span>
        </div>
      ) : (
        <div className="space-y-3 mb-8">
          {plans.map((plan) => (
            <div
              key={plan.key}
              className={`p-4 rounded-xl border-2 bg-white ${
                selected === plan.key ? 'border-[var(--brand-ink)]' : 'border-gray-200'
              }`}
            >
              <div className="flex items-center justify-between mb-3">
                <div>
                  <p className="font-semibold text-gray-900">{plan.name}</p>
                  {plan.key === 'yearly' && yearlyPerMonth && (
                    <p className="text-xs text-gray-500 mt-0.5">{yearlyPerMonth}, billed once a year</p>
                  )}
                </div>
                <div className="text-right">
                  {plan.price ? (
                    <p className="font-bold text-gray-900">
                      {plan.price}
                      <span className="text-sm font-normal text-gray-500">{plan.period}</span>
                    </p>
                  ) : (
                    <p className="text-xs text-gray-500">{pricesLoaded ? 'Price shown at checkout' : 'Loading price...'}</p>
                  )}
                </div>
              </div>
              <button
                onClick={() => choosePlan(plan.key)}
                disabled={checkingOut !== null}
                className={`w-full py-3 px-6 font-semibold rounded-xl transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 ${
                  selected === plan.key
                    ? 'bg-[var(--brand-yellow)] text-[#14110a] hover:bg-[var(--brand-yellow-hover)]'
                    : 'border border-gray-300 text-gray-900 hover:border-[var(--brand-yellow)]'
                }`}
              >
                {checkingOut === plan.key && <Spinner />}
                {checkingOut === plan.key ? 'Redirecting to checkout...' : `Continue with ${plan.name}`}
              </button>
              {plan.trialDays && (
                <p className="text-xs text-gray-500 text-center mt-2">
                  {plan.trialDays}-day free trial{plan.price ? `, then ${plan.price}${plan.period}` : ''}. Cancel anytime.
                </p>
              )}
            </div>
          ))}
          {!signedIn && (
            <p className="text-xs text-gray-500 text-center">
              You will sign in or create a free account first, then continue to payment.
            </p>
          )}
        </div>
      )}

      {error && (
        <div role="alert" className="mb-4 p-3 rounded-lg bg-red-50 text-red-600 text-sm">
          {error}
        </div>
      )}

      <div className="bg-white rounded-xl border border-gray-200 p-4 mb-6">
        <p className="font-medium text-gray-900 text-sm mb-1">Always free</p>
        <p className="text-xs text-gray-500 mb-4">{FREE_FOR_EVERYONE.join(', ')}.</p>
        <p className="font-medium text-gray-900 text-sm mb-3">Premium adds:</p>
        <div className="grid grid-cols-1 gap-2">
          {PREMIUM_PERKS.map((feature) => (
            <div key={feature} className="flex items-center gap-2 text-sm text-gray-700">
              <svg className="w-4 h-4 text-green-500 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
              {feature}
            </div>
          ))}
        </div>
        <p className="text-xs text-gray-500 mt-4">
          One subscription works on the web and in the ScribeAI apps when you sign in with the same account.
        </p>
      </div>

      <div className="text-center text-xs text-gray-500 mt-6 space-y-1">
        <p>Secure payment powered by Stripe</p>
        <div className="flex items-center justify-center gap-3 pt-2">
          <a href="https://scribeai.online/terms" className="hover:text-gray-700">Terms</a>
          <span>·</span>
          <a href="https://scribeai.online/privacy" className="hover:text-gray-700">Privacy</a>
        </div>
      </div>
    </div>
  );
}

export default function UpgradePage() {
  return (
    <Suspense fallback={
      <div className="max-w-lg mx-auto px-4 py-8 text-center">
        <div className="animate-pulse">Loading...</div>
      </div>
    }>
      <UpgradeContent />
    </Suspense>
  );
}
