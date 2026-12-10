/**
 * "ScribeAI: Video Summary and Notes for YouTube" in the Chrome Web Store (gap-ext-studio, extensions/scribeai-youtube).
 * LIVE stays false until the store has approved the listing: before that the link answers "not found".
 */
export const CHROME_EXTENSION_LIVE = false;
export const CHROME_EXTENSION_ID = 'ipiaffdekmfoblckjodflbihaioiaklo';

export type ExtensionPlacement = 'home' | 'youtube-page';

/** Store link with static tags only, or null while the extension is not published. */
export function chromeExtensionUrl(placement: ExtensionPlacement, live: boolean = CHROME_EXTENSION_LIVE): string | null {
  if (!live) return null;
  return `https://chromewebstore.google.com/detail/${CHROME_EXTENSION_ID}?utm_source=scribeai-web&utm_medium=${placement}&utm_campaign=extension`;
}
