# Private stored files: plan

Goal (owner, 2026-12): stored recordings and documents are private and open only through links that expire.
Today the buckets `notetaker-files`, `documents` and `audio` are public: whoever has an exact link can open that file for ever.

## What we found (2026-12-15)

**Stored links.** 1,698 rows hold a permanent link. All have the owner's account id in the path, and all files exist. No link is in note text, metadata, caches or lessons.

| Column | Links |
|---|---|
| `recordings.file_url` | 515 |
| `notes.source_url` | 928 (recording 390, pdf folder of the old bucket 219, scans 226, uploads 54, pdfs 39) |
| `ai_content.content.audio_url` | 255 (podcast 208, read aloud 47) |
| `ai_content.content.image_url` | 0 (16 infographic files exist) |

**Where links leave the server.** Notes (list, one, create, update, search), recordings (upload, list, one), uploads (pdf, slideshow, scan, scan/batch), AI content, podcast status, read aloud (generate, saved), data export. Not in: shared notes, exports, emails, webhooks, Drive, meetings (these answer with a path, not a link).

**Outside services get no link.** Deepgram is sent the bytes; Anthropic and the Hetzner worker get text; Recall.ai and Twilio give links to us. So none needs a signed link.

**Clients** (Android read at `play/58.34-95` and `play/58.38-99`; the code involved is the same in both)

| Client | Opens a link directly | Keeps it | When it answers 400 |
|---|---|---|---|
| Android, read aloud and podcast | yes, system media player; link fetched when the tab opens | memory only | play does nothing, no message |
| Android, "Source" of a note | yes, in the browser | yes, in the note cache on the phone | the browser shows a JSON error |
| Android, infographic | image, share as text, open in browser | memory; a shared link lives on | empty image; a shared link dies |
| Web, podcast, read aloud, infographic | yes; link fetched with the page | open tab only | "Failed to play audio", broken image |
| Chrome extension, shared note pages | no | no | nothing |

Android detail: the note screen keeps the copy from the phone's cache while it is open (`var currentNote by remember { mutableStateOf(note) }`), so "Source" uses the link from the last list load or last visit. The first 20 notes are refreshed on every start. Only older notes can hold a stale link, and only 6 of 1,178 users with notes have more than 20. The next visit to that note works.

**Must work without sign-in:** only shared notes (17 active), and they contain no file link. No public page shows a podcast or infographic.

**How often links are used:** the API gateway log keeps 7 days and does record these requests (checked with a probe). 2026-12-08 to 12-15: 3 downloads through public links, all read aloud (2 from a Mac browser, 1 from an Android phone). None for recordings or documents. Older use is unknown.

## Design

- `services/fileLinks.js` is the only place that builds, reads or signs links. A wrapper around `res.json` replaces every link to our storage on its way out, so no route can forget it.
- A link is signed only if the file's path belongs to the signed-in account. `source_url` is text a client can set, so the row alone proves nothing.
- New rows hold `storage://<bucket>/<path>`. Old rows are translated on the way out and need no change.
- **Lifetime 24 hours** (`FILE_LINK_TTL_SECONDS`, 1 hour to 7 days). A link is reused for 12 hours, so every answer carries one with at least 12 hours left. That covers the longest file, a long pause, and a tab left open for half a day. A shorter life would break more cached "Source" links and gain little.
- **Cost:** one call to Storage per bucket per 100 files, in parallel; a page of 20 notes needs at most 3, and none when asked again within 12 hours on the same machine. Supabase does not bill for signing. Latency is not measured; a call is given up after 3 seconds.
- **Players and caches:** a range request is checked each time, so seeking after expiry fails; reopening the tab gets a new link. Reusing a link keeps image and CDN caches working. No app downloads files in the background.
- If signing fails, the public link is sent and the failure is reported. After step 4 that link is dead.

## Steps

| # | Step | What could break | Test | Undo | Signal |
|---|---|---|---|---|---|
| 1 | Deploy with `FILE_LINKS` unset | Nothing intended: same rows and links as before | Open a note, play read aloud, upload a PDF | Redeploy the previous image | Existing 5xx alerts |
| 2 | Set `FILE_LINKS = "signed"` in `fly.toml`, deploy | Wrong or slow links | List below | `FILE_LINKS = "public"`, deploy. Do NOT go back to an image from before step 1: it cannot read `storage://` rows | `file_links` failure email; counters `sig:file_link_unsigned:*` in `cost_counters` |
| 3 | Wait 7 full days | Nothing changes for users | Log query below, each day (the log keeps 7 days) | - | Requests to `/object/public/` |
| 4 | Make the buckets private, one per day: `documents`, `notetaker-files`, `audio` | Links kept outside our answers: old shared links, stale "Source" links | Old public link answers 400; list below | Set the bucket public again; takes effect at once | Same query, status 400; `file_links` email |
| 5 | Later Android release: use the fresh link | - | - | - | - |

Check list for steps 2 and 4, with a test account: note list and one note show `/object/sign/` links that open; read aloud and podcast play and seek in the web app and on a phone; "Source" of a recording, a PDF and a scan opens; a new upload of each kind works and its row starts with `storage://`; a shared note opens signed out; a signed link with its token removed does not open.

Log query (Supabase logs, 24 hours at a time):

```sql
select log_attributes['response.status_code'] status, substring(log_attributes['request.headers.user_agent'],1,40) client, count() n
from logs where source = 'edge_logs' and log_attributes['request.path'] like '/storage/v1/object/public/%'
group by status, client
```

**When step 4 is safe:** 7 full days after step 2, if the query shows no public-link use that we cannot explain. If step 2 is live on 2026-12-16, that is 2026-12-23. No app release has to come first: released apps take their links from our answers. After step 4 the CDN and browsers may still serve a copy they already hold.

**No compatibility route.** Old links point at Supabase, not at our server, so we cannot redirect them, and 3 uses a week do not justify a second address.

**Step 5, Android (not built):** in `NotesTab` open `note.sourceUrl`, not `currentNote.sourceUrl`; give the read aloud player an error listener that calls `loadTTS` once and tries again; share the infographic as an image, not as a link. The web app needs no change.

## Related risks found

- `DELETE /api/uploads/scan/:noteId` would remove the path in `note.metadata.storage_path` with full rights, and a client can set that text. It fails today before it gets there, because it calls `noteService.getNote`, which does not exist. Whoever repairs it must check the owner first (`ownerOf`). `GET /api/uploads/scan/:noteId` fails for the same reason.
- `POST /api/recordings/upload` does not check that `note_id` belongs to the caller, so a user who knows a note id can attach their own recording to it. Its link is not signed for the note's owner.
- No route signs or downloads a path given by the client.
