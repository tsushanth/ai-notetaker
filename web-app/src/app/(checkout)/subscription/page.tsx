'use client';

import { useEffect } from 'react';

// /subscription was the plans page. It showed amounts written in the page and a "save N% against the App Store" comparison
// that did not match what Stripe charges. The plans now live on /upgrade, which reads the prices from the backend; this
// address stays because Stripe's cancel link and older links point here. The query string is kept (?plan=, ?src=, ?cancelled=).
export default function SubscriptionRedirect() {
  useEffect(() => {
    window.location.replace(`/upgrade${window.location.search}`);
  }, []);
  return (
    <div className="max-w-lg mx-auto px-4 py-8 text-center">
      <div className="animate-pulse">Loading...</div>
    </div>
  );
}
