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

    private fun consentBody(): String {
        val root = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(appFile("src/main/res/values/strings.xml")).documentElement
        val list = root.getElementsByTagName("string")
        for (i in 0 until list.length) (list.item(i) as Element).let { if (it.getAttribute("name") == "lifecycle_consent_body") return it.textContent }
        error("lifecycle_consent_body missing")
    }

    @Test fun `the default build has no endpoint, no key and the flag off`() {
        val gradle = appFile("build.gradle.kts").readText()
        assertTrue(gradle.contains("""buildConfigField("boolean", "LIFECYCLE_DEFAULT", (project.findProperty("lifecycleDefault") as String?) ?: "false")"""))
        assertTrue(gradle.contains("""\"${'$'}{(project.findProperty("lifecycleBaseUrl") as String?) ?: ""}\""""))
        assertTrue(gradle.contains("""\"${'$'}{(project.findProperty("lifecycleAppKey") as String?) ?: ""}\""""))
        // nothing in the repo may carry a real endpoint or key as a default
        assertFalse(Regex("""https://[a-z0-9]{12,}\.supabase\.co""").containsMatchIn(gradle))
        val sources = appFile("src/main/java").walkTopDown().filter { it.isFile && it.extension == "kt" }.filter { it.readText().contains("supabase.co/functions") }.map { it.name }.toList()
        assertTrue("endpoint hard-coded in $sources", sources.isEmpty())
    }

    @Test fun `the manifest keeps the permission list unchanged by removing what WorkManager adds`() {
        val manifest = appFile("src/main/AndroidManifest.xml").readText()
        for (p in listOf("RECEIVE_BOOT_COMPLETED", "FOREGROUND_SERVICE")) {
            assertTrue(p, Regex("""<uses-permission\s+android:name="android\.permission\.$p"\s+tools:node="remove"\s*/>""").containsMatchIn(manifest))
        }
    }

    @Test fun `all lifecycle network calls go through the one sender, to a path the server knows`() {
        val dir = appFile("src/main/java/com/kreativekoala/scribeai/lifecycle")
        val paths = dir.walkTopDown().filter { it.extension == "kt" }.flatMap { f -> Regex("""LifecycleSender\([^)]*"(\w+)"""").findAll(f.readText()).map { it.groupValues[1] } }.toSet()
        assertEquals(setOf("heartbeat", "signal"), paths)
        // no other network client in the package
        for (f in dir.walkTopDown().filter { it.extension == "kt" && it.name != "Heartbeat.kt" })
            assertFalse("${f.name} opens its own connection", f.readText().let { it.contains("HttpURLConnection") || it.contains("OkHttp") })
    }

    @Test fun `the consent text names everything the heartbeat sends, what for, how often and how to turn it off`() {
        val body = consentBody().lowercase()
        for (item in listOf(
            "random app id", "app version", "phone model", "android version", "country", "language", "the day you installed the app", "how many times you opened the app", "last screen or error code",
            "once a day", "find and fix problems", "never includes your notes, recordings, files or links", "your answer", "optional note", "turn this off at any time", "anonymous usage data",
        )) assertTrue("consent text must say: $item", body.contains(item))
        // every field of the payload is covered by one of the phrases above
        assertEquals(setOf("app", "iid", "ver", "vc", "os", "model", "sessions", "basis", "country", "lang", "installed_day", "last_screen", "last_error"), HeartbeatPayload.KEYS)
    }
}
