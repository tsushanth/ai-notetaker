package com.kreativekoala.scribeai.update

import com.kreativekoala.scribeai.update.UpdatePromptPolicy.Action
import com.kreativekoala.scribeai.update.UpdatePromptPolicy.Input
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdatePromptPolicyTest {
    private val day = 24L * 60 * 60 * 1000
    private val now = 1_800_000_000_000L

    /** A prompt-worthy input: Play install, update available, 3 days old, never prompted, nothing blocking. */
    private fun input(
        installer: String? = UpdatePromptPolicy.PLAY_INSTALLER,
        available: Boolean = true,
        downloaded: Boolean = false,
        flexible: Boolean = true,
        immediate: Boolean = true,
        priority: Int = 0,
        staleness: Int? = 3,
        code: Int = 99,
        lastVersion: Int = 0,
        lastAt: Long = 0L,
        canInterrupt: Boolean = true,
        allowImmediate: Boolean = false
    ) = Input(
        installerPackage = installer, updateAvailable = available, downloaded = downloaded,
        flexibleAllowed = flexible, immediateAllowed = immediate, priority = priority,
        stalenessDays = staleness, availableVersionCode = code, lastPromptedVersion = lastVersion,
        lastPromptedAtMillis = lastAt, nowMillis = now, canInterrupt = canInterrupt, allowImmediate = allowImmediate
    )


    @Test fun promptsOnTheNormalPath() = assertEquals(Action.START_FLEXIBLE, UpdatePromptPolicy.decide(input()))

    // installer check
    @Test fun sideloadedBuildNeverPrompts() = assertEquals(Action.NONE, UpdatePromptPolicy.decide(input(installer = null)))
    @Test fun otherStoreNeverPrompts() = assertEquals(Action.NONE, UpdatePromptPolicy.decide(input(installer = "com.sec.android.app.samsungapps")))
    @Test fun adbInstallNeverPrompts() = assertEquals(Action.NONE, UpdatePromptPolicy.decide(input(installer = "com.google.android.packageinstaller")))
    @Test fun sideloadedBuildNeverShowsRestartEither() =
        assertEquals(Action.NONE, UpdatePromptPolicy.decide(input(installer = null, downloaded = true)))

    // update availability and type
    @Test fun noUpdateNoPrompt() = assertEquals(Action.NONE, UpdatePromptPolicy.decide(input(available = false)))
    @Test fun flexibleNotAllowedNoPrompt() = assertEquals(Action.NONE, UpdatePromptPolicy.decide(input(flexible = false)))

    // staleness
    @Test fun freshReleaseWaits() {
        assertEquals(Action.NONE, UpdatePromptPolicy.decide(input(staleness = 0)))
        assertEquals(Action.NONE, UpdatePromptPolicy.decide(input(staleness = 1)))
    }
    @Test fun twoDaysOldIsEligible() = assertEquals(Action.START_FLEXIBLE, UpdatePromptPolicy.decide(input(staleness = 2)))
    @Test fun unknownStalenessIsEligible() = assertEquals(Action.START_FLEXIBLE, UpdatePromptPolicy.decide(input(staleness = null)))

    // per-version throttle
    @Test fun sameVersionWithinSevenDaysIsNotOfferedAgain() {
        assertEquals(Action.NONE, UpdatePromptPolicy.decide(input(code = 99, lastVersion = 99, lastAt = now - 1 * day)))
        assertEquals(Action.NONE, UpdatePromptPolicy.decide(input(code = 99, lastVersion = 99, lastAt = now - 7 * day + 1)))
    }
    @Test fun sameVersionAfterSevenDaysIsOfferedAgain() {
        assertEquals(Action.START_FLEXIBLE, UpdatePromptPolicy.decide(input(code = 99, lastVersion = 99, lastAt = now - 7 * day)))
        assertEquals(Action.START_FLEXIBLE, UpdatePromptPolicy.decide(input(code = 99, lastVersion = 99, lastAt = now - 30 * day)))
    }
    @Test fun aNewerVersionIsOfferedEvenIfTheOldOneWasOfferedYesterday() =
        assertEquals(Action.START_FLEXIBLE, UpdatePromptPolicy.decide(input(code = 100, lastVersion = 99, lastAt = now - day)))
    @Test fun clockSetBackDoesNotBlockForever() =
        assertEquals(Action.START_FLEXIBLE, UpdatePromptPolicy.decide(input(code = 99, lastVersion = 99, lastAt = now + 400 * day)))

    // canInterrupt
    @Test fun neverPromptsWhenBusy() = assertEquals(Action.NONE, UpdatePromptPolicy.decide(input(canInterrupt = false)))
    @Test fun neverShowsRestartWhenBusy() = assertEquals(Action.NONE, UpdatePromptPolicy.decide(input(downloaded = true, canInterrupt = false)))

    // already downloaded
    @Test fun downloadedUpdateShowsRestart() = assertEquals(Action.SHOW_RESTART, UpdatePromptPolicy.decide(input(downloaded = true)))
    @Test fun downloadedUpdateIgnoresThrottleAndStaleness() =
        assertEquals(Action.SHOW_RESTART, UpdatePromptPolicy.decide(input(downloaded = true, available = false, staleness = 0, code = 99, lastVersion = 99, lastAt = now)))

    // immediate is off unless switched on in code AND priority >= 4 AND Play allows it
    @Test fun highPriorityStaysFlexibleWhileImmediateIsOff() {
        assertFalse(UpdatePromptPolicy.ALLOW_IMMEDIATE)
        assertEquals(Action.START_FLEXIBLE, UpdatePromptPolicy.decide(input(priority = 5, allowImmediate = UpdatePromptPolicy.ALLOW_IMMEDIATE)))
    }
    @Test fun immediateOnlyWhenSwitchedOnHighPriorityAndAllowed() {
        assertEquals(Action.START_IMMEDIATE, UpdatePromptPolicy.decide(input(priority = 4, allowImmediate = true)))
        assertEquals(Action.START_FLEXIBLE, UpdatePromptPolicy.decide(input(priority = 3, allowImmediate = true)))
        assertEquals(Action.START_FLEXIBLE, UpdatePromptPolicy.decide(input(priority = 5, immediate = false, allowImmediate = true)))
    }
    @Test fun immediateStillRespectsBusyAndInstaller() {
        assertEquals(Action.NONE, UpdatePromptPolicy.decide(input(priority = 5, allowImmediate = true, canInterrupt = false)))
        assertEquals(Action.NONE, UpdatePromptPolicy.decide(input(priority = 5, allowImmediate = true, installer = null)))
    }

    // completion event
    @Test fun completedOnlyWhenRunningAtLeastAcceptedVersion() {
        assertTrue(UpdatePromptPolicy.updateCompleted(acceptedVersion = 99, runningVersionCode = 99))
        assertTrue(UpdatePromptPolicy.updateCompleted(acceptedVersion = 99, runningVersionCode = 105))
        assertFalse(UpdatePromptPolicy.updateCompleted(acceptedVersion = 99, runningVersionCode = 98))
        assertFalse(UpdatePromptPolicy.updateCompleted(acceptedVersion = 0, runningVersionCode = 98))
    }
}
