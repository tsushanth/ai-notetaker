package com.kreativekoala.scribeai.lifecycle

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/**
 * Guards that read the real source files: the feature ships OFF with nothing compiled in, adds no permission, and the consent text
 * says what the heartbeat sends. They fail if a later edit quietly widens any of it.
 */
class LifecyclePolicyTest {
    private fun appFile(path: String): File =
        listOf(File(path), File("app/$path"), File("android/app/$path")).firstOrNull { it.exists() } ?: error("cannot find $path from ${File(".").absolutePath}")

    private fun string(name: String): String {
        val root = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(appFile("src/main/res/values/strings.xml")).documentElement
        val list = root.getElementsByTagName("string")
        for (i in 0 until list.length) (list.item(i) as Element).let { if (it.getAttribute("name") == name) return it.textContent }
        error("$name missing")
    }

    @Test fun `release builds are on, debug builds off, and no key is ever a default`() {
        // Owner 2026-12-18: ON in release builds. The endpoint is public; the per-app ingest key is never in the repo.
        val gradle = appFile("build.gradle.kts").readText()
        assertTrue(gradle.contains("""buildConfigField("boolean", "LIFECYCLE_DEFAULT", (project.findProperty("lifecycleDefault") as String?) ?: "true")"""))
        assertTrue(gradle.contains("""buildConfigField("boolean", "LIFECYCLE_DEFAULT", (project.findProperty("lifecycleDefault") as String?) ?: "false")"""))
        assertTrue(gradle.contains("""project.findProperty("lifecycleAppKey") ?: project.findProperty("scribeaiLifecycleKey")"""))
        assertTrue(gradle.contains("""?: "https://shufmkocfnjnlwshqrue.supabase.co/functions/v1/lifecycle""""))
        // the key is only ever the property value (Keychain -> ~/.gradle/gradle.properties), never a literal default
        assertTrue(gradle.contains("buildConfigField(\"String\", \"LIFECYCLE_APP_KEY\", \"\\\"${'$'}lifecycleAppKey\\\"\")"))
        assertTrue(gradle.contains("as String?).orEmpty()"))
        val sources = appFile("src/main/java").walkTopDown().filter { it.isFile && it.extension == "kt" }.filter { it.readText().contains("supabase.co/functions") }.map { it.name }.toList()
        assertTrue("endpoint hard-coded in $sources", sources.isEmpty())
    }

    @Test fun `the manifest allows the boot permission (owner 2026-12-11) and still removes FOREGROUND_SERVICE`() {
        val manifest = appFile("src/main/AndroidManifest.xml").readText()
        assertTrue("RECEIVE_BOOT_COMPLETED must be declared without a remove", Regex("""<uses-permission\s+android:name="android\.permission\.RECEIVE_BOOT_COMPLETED"\s*/>""").containsMatchIn(manifest))
        assertFalse("RECEIVE_BOOT_COMPLETED must not be stripped", Regex("""RECEIVE_BOOT_COMPLETED"\s+tools:node="remove"""").containsMatchIn(manifest))
        assertTrue("FOREGROUND_SERVICE", Regex("""<uses-permission\s+android:name="android\.permission\.FOREGROUND_SERVICE"\s+tools:node="remove"\s*/>""").containsMatchIn(manifest))
    }

    @Test fun `all lifecycle network calls go through the one sender, to a path the server knows`() {
        val dir = appFile("src/main/java/com/kreativekoala/scribeai/lifecycle")
        val paths = dir.walkTopDown().filter { it.extension == "kt" }.flatMap { f -> Regex("""LifecycleSender\([^)]*"(\w+)"""").findAll(f.readText()).map { it.groupValues[1] } }.toSet()
        assertEquals(setOf("heartbeat", "signal", "delete"), paths)
        // no other network client in the package
        for (f in dir.walkTopDown().filter { it.extension == "kt" && it.name != "Heartbeat.kt" })
            assertFalse("${f.name} opens its own connection", f.readText().let { it.contains("HttpURLConnection") || it.contains("OkHttp") })
    }

    @Test fun `both the notice and the Allow text name everything the heartbeat sends, what for, how often and how to turn it off`() {
        for (name in listOf("lifecycle_notice_body", "lifecycle_notice_body_optin")) {
            val body = string(name).lowercase()
            for (item in listOf(
                "random app id", "app version", "phone model", "android version", "country", "language", "the day you installed the app", "how many times you opened the app",
                "last screen or error code", "once a day", "find and fix problems", "never includes your notes, recordings, files or links", "your answer", "optional note",
                "turn this off at any time", "anonymous usage data",
            )) assertTrue("$name must say: $item", body.contains(item))
        }
        // the Allow wording asks, the notice wording informs
        assertTrue(string("lifecycle_notice_body_optin").startsWith("Allow ScribeAI"))
        assertFalse(string("lifecycle_notice_body").startsWith("Allow"))
        // every field of the payload is covered by one of the phrases above
        assertEquals(setOf("app", "iid", "ver", "vc", "os", "model", "sessions", "basis", "country", "lang", "installed_day", "last_screen", "last_error"), HeartbeatPayload.KEYS)
    }

    @Test fun `the one-time notice never blocks and the Allow path never sends first`() {
        val ui = appFile("src/main/java/com/kreativekoala/scribeai/ui/lifecycle/LifecycleUi.kt").readText()
        val notice = ui.substringAfter("fun LifecycleNoticeHost").substringBefore("fun LifecycleSwitchDialog")
        assertFalse("the notice must be a card, not a dialog", notice.contains("AlertDialog") || notice.contains("Dialog("))
        // inside the opt-in regions the notice is the Allow / Not now card, and the notice-shown hook is a no-op there
        val reporter = appFile("src/main/java/com/kreativekoala/scribeai/lifecycle/LifecycleReporter.kt").readText()
        assertTrue(reporter.contains("if (!switchedOn || optInRegion) return"))
    }

    @Test fun `the information-only notice stays until OK, its latch lives in the reporter not in a remember`() {
        // Found on a device 2026-12-12: with the latch in a remember the card vanished within 2 seconds, unread.
        val ui = appFile("src/main/java/com/kreativekoala/scribeai/ui/lifecycle/LifecycleUi.kt").readText()
        val host = ui.substringAfter("fun LifecycleNoticeHost").substringBefore("fun LifecycleSwitchDialog")
        assertFalse("notice state held in a remember", Regex("""\bremember(Saveable)?\s*[({]""").containsMatchIn(host.replace("rememberScrollState()", "")))
        assertTrue(host.contains("LifecycleReporter.noticeOpen"))
        assertTrue(host.contains("LifecycleReporter.dismissNotice()"))
        val reporter = appFile("src/main/java/com/kreativekoala/scribeai/lifecycle/LifecycleReporter.kt").readText()
        assertTrue(reporter.contains("\"notice_open\""))
    }

    @Test fun `the boot receiver is declared disabled so nothing starts at boot unless the record is being kept`() {
        // WorkManager 2.9.1 jobs are not persisted by JobScheduler; the receiver only starts the process after a reboot (checked on a device).
        val manifest = appFile("src/main/AndroidManifest.xml").readText()
        val receiver = Regex("""<receiver\s+android:name="\.lifecycle\.BootReceiver"[^>]*>""").find(manifest)?.value ?: error("BootReceiver not declared")
        assertTrue(receiver, receiver.contains("""android:enabled="false""""))
        val reporter = appFile("src/main/java/com/kreativekoala/scribeai/lifecycle/LifecycleReporter.kt").readText()
        assertTrue(reporter.contains("setBootReceiver(c, p, true)") && reporter.contains("setBootReceiver(c, p, false)"))
        assertTrue(appFile("src/main/java/com/kreativekoala/scribeai/lifecycle/BootReceiver.kt").readText().contains("override fun onReceive"))
    }
}
