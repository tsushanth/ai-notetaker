import type { Metadata } from 'next';
import Link from 'next/link';
import { FLASHTUBE_ALT_CAMPAIGN, PLAY_PACKAGE, playUrlWithCampaign } from '@/lib/playLinks';
import { freePlanAnswer } from '@/lib/freeTier';

// "FlashTube alternative" page for people searching for a replacement for a YouTube-to-notes app.
// Rules this page keeps (owner, 2026-12-02): positive and factual; FlashTube is named only here, in a nominative, non-affiliated way, and only in the
// one sentence below plus the disclaimer; every feature listed is one the ScribeAI app and backend really have; no user, revenue or rating claims,
// no quotes, no comparison table, no model or vendor names, no prices.
// The sentence about FlashTube's Android listing was checked with a live request on 2026-12-02 (Google Play answered 404 for
// com.eternalbeam.videosummary, 200 for ScribeAI's own page). Re-check it before editing this page; drop the sentence if it is no longer true.
const PAGE_URL = 'https://scribeai.online/flashtube-alternative';
const PLAY_URL = playUrlWithCampaign(FLASHTUBE_ALT_CAMPAIGN);
const TITLE = 'FlashTube alternative: ScribeAI, YouTube video summarizer for Android';
const DESCRIPTION =
  'Looking for a FlashTube alternative? ScribeAI turns a YouTube link into notes in the language of the video, with chat, quizzes, flashcards and a mind map. Free on Android.';

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: PAGE_URL },
  openGraph: {
    title: 'FlashTube alternative: ScribeAI',
    description: DESCRIPTION,
    type: 'website',
    url: PAGE_URL,
    siteName: 'Scribe AI',
    locale: 'en_US',
  },
  twitter: { card: 'summary', title: 'FlashTube alternative: ScribeAI', description: DESCRIPTION },
  robots: { index: true, follow: true },
};

const FEATURES = [
  {
    name: 'YouTube link first',
    body: 'Paste a YouTube link, or tap Share in the YouTube app and choose ScribeAI. The app starts the summary for you.',
  },
  {
    name: 'Notes and summary in the language of the video',
    body: 'ScribeAI writes the notes, the summary and your chat answers in the language of the video. You can pick another language in the app.',
  },
  {
    name: 'Chat with the video notes',
    body: 'Ask a question and get an answer based on the notes made from the video.',
  },
  {
    name: 'Quizzes',
    body: 'Turn the notes into a quiz and see your score at the end.',
  },
  {
    name: 'Flashcards',
    body: 'Generate flashcards from the notes and flip through them to study.',
  },
  {
    name: 'Mind map',
    body: 'Open the same notes as a mind map, a visual outline of the ideas you can tap to expand.',
  },
  {
    name: 'Android app',
    body: 'ScribeAI is an Android app, and it also works in your browser. Lectures, audio recordings and PDFs become notes too.',
  },
] as const;

const FAQ = [
  {
    q: 'What can I do with a YouTube video in ScribeAI?',
    a: 'Paste the link, or share the video from the YouTube app. ScribeAI writes the notes and a summary with key points. Then you can chat with the notes, take a quiz, study flashcards, or open a mind map.',
  },
  {
    q: 'Which language are the notes in?',
    a: 'By default, the language of the video. A Spanish video gets Spanish notes. If you want another language, choose it in the app’s Language menu and the AI-generated content will be in that language.',
  },
  {
    q: 'Is ScribeAI free?',
    a: freePlanAnswer(),
  },
  {
    q: 'Can I use ScribeAI without installing the app?',
    a: 'Yes. ScribeAI also works in the browser at scribeai.online. The Android app is there if you would rather paste or share links from your phone.',
  },
  {
    q: 'Is ScribeAI affiliated with FlashTube?',
    a: 'No. ScribeAI is made by Kreative Koala and is not affiliated with FlashTube or its developer.',
  },
] as const;

const APP_JSON_LD = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'ScribeAI',
  url: PAGE_URL,
  description:
    'Turns a YouTube link into notes and a summary in the language of the video, with chat, quizzes, flashcards and a mind map.',
  applicationCategory: 'EducationalApplication',
  operatingSystem: 'Android, Web',
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD', description: 'Free plan available' },
  downloadUrl: `https://play.google.com/store/apps/details?id=${PLAY_PACKAGE}`,
  publisher: { '@type': 'Organization', name: 'Kreative Koala' },
  featureList: [
    'YouTube link or share from the YouTube app',
    'Notes and summary in the language of the video',
    'Chat with your notes',
    'Quizzes',
    'Flashcards',
    'Mind map',
  ],
};

const FAQ_JSON_LD = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: FAQ.map((item) => ({
    '@type': 'Question',
    name: item.q,
    acceptedAnswer: { '@type': 'Answer', text: item.a },
  })),
};

function jsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

export default function FlashTubeAlternativePage() {
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(APP_JSON_LD) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(FAQ_JSON_LD) }} />

      <section className="py-16 md:py-20">
        <div className="max-w-[900px] mx-auto px-6">
          <h1 className="text-3xl md:text-4xl font-bold mb-5 leading-tight">A FlashTube alternative for Android: ScribeAI</h1>
          <p className="text-lg text-[var(--text-secondary)] max-w-[640px] leading-relaxed mb-4">
            Looking for a replacement for FlashTube, or another way to turn YouTube videos into notes? ScribeAI turns a YouTube link
            into notes and a summary, in the language of the video. Then you can chat with the notes, take a quiz, study flashcards
            or open a mind map.
          </p>
          <p className="text-[var(--text-secondary)] max-w-[640px] leading-relaxed mb-8">
            FlashTube&apos;s Android app is no longer listed on Google Play.
          </p>
          <div className="flex flex-wrap items-center gap-5">
            <a href={PLAY_URL} target="_blank" rel="noopener noreferrer" className="inline-block" data-testid="play-button">
              <img
                src="https://play.google.com/intl/en_us/badges/static/images/badges/en_badge_web_generic.png"
                alt="Get ScribeAI on Google Play"
                className="h-14"
              />
            </a>
            <Link
              href="/login"
              className="text-sm font-medium underline decoration-[var(--border)] underline-offset-4 hover:decoration-[var(--text-secondary)]"
            >
              Or try it in your browser
            </Link>
          </div>
        </div>
      </section>

      <section className="py-14 border-t border-[var(--border)]">
        <div className="max-w-[900px] mx-auto px-6">
          <h2 className="text-2xl font-bold mb-8">What ScribeAI does with a YouTube video</h2>
          <div className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
            {FEATURES.map((f) => (
              <div key={f.name} className="py-5 flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-8">
                <h3 className="font-semibold sm:w-72 flex-shrink-0">{f.name}</h3>
                <p className="text-sm text-[var(--text-secondary)] leading-relaxed">{f.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="py-14 border-t border-[var(--border)]">
        <div className="max-w-[900px] mx-auto px-6">
          <h2 className="text-2xl font-bold mb-8">How it works</h2>
          <ol className="grid grid-cols-1 sm:grid-cols-3 gap-8">
            <li>
              <span className="text-3xl text-[var(--text-muted)]">1</span>
              <h3 className="font-semibold mt-2 mb-1.5">Share or paste</h3>
              <p className="text-sm text-[var(--text-secondary)] leading-relaxed">Send a YouTube video to ScribeAI, or paste its link.</p>
            </li>
            <li>
              <span className="text-3xl text-[var(--text-muted)]">2</span>
              <h3 className="font-semibold mt-2 mb-1.5">Get your notes</h3>
              <p className="text-sm text-[var(--text-secondary)] leading-relaxed">ScribeAI writes the notes and a summary with key points.</p>
            </li>
            <li>
              <span className="text-3xl text-[var(--text-muted)]">3</span>
              <h3 className="font-semibold mt-2 mb-1.5">Study</h3>
              <p className="text-sm text-[var(--text-secondary)] leading-relaxed">Chat with the notes, take a quiz, flip flashcards or open the mind map.</p>
            </li>
          </ol>
        </div>
      </section>

      <section className="py-14 border-t border-[var(--border)]">
        <div className="max-w-[700px] mx-auto px-6">
          <h2 className="text-2xl font-bold mb-8">Questions</h2>
          <div className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
            {FAQ.map((item) => (
              <details key={item.q} className="group py-4">
                <summary className="cursor-pointer font-medium list-none flex items-center justify-between gap-4">
                  <span>{item.q}</span>
                  <span className="text-[var(--text-muted)] transition-transform group-open:rotate-45" aria-hidden="true">+</span>
                </summary>
                <p className="pt-3 text-sm text-[var(--text-secondary)] leading-relaxed">{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="py-16 text-center border-t border-[var(--border)]">
        <div className="max-w-[700px] mx-auto px-6">
          <h2 className="text-2xl font-bold mb-3">Turn your next YouTube video into notes</h2>
          <p className="text-[var(--text-secondary)] mb-6">Free to start. Android and web.</p>
          <a href={PLAY_URL} target="_blank" rel="noopener noreferrer" className="inline-block">
            <img
              src="https://play.google.com/intl/en_us/badges/static/images/badges/en_badge_web_generic.png"
              alt="Get ScribeAI on Google Play"
              className="h-14"
            />
          </a>
          <p className="mt-10 text-xs text-[var(--text-muted)] max-w-[560px] mx-auto leading-relaxed">
            ScribeAI is not affiliated with FlashTube. YouTube is a trademark of Google LLC; ScribeAI is not affiliated with or endorsed by YouTube.
          </p>
        </div>
      </section>
    </>
  );
}
