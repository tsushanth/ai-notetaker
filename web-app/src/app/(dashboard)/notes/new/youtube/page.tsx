'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuthStore } from '@/store/authStore';
import { notesApi, limitAwareMessage } from '@/lib/api';
import ProcessingSteps from '@/components/ProcessingSteps';
import UpgradePrompt from '@/components/UpgradePrompt';
import { upgradeOffer, type UpgradeOffer } from '@/lib/upgradeOffer';
import { parseYoutubeDeepLink, findYoutubeVideoLink } from '@/lib/youtubeLink';
import { chromeExtensionUrl } from '@/lib/chromeExtension';
import {
  ArrowLeft,
  Youtube,
  Loader2,
  AlertCircle,
  Link as LinkIcon,
  Sparkles
} from 'lucide-react';

export default function YoutubeNotePage() {
  const router = useRouter();
  const { token } = useAuthStore();
  const [url, setUrl] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offer, setOffer] = useState<UpgradeOffer | null>(null);
  const [fromLink, setFromLink] = useState(false);

  // A link from outside (the browser extension) arrives as ?url=<video link>. It only FILLS the box: the person still presses
  // Generate Notes, so opening a link never starts a note (and never spends the daily allowance) by itself.
  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get('url');
    if (raw === null) return;
    const clean = parseYoutubeDeepLink(raw);
    if (clean) {
      setUrl(clean);
      setFromLink(true);
    } else {
      setError('That link is not a single YouTube video. Paste the video link below.');
    }
  }, []);

  const handleProcess = async () => {
    if (!url.trim() || !token) return;

    // Same rules as the Android app: watch, youtu.be, shorts, live and embed links on youtube.com (www, m, music), also when
    // the paste is the share text with a title in front of the link.
    const videoLink = findYoutubeVideoLink(url);
    if (!videoLink) {
      setError('That is not a link to one YouTube video. Paste the video link (youtube.com/watch, youtu.be, shorts or live).');
      return;
    }

    setIsProcessing(true);
    setError(null);

    try {
      const { noteId } = await notesApi.processYoutube(token, videoLink);
      router.push(`/notes/${noteId}`);
    } catch (err) {
      // Today's free allowance is used up: the upgrade prompt, with the message kept on the page after it is closed.
      setOffer(upgradeOffer(err));
      setError(limitAwareMessage(err, 'Failed to process YouTube video'));
    } finally {
      setIsProcessing(false);
    }
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      const link = text ? findYoutubeVideoLink(text) : null;
      if (link) {
        setUrl(link);
        setError(null);
      } else if (text) {
        setError('The copied text is not a link to one YouTube video.');
      }
    } catch {
      // Clipboard access denied - silent fail
    }
  };

  return (
    <div className="max-w-2xl mx-auto px-6 py-8">
      {/* Header */}
      <div className="flex items-center gap-4 mb-8">
        <Link
          href="/notes"
          className="p-2 hover:bg-[var(--surface-variant)] rounded-lg transition"
        >
          <ArrowLeft size={24} />
        </Link>
        <div>
          <h1 className="text-2xl font-bold">YouTube Video</h1>
          <p className="text-[var(--text-secondary)]">
            Generate notes from any YouTube video
          </p>
        </div>
      </div>

      {fromLink && !error && (
        <p role="status" className="p-4 mb-6 rounded-lg border border-[var(--border)] bg-[var(--card-background)] text-sm">
          We filled in the video link from your browser. Check it, then press Generate Notes.
        </p>
      )}

      {/* Error Message */}
      <UpgradePrompt offer={offer} onClose={() => setOffer(null)} />

      {error && (
        <div className="flex items-center gap-3 p-4 mb-6 bg-[var(--accent-red)]/10 border border-[var(--accent-red)]/20 rounded-lg">
          <AlertCircle className="w-5 h-5 text-[var(--accent-red)]" />
          <p className="text-[var(--accent-red)]">{error}</p>
        </div>
      )}

      <div className="card">
        {/* YouTube Icon */}
        <div className="text-center mb-8">
          <div className="w-20 h-20 mx-auto bg-red-500/20 rounded-2xl flex items-center justify-center mb-4">
            <Youtube className="w-10 h-10 text-red-500" />
          </div>
          <p className="text-[var(--text-secondary)]">
            Paste a YouTube URL to extract and summarize the content
          </p>
        </div>

        {/* URL Input */}
        <div className="mb-6">
          <label className="block text-sm font-medium mb-2">
            YouTube URL
          </label>
          <div className="relative">
            <LinkIcon className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--text-muted)]" />
            <input
              type="url"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                setError(null);
                setFromLink(false);
              }}
              placeholder="https://youtube.com/watch?v=..."
              className="input pl-12 pr-20"
            />
            <button
              onClick={handlePaste}
              className="absolute right-2 top-1/2 -translate-y-1/2 px-3 py-1.5 text-sm font-medium text-[var(--accent-purple)] hover:bg-[var(--surface-variant)] rounded-lg transition"
            >
              Paste
            </button>
          </div>
        </div>

        {/* Process Button */}
        <button
          onClick={handleProcess}
          disabled={isProcessing || !url.trim()}
          className="btn-primary w-full flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isProcessing ? (
            <>
              <Loader2 size={20} className="animate-spin" />
              Processing video...
            </>
          ) : (
            <>
              <Sparkles size={20} />
              Generate Notes
            </>
          )}
        </button>

        {isProcessing && (
          <ProcessingSteps
            steps={['Fetching the transcript and building your note']}
            current={0}
            hint="This can take up to a minute for long videos. Please keep this tab open."
          />
        )}
      </div>

      {chromeExtensionUrl('youtube-page') && (
        <p className="mt-4 hidden md:block text-sm text-[var(--text-muted)]">
          Watching in Chrome?{' '}
          <a
            href={chromeExtensionUrl('youtube-page')!}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--accent-purple)] underline underline-offset-4"
          >
            Add the ScribeAI extension
          </a>{' '}
          to send a video here in one click.
        </p>
      )}

      {/* How It Works */}
      <div className="mt-8 card">
        <h2 className="font-semibold mb-4">How it works</h2>
        <div className="space-y-4">
          <div className="flex gap-3">
            <div className="w-8 h-8 rounded-full bg-[var(--accent-purple)]/20 flex items-center justify-center flex-shrink-0">
              <span className="text-sm font-medium text-[var(--accent-purple)]">1</span>
            </div>
            <div>
              <p className="font-medium">Extract transcript</p>
              <p className="text-sm text-[var(--text-secondary)]">
                We extract the video's transcript or captions
              </p>
            </div>
          </div>
          <div className="flex gap-3">
            <div className="w-8 h-8 rounded-full bg-[var(--accent-purple)]/20 flex items-center justify-center flex-shrink-0">
              <span className="text-sm font-medium text-[var(--accent-purple)]">2</span>
            </div>
            <div>
              <p className="font-medium">AI processing</p>
              <p className="text-sm text-[var(--text-secondary)]">
                Our AI analyzes and structures the content
              </p>
            </div>
          </div>
          <div className="flex gap-3">
            <div className="w-8 h-8 rounded-full bg-[var(--accent-purple)]/20 flex items-center justify-center flex-shrink-0">
              <span className="text-sm font-medium text-[var(--accent-purple)]">3</span>
            </div>
            <div>
              <p className="font-medium">Get your notes</p>
              <p className="text-sm text-[var(--text-secondary)]">
                Receive organized notes, quizzes, and flashcards
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
