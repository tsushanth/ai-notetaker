# Play in-app update prompt (flexible)

What it does: when the app was installed from Google Play and a newer version has been out for at least 2 days, the app asks Play to
offer the update. Play shows its own dialog; nothing downloads unless the person taps Update. When the download finishes, an
"Update ready" snackbar with a Restart action appears (and again on the next resume while the update is still waiting).

Rules (pure code in `update/UpdatePromptPolicy.kt`, unit-tested in `UpdatePromptPolicyTest`):

- Installer must be `com.android.vending`. Debug, sideloaded and other-store builds never prompt.
- Update available, flexible type allowed by Play, `clientVersionStalenessDays` >= 2 (unknown counts as eligible).
- The same version code is offered at most once every 7 days (SharedPreferences `inapp_update_prefs`).
- `canInterrupt` must be true: onboarding finished and nothing holds `UpdateInterruptGuard` (the recording screen holds it while
  recording, paused, reviewing or processing).
- IMMEDIATE (blocking) is never used unless `UpdatePromptPolicy.ALLOW_IMMEDIATE` is set to true in code and Play marks the release priority 4 or 5.

Events (existing `AnalyticsService`, property `version_code` only): `update_prompt_shown`, `update_accepted`, `update_downloaded`, `update_completed`.

Testing: in-app updates only work on builds installed from Play. Install an older build through internal app sharing or the internal test
track (Google's documented way), then make a newer version code available the same way and open the older build. Play reports a brand-new
version as 0 days old, so the 2-day rule would hide the prompt: for a quick check, upload the older test build with
`MIN_STALENESS_DAYS = 0`. Debug builds from Android Studio do nothing by design (installer is not Play). The real Play flow was not
exercised when this was written; only the decision rules are covered by unit tests.
