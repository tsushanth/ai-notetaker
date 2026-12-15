'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { HardDrive, Loader2 } from 'lucide-react';
import { useAuthStore } from '@/store/authStore';
import { integrationsApi, limitAwareMessage } from '@/lib/api';

const RESULT_TEXT: Record<string, string> = {
  connected: 'Google Drive is connected. You can now save notes to it from the Scribe AI app.',
  cancelled: 'Google Drive was not connected: access was not allowed.',
  failed: 'Google Drive could not be connected. Please try again.',
};

/** Settings "Google Drive": connect or disconnect. Shown only when connecting works, or when there is something to disconnect. */
export default function GoogleDriveSection() {
  const searchParams = useSearchParams();
  const { token } = useAuthStore();
  const [state, setState] = useState<{ googleDriveConnected: boolean; googleDriveAvailable: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const result = searchParams.get('integration') === 'google_drive' ? RESULT_TEXT[searchParams.get('status') || ''] : undefined;

  useEffect(() => {
    if (!token) return;
    // On failure the section stays hidden: nothing can be offered without knowing the state.
    integrationsApi.list(token).then(setState).catch(() => setState(null));
  }, [token]);

  if (!token || !state || (!state.googleDriveAvailable && !state.googleDriveConnected)) return null;

  const run = async (action: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(limitAwareMessage(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const connect = () => run(async () => {
    window.location.href = await integrationsApi.googleDriveAuthUrl(token);
  }, 'Could not open Google. Please try again.');

  const disconnect = () => run(async () => {
    await integrationsApi.disconnectGoogleDrive(token);
    setState({ ...state, googleDriveConnected: false });
  }, 'Could not disconnect Google Drive. Please try again.');

  return (
    <div className="bg-[var(--card-background)] rounded-xl p-6 border border-[var(--border)] mt-6">
      <h2 className="text-lg font-semibold mb-1">Google Drive</h2>
      <p className="text-sm text-[var(--text-muted)] mb-4">
        {state.googleDriveConnected
          ? 'Connected. Use "Save to Google Drive" on a note in the Scribe AI app.'
          : 'Connect your Google Drive to save notes to it from the Scribe AI app. Scribe AI can only see the files it creates.'}
      </p>
      <button
        onClick={state.googleDriveConnected ? disconnect : connect}
        disabled={busy}
        className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-lg border border-[var(--border)] hover:bg-[var(--surface-variant)] transition disabled:opacity-50"
      >
        {busy ? <Loader2 size={18} className="animate-spin" /> : <HardDrive size={18} />}
        {state.googleDriveConnected ? 'Disconnect Google Drive' : 'Connect Google Drive'}
      </button>
      {result && <p role="status" className="text-sm text-[var(--text-secondary)] mt-2">{result}</p>}
      {error && <p role="alert" className="text-sm text-[var(--accent-red)] mt-2">{error}</p>}
    </div>
  );
}
