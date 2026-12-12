# Install lifecycle record + feedback questions (OFF by default)

> Consent model (owner decision 2026-12-11): **notice-only** outside the EEA, UK and Switzerland, **opt-in (Allow / Not now)** inside them.

Android sends an app no signal when it is uninstalled and gives it no chance to show a screen or make a request at that moment
(`ACTION_PACKAGE_REMOVED`: "The package that is being removed does not receive this Intent."). So an uninstall cannot be captured
directly. This feature does the closest things that work, for people who say yes:

1. **A once-a-day heartbeat** (`lifecycle/`): a short anonymous record, sent at most once per UTC day by WorkManager (network
   required, battery not low, never on the main thread, silent on failure, 6/12/24 h back-off). "Probably uninstalled" is
   inferred on the server from missing heartbeats. It is an inference, not a count: someone who stops opening the app, or whose phone
   rebooted and who has not opened the app since (see "Reboots" below), also looks gone.
2. **One question at a moment of trouble** (`lifecycle/Feedback*.kt`, `ui/lifecycle/LifecycleUi.kt`): after a failure the app already
   reports, or on the first open after 14 or more days away. One question, one tap, an optional note.

The code is a vendored, trimmed copy of the ReadAloud work (tsushanth/ListenAI#202). It has no dependency outside this repo (no
UserSignalKit-Android): the feedback engine is the small `FeedbackPolicy` + `FeedbackEngine`, with the same limits and the same wire
shape that the Supabase `lifecycle` Edge Function already accepts.

## Switches (all must hold; every one is OFF or empty in the default build)

| Switch | Default | Where |
|---|---|---|
| Endpoint compiled in (`LIFECYCLE_BASE_URL`, https only) | empty | `-PlifecycleBaseUrl=https://<ref>.supabase.co/functions/v1/lifecycle` |
| App key compiled in (`LIFECYCLE_APP_KEY`) | empty | `-PlifecycleAppKey=<key>` (for release builds put both in `~/.gradle/gradle.properties`) |
| Flag on: remote `data.lifecycle` from `GET /api/config/features`, else `LIFECYCLE_DEFAULT` | `false` | `-PlifecycleDefault=true` for a test build. The backend does not serve `lifecycle` yet (see `ai-notetaker-backend/src/config/featureFlags.js`), so today only the build flag can turn it on |
| The person's side (`LifecycleGate.permitted`), see "Consent" below | not shown | one-time card at the top of Home, then the menu entry "Anonymous usage data" (a switch) |

With the default build nothing is stored, scheduled or sent: `LifecycleReporter.init` only reads one small preferences file,
WorkManager is not touched, no file is created, no request is made. `LifecycleGateTest` and `LifecyclePolicyTest` pin this.

## Consent: notice-only, opt-in in the EEA, UK and Switzerland

ScribeAI had **no analytics opt-in** before this change (Firebase Analytics, TikTok and Meta SDKs and the app's own event stream run for
everyone), so there was nothing to reuse. Once the flag is on:

- **Outside the EEA, UK and Switzerland:** a one-time, dismissible, **non-blocking** card at the top of Home says in plain words what is sent,
  why, and how to turn it off (OK, or Turn off). The record is **ON by default** from the moment the card is shown (never before), and the
  person can switch it off at any time in the menu under "Anonymous usage data". Turning it off stops the daily job and deletes the install
  id, counters, prompt history and any unsent answers on the phone; it does not delete rows already on the server.
- **Inside them (EEA, UK, Switzerland; also Guernsey, Jersey, Isle of Man and the EU's outermost regions with their own country code), or
  when the country cannot be told:** the same card has **Allow / Not now** and stays until the person chooses. **Nothing is sent until
  Allow.** Not now keeps it off; it can be switched on later in the menu. Changed wording (`WORDING_VERSION`) asks again.
- **Which region:** the device's own signals, no permission needed: locale country, SIM country, network country (`OptInRegion`). Any
  one of them in the list means inside; **no valid country at all means inside** (fails closed). A US phone with a French SIM or
  roaming in Germany counts as inside. A tablet with no SIM is judged by its locale. The region is re-evaluated at every start, so a
  person who moves into the region stops sending until they tap Allow.
- The heartbeat's `basis` field records the path: `notice_only` or `opt_in`.

## Exactly what is sent

**Heartbeat**, `POST {base}/v1/heartbeat`, header `X-Report-Key`, under 500 bytes, once per UTC day:

| Field | Value | Source |
|---|---|---|
| `app` | `scribeai` | constant |
| `iid` | random UUID made on the phone | stored in `noBackupFilesDir`, so a restore to a new phone makes a new one |
| `ver`, `vc` | app version name and code | `BuildConfig` |
| `os` | Android API level | `Build.VERSION.SDK_INT` |
| `model` | phone model, 48 chars max | `Build.MODEL` |
| `country`, `lang` | the phone's locale region and language (not location) | `Locale.getDefault()` |
| `installed_day` | day the app was installed, day precision | `PackageInfo.firstInstallTime` |
| `sessions` | number of cold starts counted since the person said yes | local counter |
| `last_screen` | route name only, e.g. `home`, `youtube`, `note` (no arguments, no ids) | navigation |
| `last_error` | a fixed code: the failing flow's name (e.g. `upload_pdf`) or `yt_<reason>` (e.g. `yt_no_captions`) | `ScribeAISignals.errorCode` |
| `basis` | `lifecycle_opt_in` | constant |

`HeartbeatTest` pins this key list; both notice texts name each item (`LifecyclePolicyTest`).

**Question answers**, `POST {base}/v1/signal`: the chosen option id, the optional note the person typed (500 characters max), the
same random id, app version, API level, language tag, install age in a coarse bucket (`0`, `1`, `2-3`, `4-7`, `8-14`, `15-30`,
`31+`), and the screen and error code above. Plus aggregate counters (`shown`, `answered`, `dismissed`, `ignored`) with no id and no text.

**Never sent by this feature**: note text, transcripts, recordings, files, scans, YouTube links, email address, account id, advertising id,
IP address stored by us (the server function does not store it), contacts, location.

## Where the questions come from (the app's real failure points)

| Trigger id | When | Hook |
|---|---|---|
| `youtube_failed` | a YouTube link gave no note: no captions or transcript, transcript error, server error, app error, unknown. Not for the person's own mistakes (bad link), usage allowances, an expired session, "still writing" or no signal | `AnalyticsService.trackYoutubeResult` (the one place every link result passes) |
| `upload_failed` | recording, PDF, scan or transcription failed | `ErrorReportingService.reportError` (the existing handled-failure path) |
| `generation_failed` | summary, quiz, flashcards, podcast, diagram, infographic, mind map, read aloud or chat failed | same |
| `return_after_inactivity` | first open after 14 or more days away, on a calm screen, 10 s after start | `MainActivity` cold start |

Sign-in, sign-up, billing, sign-out, list loading and note deletion failures never ask; they only set `last_error`.

Limits (`FeedbackLimits`, tested): one question per app session; 3 days between questions; 10 s quiet after the app opens; a question
is shown 1.5 s after the failure so the person sees the app's own error first; never on the recording, sign-in, sign-up or
onboarding screens; never while the app is in the background; "Not now" snoozes that question 14 days and after 2 it is gone;
"Don't ask again" silences all; an answered question is not asked again; at most 2 shows per failure question and 1 for "welcome back".
The server also caps 5 answers per install per 7 days and per-app daily totals.

## Reboots (decided 2026-12-11: allowed)

WorkManager adds `RECEIVE_BOOT_COMPLETED` and `FOREGROUND_SERVICE` to the merged manifest. Owner decision: `RECEIVE_BOOT_COMPLETED` is
ALLOWED (declared explicitly, a normal permission with no prompt and no Data safety entry) so the daily check-in is rescheduled after a
reboot and a person who reboots and does not open the app is not mistaken for a leaver. `FOREGROUND_SERVICE` stays removed with
`tools:node="remove"` (no foreground work). `LifecyclePolicyTest` pins both. The Play permission list gains one normal permission.

Checked on a Samsung S22 (2026-12-12): the permission alone does not bring the job back. WorkManager 2.9.1 does not persist its
JobScheduler jobs, and its own boot receiver is only enabled after a later process start, so a reboot right after the first run left no job
and no process. `lifecycle/BootReceiver` (declared disabled; `LifecycleReporter` enables it only while the record is being kept and disables it
when it is off) starts the process at boot, `Application.onCreate` re-queues the work, and with it the job was back about 50 s after boot
without opening the app, and ran its heartbeat. With the flag off or capture off the receiver is disabled and nothing starts at boot.

## Delete my usage data (decided 2026-12-11)

Menu > Anonymous usage data, next to the switch, only while capture is on: shows the install id (selectable, to copy or email us), asks
to confirm, then `POST {base}/v1/delete {"app","iid"}` with `X-Report-Key`. The server deletes the install row and every answer for that
id, answers 200 (also on a repeat, so it is idempotent) and refuses the id afterwards (HTTP 410 `{"ok":false,"deleted":true}` on the
heartbeat and on answers). Only when the server confirms does the app switch capture off (`LifecycleReporter.setConsent(false)`, which
wipes the local id, counters and queued answers). A failure changes nothing and can be retried. A 410 on the heartbeat or an answer
does the same, so an id deleted by email also stops sending. Switching on again later creates a new random id with no link to the old
one. Not covered: aggregate counts that carry no install id. Owner-only path by id: `sql/admin_delete_by_install_id.sql` in the report
folder. Strings `lifecycle_delete_*` in English and all shipped locales (machine-translated, no native read).

## Before the flag is turned on

1. Owner: say go. Nothing has been applied: no database change, no app registered in Supabase.
2. Register `scribeai` (platform `android`) in `app_lifecycle.apps` with its own key (sha256 of the key in `key_hash`); put
   `lifecycleBaseUrl` and `lifecycleAppKey` in `~/.gradle/gradle.properties` for the release build; build with `-PlifecycleDefault=true`
   (or add a `lifecycle` flag to the backend so it can be switched, and switched off, without a release).
3. Native read of the machine-written translations of the notice texts and the questions (75 language folders).
4. Update the Play Data safety form and the privacy page (text below) in the same release; the privacy source is
   `web-app/src/app/(marketing)/privacy/page.tsx`.
5. Run it once on the phone: the notice card (both variants: set a US and a German locale/SIM), the menu switch, a forced failure question, the WorkManager job. Only JVM unit tests and
   compiles have run.
6. A "delete my usage data" path (by install id) does not exist, and the install id is not shown to the person. The retention numbers
   below depend on the server purge function (`app_lifecycle_purge`) being called daily; confirm that is wired.

## Play Data safety answers (draft; the form's exact wording changes, check it in Play Console)

Applies once the flag is on. Everything here is in addition to what the form already says for Firebase Analytics, the TikTok and
Meta SDKs and the failure reporter.

| Data | Play type (best match) | Collected | Shared | Optional | Purposes |
|---|---|---|---|---|---|
| Random install id (daily record and answers) | Device or other IDs | Yes | No (stored by Supabase, our processor) | Yes: can be turned off in the menu; in the EEA, UK and Switzerland nothing is sent until Allow | Analytics; App functionality (fixing problems) |
| Last screen, number of app opens | App activity: App interactions | Yes | No | Yes | Analytics |
| Last error code | App info and performance: Diagnostics | Yes | No | Yes | Analytics; App functionality |
| App version, phone model, Android version, language, install day | App info and performance: Diagnostics (model and OS are not a separate Play type in my reading) | Yes | No | Yes | Analytics |
| Answer choice to a question | App activity: Other actions | Yes, only if the person answers | No | Yes | App functionality; Analytics |
| Optional typed note | App activity: Other user-generated content | Yes, only if typed | No | Yes | App functionality |
| Country | Not Location: it is the phone's region setting, not a position, and the server does not store the IP address | n/a | n/a | n/a | n/a |

- Data encrypted in transit: Yes (https only; the release network config blocks cleartext).
- Users can request deletion: Yes, in the app (menu > Anonymous usage data > Delete my usage data) and by email with the install id;
  the privacy text says how. Records also expire (installs 400 days after the last daily record, answers 540 days). Aggregate counts
  with no install id are not deletable and are not personal data.
- Not sold, not used for advertising: Yes for this data.
- "Optional": the Play form has no per-region answer. Outside the EEA/UK/CH the record is on by default (after a notice) and can be switched off in the menu; inside, nothing is sent until Allow. I would declare it optional, with the in-app switch as the control. Confirm that reading before submitting.
- Consistency check: the notice and Allow texts, this table, the privacy text and `HeartbeatPayload.KEYS` must list the same fields.

## Privacy page text (draft for scribeai.online/privacy, publish with the flag; not applied)

Add a bullet under "Analytics" in the information-we-collect list, and a short section:

> **Anonymous usage record (Android app).** The Android app sends our own server, about once a day, a short record: a random ID made on
> your phone (not linked to your account, name or email), the app version, your phone model, Android version, the country and language
> from your phone settings, the day you installed the app, how many times you opened the app, and the last screen you used and the last
> error code. We use it to find and fix problems and to see which features are used. It never includes your notes, recordings, files, links
> or text. If the app asks you a question about a problem, your choice and the optional note you type are sent with the same random ID, so
> please do not put personal details in the note. Outside the European Economic Area, the United Kingdom and Switzerland, the app tells you
> about this once and then sends the record unless you turn it off; in those regions the app sends it only if you tap Allow. In both
> cases you can change your mind at any time in the app menu under "Anonymous usage data"; turning it off stops it and deletes the ID and
> counters on your phone. The same screen shows your install ID and has "Delete my usage data", which deletes the daily record and every
> answer stored under that ID from our server and turns the record off; you can also email us your install ID and we will do it. Counts
> that carry no install ID (for example how many installs sent a record per app version per day) are not removed. Otherwise daily
> records are deleted automatically 400 days after the last one, and answers 540 days after they were sent.
> The records are stored with Supabase, our database provider. We do not sell this data or use it for advertising.

Also list "Supabase (accounts, storage and anonymous usage records)" in the Service Providers sentence only if it does not already say so
(it already names Supabase for accounts and storage).

## Tests

`./gradlew :app:testDebugUnitTest` (JVM only). New tests are in `app/src/test/java/com/kreativekoala/scribeai/lifecycle/`: recorder and
file store, heartbeat payload and sender, gate, region and consent logic (both paths, the EEA/UK/CH gate, fail-closed unknown country, flag-off inertness), feedback policy, engine, outbox and wire shape, the failure-point
mapping, and source-reading guards (default build has no endpoint or key, manifest permissions, notice texts name the fields).
Existing guards still apply: `LocalizationParityTest` (every string in every language) and the hard-coded UI string guard.
