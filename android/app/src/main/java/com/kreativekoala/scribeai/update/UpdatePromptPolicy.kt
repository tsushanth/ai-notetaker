package com.kreativekoala.scribeai.update

/**
 * Pure decision logic for the Google Play in-app update prompt. No Android or Play classes, so it runs in plain JVM unit tests.
 *
 * Rules:
 * - only builds installed by Google Play (installer com.android.vending) are ever prompted;
 * - a new version must have been out for at least [MIN_STALENESS_DAYS] days as Play reports it (unknown counts as eligible);
 * - the same version code is offered at most once per [REPROMPT_AFTER_MS];
 * - never while [Input.canInterrupt] is false (onboarding, recording, processing);
 * - FLEXIBLE only. An IMMEDIATE (full-screen, blocking) update is possible only when [ALLOW_IMMEDIATE] is switched on in code
 *   AND Play marks the release priority >= [IMMEDIATE_PRIORITY]. It is off by default.
 */
object UpdatePromptPolicy {
    const val PLAY_INSTALLER = "com.android.vending"

    const val MIN_STALENESS_DAYS = 2
    const val REPROMPT_AFTER_MS = 7L * 24 * 60 * 60 * 1000
    const val IMMEDIATE_PRIORITY = 4

    /** Code switch for the blocking flow. Leave false: a blocking update stops the user mid-task. */
    const val ALLOW_IMMEDIATE = false

    enum class Action { NONE, START_FLEXIBLE, START_IMMEDIATE, SHOW_RESTART }

    /**
     * @param installerPackage package that installed this app, null when unknown
     * @param updateAvailable Play reports UPDATE_AVAILABLE
     * @param downloaded Play reports a flexible update already DOWNLOADED and waiting for a restart
     * @param flexibleAllowed Play says a flexible update is allowed for the offered version
     * @param immediateAllowed Play says an immediate update is allowed for the offered version
     * @param priority Play update priority 0..5 set at release time
     * @param stalenessDays days since the new version became available, null if Play does not say
     * @param availableVersionCode version code Play offers
     * @param lastPromptedVersion version code we last prompted for, 0 if never
     * @param lastPromptedAtMillis when we last prompted, 0 if never
     * @param canInterrupt false in states where a prompt would hurt
     */
    data class Input(
        val installerPackage: String?,
        val updateAvailable: Boolean,
        val downloaded: Boolean,
        val flexibleAllowed: Boolean,
        val immediateAllowed: Boolean = false,
        val priority: Int = 0,
        val stalenessDays: Int?,
        val availableVersionCode: Int,
        val lastPromptedVersion: Int,
        val lastPromptedAtMillis: Long,
        val nowMillis: Long,
        val canInterrupt: Boolean,
        val allowImmediate: Boolean = ALLOW_IMMEDIATE
    )

    fun isPlayInstaller(installerPackage: String?): Boolean = installerPackage == PLAY_INSTALLER

    fun decide(i: Input): Action {
        if (!isPlayInstaller(i.installerPackage)) return Action.NONE
        if (!i.canInterrupt) return Action.NONE
        // A finished flexible download is offered again on every resume until the user restarts (not throttled).
        if (i.downloaded) return Action.SHOW_RESTART
        if (!i.updateAvailable) return Action.NONE
        if (i.stalenessDays != null && i.stalenessDays < MIN_STALENESS_DAYS) return Action.NONE
        if (alreadyPrompted(i.availableVersionCode, i.lastPromptedVersion, i.lastPromptedAtMillis, i.nowMillis)) return Action.NONE
        if (i.allowImmediate && i.priority >= IMMEDIATE_PRIORITY && i.immediateAllowed) return Action.START_IMMEDIATE
        return if (i.flexibleAllowed) Action.START_FLEXIBLE else Action.NONE
    }

    /** True when this version code was already offered within the last 7 days. A clock set back (negative age) does not block. */
    fun alreadyPrompted(versionCode: Int, lastPromptedVersion: Int, lastPromptedAtMillis: Long, nowMillis: Long): Boolean {
        if (lastPromptedVersion != versionCode) return false
        val age = nowMillis - lastPromptedAtMillis
        return age in 0 until REPROMPT_AFTER_MS
    }

    /** True once the running build is at least the version the user accepted, i.e. the install finished. */
    fun updateCompleted(acceptedVersion: Int, runningVersionCode: Int): Boolean =
        acceptedVersion > 0 && runningVersionCode >= acceptedVersion
}
