'use client';

import Link from 'next/link';
import { Sparkles, X } from 'lucide-react';
import { upgradeHref, type UpgradeOffer } from '@/lib/upgradeOffer';

/** The upgrade prompt: shown when the free daily allowance is used up or a Pro feature is opened. Leads to the plans page. */
export default function UpgradePrompt({ offer, onClose }: { offer: UpgradeOffer | null; onClose: () => void }) {
  if (!offer) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="upgrade-prompt-title">
      <div className="card w-full max-w-md relative">
        <button onClick={onClose} aria-label="Close" className="absolute top-3 right-3 p-1 rounded hover:bg-[var(--surface-variant)]">
          <X size={18} />
        </button>
        <h2 id="upgrade-prompt-title" className="flex items-center gap-2 text-lg font-semibold mb-2 pr-8">
          <Sparkles size={20} className="text-[var(--accent-purple)]" />
          {offer.title}
        </h2>
        <p className="text-[var(--text-secondary)] mb-5">{offer.message}</p>
        <div className="flex flex-col sm:flex-row gap-3">
          <Link href={upgradeHref(offer)} className="btn-primary flex-1 text-center">
            See Pro plans
          </Link>
          <button onClick={onClose} className="btn-secondary flex-1">
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}
