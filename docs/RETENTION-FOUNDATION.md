# Retention foundation (Android)

Shared base for four additive features: (A) follow YouTube channels, (B) library, (C) save-for-later queue and digest,
(D) share cards. With every flag off the app behaves exactly as before.

## 1. Feature flags

| Flag (Android `RetentionFlag`) | Server key in `GET /api/config/features` | Backend variable | Feature |
|---|---|---|---|
| `CHANNEL_FOLLOW` | `retention_channel_follow` | `FEATURE_RETENTION_CHANNEL_FOLLOW` | A follow channels |
| `LIBRARY` | `retention_library` | `FEATURE_RETENTION_LIBRARY` | B library |
| `SAVE_QUEUE` | `retention_save_queue` | `FEATURE_RETENTION_SAVE_QUEUE` | C queue and digest |
| `SHARE_CARD` | `retention_share_card` | `FEATURE_RETENTION_SHARE_CARD` | D share card |

How it works: the backend reads the variables at request time (`ai-notetaker-backend/src/config/featureFlags.js`, values `1`,
`true`, `on`, `yes` are on, anything else or unset is off) and returns them with the existing flags. The app stores the
last answer with its time (`retention/RetentionFlags.kt`).

Fail closed on the device: off until a literal `true` arrives; an answer older than 24 h counts as off; a failed fetch changes
nothing and never extends an old answer; an older server without the keys switches everything off. The app asks again every
time it comes to the front, at most every 30 minutes.

**Turn on** (needs the owner; never done by the foundation PR):

    flyctl secrets set FEATURE_RETENTION_LIBRARY=1 -a ai-notetaker-backend      # adding a NEW secret; restarts the app
    # or, without a secret, in ai-notetaker-backend/fly.toml [env]: FEATURE_RETENTION_LIBRARY = "1", then flyctl deploy

**Turn off (kill switch, no app release):** `flyctl secrets set FEATURE_RETENTION_LIBRARY=0 -a ai-notetaker-backend`
(or `flyctl secrets unset FEATURE_RETENTION_LIBRARY`, which needs owner approval per the repo rules). Phones stop showing
the feature at their next fetch (at most about 30 minutes while open, next launch otherwise) and always within 24 h even if
they cannot reach the server.

**Local testing on a debug build** (release builds ignore this, tested): write
`/data/data/com.kreativekoala.scribeai/shared_prefs/retention_flag_overrides.xml`. The app's data folder cannot be
written directly, and a one-line `run-as ... sh -c "echo ..."` fails on quoting, so push the file to a shared folder
first and copy it in with `run-as` (this is the version verified on a Pixel 9 Pro):

    # 1. create retention_flag_overrides.xml on your computer with this content:
    #    <?xml version='1.0' encoding='utf-8' standalone='yes' ?><map><boolean name="retention_library" value="true" /></map>
    adb push retention_flag_overrides.xml /data/local/tmp/
    adb shell "run-as com.kreativekoala.scribeai cp /data/local/tmp/retention_flag_overrides.xml shared_prefs/"
    adb shell am force-stop com.kreativekoala.scribeai   # then open the app again

    # remove all overrides again:
    adb shell "run-as com.kreativekoala.scribeai rm shared_prefs/retention_flag_overrides.xml"
    adb shell rm /data/local/tmp/retention_flag_overrides.xml

`value="false"` forces a flag off. Use one `<boolean>` line per flag (`retention_channel_follow`, `retention_library`,
`retention_save_queue`, `retention_share_card`).

Read in code: `RetentionFlags.isEnabled(RetentionFlag.LIBRARY)`; in Compose `val on by RetentionFlags.enabled.collectAsState()`.
Gate the entry point of your feature on it, and re-check before doing background work.

## 2. Events

All new events are `rt_<feature>_<step>` through the existing path (`AnalyticsService.trackEvent` -> `/api/analytics/batch`
-> `analytics_events`). Use only this helper:

    trackFeature(feature: String, step: String, ok: Boolean? = null, error: String? = null, extra: Map<String, Any>? = null)

`trackFeature("follow", "added", ok = true)` sends `rt_follow_added` with `{feature, step, ok}`. A failure is the same
event with `ok = false, error = "<short_code>"`. Steps that do work that can fail carry `ok`; "it happened" steps (opened,
clicked, shown) do not, and are never counted as failures. `error` is a short machine code, never a URL, title, email or
note text. Use `RetentionAnalytics.reason(throwable)` for exceptions. Features: follow, library, queue, share, digest are
the ones the admin page groups; `notification` and `notification_permission` are reserved for the budget.

Core events (sent by `AnalyticsService`, shapes in `retention/CoreEvents.kt`):

| Event | When | Properties |
|---|---|---|
| `app_open` | every time the app comes to the front (same moment as `session_start`) | `days_since_install`, `days_since_last_open` (-1 on the first open ever), `session_number`. Whole calendar days on the phone's clock |
| `summary_started` | the tap that requests a YouTube summary | `source_type`, `entry_source` |
| `summary_completed` | that request produced a note | `source_type`, `entry_source` |
| `summary_failed` | that request failed | `source_type`, `entry_source`, `reason` (server code or `no_connection`, `timeout`, `network`, `ssl`, `app_error` ...), `status` when known |
| `summary_pending` | the server accepted it and finishes later (not a failure) | `source_type`, `entry_source` |

Every `summary_started` ends in exactly one of completed, failed, pending. A link the phone refuses before sending
(`refused_in_app`) never started. The older events (`youtube_processed`, `youtube_result`, ...) are unchanged.

## 3. Notification budget

    NotificationBudget.tryAcquire(source: NotificationSource): BudgetDecision   // BudgetDecision(granted, reason)

Call right before building a notification; post only when `granted`. Sources: `NotificationSource.FOLLOW`, `.DIGEST`
(channels `rt_follow`, `rt_digest`, created only while that source's flag is on). Rules: flag on and fresh, master switch
on, source switch on, fewer than 3 unopened notifications in a row from that source, Android notification permission
allowed and channel not blocked, not 21:00 to 07:59 on the phone's clock, and no other notification from any source today
(local day). Deny reasons: `flag_off master_off source_off backed_off no_permission channel_blocked quiet_hours daily_cap`.
Every grant is `rt_notification_acquired {source}`, every deny `rt_notification_denied {source, reason}` (once per source and
reason per day).

Also: `NotificationBudget.release(source)` (granted but nothing shown), `NotificationBudget.markIntent(intent, source)` on the
Intent the notification opens (MainActivity then calls `onAppIntent` and resets the back-off, event
`rt_notification_opened`), `rememberNotificationPermissionRequest(source) { granted -> }` to ask for the Android 13+
permission in context. The app never asks on its own.

Settings: Menu > "Notifications and suggestions" (master + per-source switches) appears only while at least one source's flag
is on. To add a source: add an enum entry (with its flag) and a row label in `ui/components/NotificationSettingsDialog.kt`.

## 4. Admin metrics and alerts (backend)

`GET /api/admin/retention?days=` (admin allowlist only) returns the cohort return table and the `rt_` feature panels; the
`/admin` page shows them. A scheduled check (`services/retentionHealth.js`) reports a feature whose failure rate in the last hour is
at least 20% with at least 10 outcome events, through the existing app-failure-reporter (`reportFailure`), at most once a day per feature.

**Who is a user in the cohort table:** the install id (`event_data.user_id`, a random id the app creates at first launch and keeps
until uninstall; it survives sign-in and sign-up). Rows without it fall back to the account id (`analytics_events.user_id`).
Installs with no `app_install` event are not in any cohort. Day N = active on exactly the UTC calendar day N after the install day
(active = any `session_start`, `app_open` or `app_launch`). A cohort whose day N has not finished yet shows `-`, not 0%.
Eras: before 2026-11-24, 2026-11-24 to 2026-12-01 (YouTube front door), 2026-12-02 on (new YouTube home), by install date.
