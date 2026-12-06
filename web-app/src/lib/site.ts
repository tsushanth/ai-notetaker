// Our own public address. Pure, no React, so it can be tested with `node --test`.
export const SITE_URL = 'https://scribeai.online';

export type SharedNoteCtaPlacement = 'header' | 'footer' | 'expired';

/**
 * Where the buttons on the public shared-note page send visitors: our own landing page, tagged so visits that come from a
 * shared note can be told apart from other traffic (the share loop). `placement` says which button was clicked.
 */
export function sharedNoteCtaUrl(placement: SharedNoteCtaPlacement): string {
  const params = new URLSearchParams({
    utm_source: 'share',
    utm_medium: 'note',
    utm_campaign: 'shared_note',
    utm_content: placement,
  });
  return `${SITE_URL}/?${params.toString()}`;
}

// Existing, already-live site description (see app/layout.tsx), reused so no new visible wording is introduced.
const SHARED_NOTE_DESCRIPTION = 'Study notes, flashcards and a practice quiz from a lecture recording, a YouTube link or a PDF.';

/**
 * Metadata for a public shared note: its own title (when the note could be read), the existing site description, a self
 * canonical, and noindex because a share link is a private link, not a page to put in search results or AI indexes.
 */
export function sharedNoteMetadata(token: string, noteTitle: string | null) {
  const title = noteTitle && noteTitle.trim() ? `${noteTitle.trim()} | Scribe AI` : 'Shared note | Scribe AI';
  const url = `${SITE_URL}/shared/${encodeURIComponent(token)}`;
  return {
    title,
    description: SHARED_NOTE_DESCRIPTION,
    alternates: { canonical: url },
    robots: { index: false, follow: false },
    openGraph: { title, description: SHARED_NOTE_DESCRIPTION, url, type: 'article', siteName: 'Scribe AI', locale: 'en_US' },
    twitter: { card: 'summary', title, description: SHARED_NOTE_DESCRIPTION },
  };
}
