# Install lifecycle record + feedback questions (OFF by default)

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
| The person tapped Allow on the current wording (`LifecycleGate.WORDING_VERSION`) | not asked | dialog on Home, then the menu entry "Anonymous usage data" |

With the default build nothing is stored, scheduled or sent: `LifecycleReporter.init` only reads one small preferences file,
WorkManager is not touched, no file is created, no request is made. `LifecycleGateTest` and `LifecyclePolicyTest` pin this.

ScribeAI had **no analytics opt-in** before this change (Firebase Analytics, TikTok and Meta SDKs and the app's own event stream
run for everyone), so there was nothing to reuse: this is its own opt-in, shown only while the flag is on, with equal-weight
Allow / No thanks, and re-asked if the wording version changes. Turning it off (menu, or No thanks) cancels the daily work and
deletes the on-phone record, prompt history and any unsent answers. It does not delete rows already on the server.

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

`HeartbeatTest` pins this key list; the consent text names each item (`LifecyclePolicyTest`).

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

## Reboots (decision needed)

WorkManager adds `RECEIVE_BOOT_COMPLETED` and `FOREGROUND_SERVICE` to the merged manifest. To keep the permission list exactly as it
is, both are removed with `tools:node="remove"` (`LifecyclePolicyTest`; the merged permission list was diffed before and after:
identical). The cost: after a phone reboot the daily job is not re-queued until the app is opened again (the cold start re-queues
it and nudges one run). A person who reboots and then does not open the app looks "gone" until they do. Allowing
`RECEIVE_BOOT_COMPLETED` (a normal permission, no prompt, no Data safety entry) removes that blind spot but adds a line to the Play
permission list. Owner call.

## Before the flag is turned on

1. Owner: say go. Nothing below the line "applied by me" has been done: no database change, no app registered in Supabase.
2. Register `scribeai` (platform `android`) in `app_lifecycle.apps` with its own key (sha256 of the key in `key_hash`); put
   `lifecycleBaseUrl` and `lifecycleAppKey` in `~/.gradle/gradle.properties` for the release build; build with `-PlifecycleDefault=true`
   (or add a `lifecycle` flag to the backend so it can be switched, and switched off, without a release).
3. Native read of the machine-written translations of the consent text and the questions (74 language folders).
4. Update the Play Data safety form and the privacy page (text below) in the same release; the privacy source is
   `web-app/src/app/(marketing)/privacy/page.tsx`.
5. Run it once on the phone: the consent dialog, the menu entry, a forced failure question, the WorkManager job. Only JVM unit tests and
   compiles have run.
6. A "delete my usage data" path (by install id) does not exist, and the install id is not shown to the person. The retention numbers
   below depend on the server purge function (`app_lifecycle_purge`) being called daily; confirm that is wired.

## Play Data safety answers (draft; the form's exact wording changes, check it in Play Console)

Applies once the flag is on. Everything here is in addition to what the form already says for Firebase Analytics, the TikTok and
Meta SDKs and the failure reporter.

| Data | Play type (best match) | Collected | Shared | Optional | Purposes |
|---|---|---|---|---|---|
| Random install id (daily record and answers) | Device or other IDs | Yes | No (stored by Supabase, our processor) | Yes: only after Allow; can be turned off in the menu | Analytics; App functionality (fixing problems) |
| Last screen, number of app opens | App activity: App interactions | Yes | No | Yes | Analytics |
| Last error code | App info and performance: Diagnostics | Yes | No | Yes | Analytics; App functionality |
| App version, phone model, Android version, language, install day | App info and performance: Diagnostics (model and OS are not a separate Play type in my reading) | Yes | No | Yes | Analytics |
| Answer choice to a question | App activity: Other actions | Yes, only if the person answers | No | Yes | App functionality; Analytics |
| Optional typed note | App activity: Other user-generated content | Yes, only if typed | No | Yes | App functionality |
| Country | Not Location: it is the phone's region setting, not a position, and the server does not store the IP address | n/a | n/a | n/a | n/a |

- Data encrypted in transit: Yes (https only; the release network config blocks cleartext).
- Users can request deletion: answer truthfully. There is no in-app way to delete these records today; they expire (installs 400 days
  after the last daily record, answers 540 days). Do not tick "Yes" until a deletion path exists.
- Not sold, not used for advertising: Yes for this data.
- Consistency check: the consent text, this table, the privacy text and `HeartbeatPayload.KEYS` must list the same fields.

## Privacy page text (draft for scribeai.online/privacy, publish with the flag; not applied)

Add a bullet under "Analytics" in the information-we-collect list, and a short section:

> **Anonymous usage record (Android app, optional).** If you choose Allow when the Android app asks, the app sends our own server,
> about once a day, a short record: a random ID made on your phone (not linked to your account, name or email), the app version, your
> phone model, Android version, the country and language from your phone settings, the day you installed the app, how many times you
> opened the app, and the last screen you used and the last error code. We use it to find and fix problems and to see which features
> are used. It never includes your notes, recordings, files, links or text. If the app asks you a question about a problem, your
> choice and the optional note you type are sent with the same random ID, so please do not put personal details in the note. You can
> turn this off at any time in the app menu under "Anonymous usage data"; that stops it and deletes the ID and counters on your phone.
> Daily records are deleted automatically 400 days after the last one, and answers 540 days after they were sent. The records are stored
> with Supabase, our database provider. We do not sell this data or use it for advertising.

Also list "Supabase (accounts, storage and anonymous usage records)" in the Service Providers sentence only if it does not already say so
(it already names Supabase for accounts and storage).

## Tests

`./gradlew :app:testDebugUnitTest` (JVM only). New tests are in `app/src/test/java/com/kreativekoala/scribeai/lifecycle/`: recorder and
file store, heartbeat payload and sender, gate and consent logic, feedback policy, engine, outbox and wire shape, the failure-point
mapping, and source-reading guards (default build has no endpoint or key, manifest permissions, consent text names the fields).
Existing guards still apply: `LocalizationParityTest` (every string in every language) and the hard-coded UI string guard.
