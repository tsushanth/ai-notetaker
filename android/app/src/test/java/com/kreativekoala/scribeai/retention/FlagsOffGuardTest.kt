package com.kreativekoala.scribeai.retention

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/**
 * With every retention flag off the app must do what it did before this foundation was added. These tests pin the places where the
 * foundation touches existing behaviour: what the manifest declares, what the menu shows, what the notification gate allows, what
 * the release build does. The screenshot comparison on a phone is android/scripts/flags-off-compare.sh.
 */
class FlagsOffGuardTest {
    private fun appFile(path: String): File =
        listOf(File(path), File("app/$path"), File("android/app/$path")).firstOrNull { it.exists() }
            ?: error("cannot find $path from ${File(".").absolutePath}")

    private fun manifest(): Element =
        DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(appFile("src/main/AndroidManifest.xml")).documentElement

    private fun Element.names(tag: String): List<String> {
        val out = ArrayList<String>()
        val l = getElementsByTagName(tag)
        for (i in 0 until l.length) out += (l.item(i) as Element).getAttribute("android:name")
        return out
    }

    @Test
    fun theManifestAddsOnePermissionAndNoComponents() {
        val m = manifest()
        // Permissions on main (58.37): everything except POST_NOTIFICATIONS, which is the only one this foundation adds.
        assertEquals(
            listOf(
                "android.permission.CAMERA", "android.permission.ACCESS_NETWORK_STATE", "android.permission.INTERNET",
                "android.permission.RECORD_AUDIO", "android.permission.POST_NOTIFICATIONS", "com.google.android.gms.permission.AD_ID",
                "android.permission.READ_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE",
            ),
            m.names("uses-permission")
        )
        // No new activity, service, receiver or provider: nothing can start by itself.
        assertEquals(listOf(".MainActivity", ".PasswordResetLinkActivity"), m.names("activity"))
        assertTrue(m.names("service").isEmpty())
        assertTrue(m.names("receiver").isEmpty())
        assertEquals(listOf("androidx.core.content.FileProvider"), m.names("provider"))
    }

    @Test
    fun theShareTargetAndLauncherFiltersAreUntouched() {
        val text = appFile("src/main/AndroidManifest.xml").readText()
        assertTrue(text.contains("android.intent.action.SEND"))
        assertTrue(text.contains("""android:mimeType="text/plain""""))
        assertTrue(text.contains("""android:launchMode="singleTop""""))
    }

    @Test
    fun releaseBuildsAreNeverMinified() {
        val gradle = appFile("build.gradle.kts").readText()
        val release = gradle.substringAfter("release {").substringBefore("debug {")
        assertTrue(release.contains("isMinifyEnabled = false"))
        assertTrue(release.contains("isShrinkResources = false"))
        assertTrue(!gradle.contains("isMinifyEnabled = true"))
    }

    @Test
    fun theMenuEntryIsOnlyShownWhileAFlagThatCanNotifyIsOn() {
        val home = appFile("src/main/java/com/kreativekoala/scribeai/ui/screens/HomeScreen.kt").readText()
        assertTrue(home.contains("if (retentionFlagsOn.isNotEmpty() && NotificationBudget.visibleSources().isNotEmpty())"))
        // and while every flag is off, there is nothing to show
        RetentionFlags.setForTest(emptySet(), 0L)
        assertTrue(RetentionFlags.current().isEmpty())
        assertTrue(NotificationBudget.visibleSources().isEmpty())
    }

    @Test
    fun noChannelOrNotificationIsPossibleWhileFlagsAreOff() {
        for (source in NotificationSource.values()) {
            val env = BudgetEnv(flagOn = RetentionFlags.isEnabled(source.flag), permissionGranted = true, channelBlocked = false,
                nowLocal = java.time.LocalDateTime.of(2026, 12, 9, 12, 0))
            val (decision, _) = BudgetRules.acquire(BudgetState(), source, env)
            assertEquals(false, decision.granted)
            assertEquals(DenyReason.FLAG_OFF, decision.reason)
        }
    }

    @Test
    fun anIntentWithoutOurExtraIsIgnored() {
        NotificationBudget.onAppIntent(null) // MainActivity calls this for every Intent: it must do nothing for the usual ones
    }

    @Test
    fun startupHooksAreTheFewLinesWeExpect() {
        val main = appFile("src/main/java/com/kreativekoala/scribeai/MainActivity.kt").readText()
        assertEquals(2, Regex("NotificationBudget\\.onAppIntent").findAll(main).count())
        assertEquals(1, Regex("RetentionFlags\\.refreshIfDue").findAll(main).count())
        val ff = appFile("src/main/java/com/kreativekoala/scribeai/utils/FeatureFlags.kt").readText()
        assertEquals(1, Regex("RetentionFlags\\.record").findAll(ff).count())
    }
}
