import type { Metadata } from 'next';
import { sharedNoteMetadata } from '@/lib/site';

const API_BASE_URL = 'https://ai-notetaker-backend.fly.dev';

// The page itself is a client component (it fetches the note in the browser), so link-preview bots saw only the site-wide
// tags. This layout runs on the server and gives each shared note its own title, a noindex flag and a self canonical.
export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  let title: string | null = null;
  try {
    // preview=1 tells the API not to count this fetch as a view.
    const res = await fetch(`${API_BASE_URL}/api/shared/${encodeURIComponent(token)}?preview=1`, { cache: 'no-store' });
    const json = await res.json();
    if (json?.success && typeof json.data?.note?.title === 'string') title = json.data.note.title;
  } catch {
    // Fall through to the generic metadata below.
  }
  return sharedNoteMetadata(token, title) as Metadata;
}

export default function SharedNoteLayout({ children }: { children: React.ReactNode }) {
  return children;
}
