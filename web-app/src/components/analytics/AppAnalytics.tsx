'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { useAuthStore } from '@/store/authStore';
import { isAppPath, isInternalBrowser, posthogKey } from '@/lib/analytics';
import { initPostHog, identifyUser, resetUser, type PostHogLike } from '@/lib/posthogClient';
import { readFirstSource } from '@/lib/firstSource';

// NEXT_PUBLIC_* is inlined at build time, so it has to be read as this exact expression.
const KEY = posthogKey({ NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY });

let loading: Promise<PostHogLike> | null = null;
let watchingSignOut = false;
let identifiedAs: string | null = null;

// posthog-js is fetched only when it is about to be used: no key, or a public page, and the library is never downloaded.
function loadPostHog(): Promise<PostHogLike> {
  if (!loading) loading = import('posthog-js').then((m) => m.default as unknown as PostHogLike);
  return loading;
}

/**
 * PostHog for signed-in pages only: mounted by the dashboard and checkout layouts, and active only on app routes (lib/analytics.ts
 * surfaceOf) for a signed-in user. Without NEXT_PUBLIC_POSTHOG_KEY it does nothing and posthog-js is never loaded.
 */
export default function AppAnalytics() {
  const pathname = usePathname();
  const userId = useAuthStore((s) => s.user?.id);
  const authed = useAuthStore((s) => s.isAuthenticated);

  const active = !!KEY && authed && isAppPath(pathname);

  // Start, then identify by the internal account id.
  useEffect(() => {
    if (!active) return;
    void loadPostHog().then((ph) => {
      if (!initPostHog(KEY, ph, isInternalBrowser())) return;
      if (!watchingSignOut) {
        watchingSignOut = true;
        useAuthStore.subscribe((state, prev) => {
          if (prev.isAuthenticated && !state.isAuthenticated) {
            identifiedAs = null;
            resetUser(ph, isInternalBrowser());
          }
        });
      }
      if (userId && identifiedAs !== userId) {
        identifiedAs = userId;
        identifyUser(ph, userId, readFirstSource());
      }
    });
  }, [active, userId]);

  // One page view per route.
  useEffect(() => {
    if (!active) return;
    void loadPostHog().then((ph) => ph.capture('$pageview', { $current_url: window.location.href }));
  }, [active, pathname]);

  return null;
}
