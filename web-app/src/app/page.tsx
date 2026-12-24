import HomePage from './HomePage';
import CloudflareBeacon from '@/components/analytics/CloudflareBeacon';

// Server wrapper so the Cloudflare Web Analytics beacon is in the server HTML; the page itself is a client component (HomePage.tsx).
export default function Home() {
  return (
    <>
      <HomePage />
      <CloudflareBeacon />
    </>
  );
}
