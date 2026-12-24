import type { Metadata } from 'next';
import Link from 'next/link';
import { posthogKey } from '@/lib/analytics';

export const metadata: Metadata = {
  title: 'Privacy Policy - Scribe AI',
  description: 'Scribe AI Privacy Policy - How we collect, use, and protect your information.',
};

// The PostHog sentence ships only in a build that has the PostHog key, the same condition that switches PostHog on (lib/analytics.ts posthogKey).
const POSTHOG_ON = !!posthogKey({ NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY });

export default function PrivacyPage() {
  return (
    <div className="py-16">
      <div className="max-w-[900px] mx-auto px-6">
        <h1 className="text-3xl md:text-4xl font-bold mb-2">Privacy Policy</h1>
        <p className="text-[var(--text-muted)] text-sm mb-12">Last updated: December 23, 2026</p>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Introduction</h2>
          <p className="text-[var(--text-secondary)] leading-relaxed">
            Kreative Koala (&quot;we,&quot; &quot;our,&quot; or &quot;us&quot;) operates the Scribe AI Android app and the Scribe AI website at scribeai.online (together, the &quot;Service&quot;).
            This Privacy Policy explains how we collect, use, and protect your information.
          </p>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Information We Collect</h2>

          <h3 className="text-lg font-medium text-[var(--text-secondary)] mb-3">Information You Provide</h3>
          <ul className="list-disc list-inside text-[var(--text-secondary)] mb-4 space-y-2">
            <li><strong className="text-[var(--text-secondary)]">Account Information:</strong> Email address and password (stored securely via Supabase authentication), or the name and email address from your Google account if you sign in with Google</li>
            <li><strong className="text-[var(--text-secondary)]">Content:</strong> Notes, audio recordings, uploaded documents, YouTube links, and any content you create</li>
            <li><strong className="text-[var(--text-secondary)]">Preferences:</strong> Your app settings and customization choices</li>
            <li><strong className="text-[var(--text-secondary)]">Feedback questions (Android app):</strong> Every question is optional and can be closed.
              &quot;Enjoying ScribeAI?&quot; may appear some time after Google Play&apos;s rating card was offered; your Yes or No, the optional text you type,
              the app&apos;s package name, version and language, and where in the app it was shown are sent to us. If you choose &quot;Email us for a reply&quot;,
              your own email app opens and you decide whether to send the message. &quot;Why are you cancelling?&quot; (when you come back from Google Play&apos;s
              subscription page) and &quot;Why are you leaving?&quot; (after you delete your account, if you did not pick a reason) send the reason you
              choose, any note you type, the app version, Android version and language. These answers carry no account ID, install ID or email address,
              and your answers never decide whether the rating card is shown</li>
          </ul>

          <h3 className="text-lg font-medium text-[var(--text-secondary)] mb-3">Information Collected Automatically</h3>
          <ul className="list-disc list-inside text-[var(--text-secondary)] space-y-2">
            <li><strong className="text-[var(--text-secondary)]">Usage Data:</strong> Features accessed, time spent, and interaction patterns</li>
            <li><strong className="text-[var(--text-secondary)]">Device Information:</strong> Device type, operating system, and unique identifiers</li>
            <li><strong className="text-[var(--text-secondary)]">Analytics:</strong> App performance and user experience data, including product events we record in our own database and, in the Android app, Google Firebase Analytics. On the public pages of our website we count visits with Gaugemint, our own analytics: it sets no cookies and does not store your IP address, and it records the page address, the referring page, your browser and your country. On the same public pages, Cloudflare Web Analytics measures visits and page load speed: it sets no cookies and does not use your IP address to track you, and it records the page address, the referring page, your browser and device type, your country and page timing</li>
            {POSTHOG_ON && (
              <li><strong className="text-[var(--text-secondary)]">Product analytics on the signed-in website (PostHog):</strong> When you are signed in on the website, we use PostHog to count which pages are opened and which errors happen. PostHog receives your Scribe AI account ID (not your email address), the address of each page you open, error details, your browser and device type, your approximate location worked out from your IP address, and, if you arrived through a link with a source tag, the source tag, the name of the site that referred you and the first page you opened. It stores an identifier in your browser, in a cookie and in local storage. It does not record your screen, and it does not receive your notes, recordings, documents or what you type. We do not run PostHog on the public pages of the website</li>
            )}
            <li><strong className="text-[var(--text-secondary)]">Error Reports:</strong> When something fails, the app or website sends us the error message, technical details, app version and the page or screen involved</li>
            <li><strong className="text-[var(--text-secondary)]">Advertising ID (Android app):</strong> Your Google advertising ID, used for the install and sign-up measurement described below</li>
          </ul>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">How We Use Your Information</h2>
          <ul className="list-disc list-inside text-[var(--text-secondary)] space-y-2">
            <li>Provide and improve the App&apos;s functionality</li>
            <li>Process your content through AI services (transcription, summarization, quiz generation)</li>
            <li>Personalize your experience</li>
            <li>Send updates, security alerts, and support messages</li>
            <li>Analyze usage patterns to improve the App</li>
          </ul>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">AI Processing</h2>
          <p className="text-[var(--text-secondary)] leading-relaxed">
            Your content is processed by third-party AI services to provide transcription, summarization,
            flashcard and quiz generation, and chat. Today, audio is sent to Deepgram for transcription, and text
            (transcripts, documents and your questions) is sent to Anthropic (Claude) to write summaries, quizzes,
            flashcards and answers. Podcast narration is generated by a text-to-speech service that we run ourselves.
            We do not use your content to train AI models. These providers process your content to return a result
            to us, and handle it under their own terms and privacy policies.
          </p>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Data Storage and Security</h2>
          <ul className="list-disc list-inside text-[var(--text-secondary)] space-y-2">
            <li>User authentication via Supabase with encryption at rest and in transit</li>
            <li>Notes, audio and document files stored in cloud storage (Supabase) and in a Fly.io hosted service</li>
            <li>All data transmission encrypted using HTTPS/TLS</li>
          </ul>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Data Sharing</h2>
          <p className="text-[var(--text-secondary)] mb-3">We do not sell your personal information. We may share information with:</p>
          <ul className="list-disc list-inside text-[var(--text-secondary)] space-y-2">
            <li><strong className="text-[var(--text-secondary)]">Service Providers:</strong> Third-party services that help us operate the Service: Supabase (accounts and storage), Fly.io (hosting), Cloudflare (website visit and speed measurement on the public pages), Deepgram (transcription), Anthropic (AI text generation), Google (sign-in, Firebase Analytics, Google Play billing){POSTHOG_ON ? ', PostHog (product analytics on the signed-in website)' : ''} and Stripe (web payments)</li>
            <li><strong className="text-[var(--text-secondary)]">Advertising Measurement (Android app):</strong> The Android app includes the Meta (Facebook) and TikTok SDKs, which receive your advertising ID, basic device information and events such as app open, sign-up and purchase so we can measure installs and sign-ups from ads. We do not send them your notes or recordings. You can reset or delete your advertising ID in Android Settings under Privacy and Ads.</li>
            <li><strong className="text-[var(--text-secondary)]">Legal Requirements:</strong> When required by law</li>
            <li><strong className="text-[var(--text-secondary)]">Business Transfers:</strong> In connection with a merger or acquisition</li>
          </ul>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Google Drive (Optional)</h2>
          <p className="text-[var(--text-secondary)] leading-relaxed">
            If you choose to connect your Google Drive in Settings, we can save a note to it when you ask us to. We ask Google only for
            permission to the files that Scribe AI creates: we cannot see anything else in your Drive. We store the access keys Google
            gives us so that saving keeps working, use them only for this, and do not share them. Disconnecting in Settings, or deleting
            your account, erases those keys. You can also remove our access in your Google Account at any time. Files already saved stay in
            your Drive. Our use of information received from Google APIs follows the{' '}
            <a href="https://developers.google.com/terms/api-services-user-data-policy" className="text-[var(--accent-purple-light)] hover:underline">
              Google API Services User Data Policy
            </a>
            , including the Limited Use requirements.
          </p>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Your Rights</h2>
          <ul className="list-disc list-inside text-[var(--text-secondary)] space-y-2">
            <li><strong className="text-[var(--text-secondary)]">Access:</strong> Request a copy of your personal data</li>
            <li><strong className="text-[var(--text-secondary)]">Delete:</strong> Delete your account and data yourself in the Android app or in Settings on the website, or by emailing us</li>
            <li><strong className="text-[var(--text-secondary)]">Export:</strong> Export your notes and content</li>
            <li><strong className="text-[var(--text-secondary)]">Opt-out:</strong> Reset your Android advertising ID, or ask us to stop non-essential data collection</li>
          </ul>
          <p className="text-[var(--text-secondary)] mt-4">
            To exercise these rights, contact us at{' '}
            <a href="mailto:privacy@scribeai.online" className="text-[var(--accent-purple-light)] hover:underline">
              privacy@scribeai.online
            </a>
          </p>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Data Retention</h2>
          <p className="text-[var(--text-secondary)] leading-relaxed">
            We retain your data while your account is active. When you delete your account,
            we delete your notes, recordings, uploaded files and account record, and we complete any remaining deletion within 30 days, except where retention is required by law.
          </p>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Children&apos;s Privacy</h2>
          <p className="text-[var(--text-secondary)] leading-relaxed">
            The App is not intended for children under 13. We do not knowingly collect information from children under 13.
          </p>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Changes to This Policy</h2>
          <p className="text-[var(--text-secondary)] leading-relaxed">
            We may update this Privacy Policy from time to time. Changes will be posted on this page with an updated date.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-semibold mb-4">Contact Us</h2>
          <p className="text-[var(--text-secondary)]">
            Questions? Email us at{' '}
            <a href="mailto:privacy@scribeai.online" className="text-[var(--accent-purple-light)] hover:underline">
              privacy@scribeai.online
            </a>
          </p>
        </section>
      </div>
    </div>
  );
}
