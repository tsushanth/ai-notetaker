package com.kreativekoala.scribeai.lifecycle

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import java.io.IOException
import javax.xml.parsers.DocumentBuilderFactory

class DataDeletionTest {
    private val iid = "11111111-1111-4111-8111-111111111111"

    private class Fake(val code: Int = 200, val boom: Exception? = null) : HttpClient {
        var calls = 0; var url: String? = null; var headers: Map<String, String> = emptyMap(); var body = ""
        override fun post(url: String, headers: Map<String, String>, body: ByteArray, connectTimeoutMs: Int, readTimeoutMs: Int): HttpResponse {
            calls++
            boom?.let { throw it }
            this.url = url; this.headers = headers; this.body = String(body)
            return HttpResponse(code)
        }
    }

    @Test fun `delete posts the app and install id to the delete path with the key`() {
        val c = Fake(200)
        assertEquals(SendOutcome.SENT, LifecycleSender("https://x.supabase.co/functions/v1/lifecycle/", "k123", "delete", c).send(LifecycleDeletion.requestBody(iid)))
        assertEquals("https://x.supabase.co/functions/v1/lifecycle/v1/delete", c.url)
        assertEquals("k123", c.headers["X-Report-Key"])
        val o = JsonParser.parseString(c.body).asJsonObject
        assertEquals(setOf("app", "iid"), o.keySet()); assertEquals("scribeai", o["app"].asString); assertEquals(iid, o["iid"].asString)
    }

    @Test fun `capture switches off only after the server confirms with a 2xx`() {
        var stopped = 0
        fun run(c: Fake) = LifecycleDeletion.deleteMyData(true, iid, { LifecycleSender("https://x.co", "k", "delete", c).send(it) }) { stopped++ }
        assertEquals(DeleteOutcome.DELETED, run(Fake(200)))
        assertEquals(1, stopped)
        for (code in listOf(400, 403, 404, 410, 429, 500, 503)) assertEquals("$code", DeleteOutcome.FAILED, run(Fake(code)))
        assertEquals(DeleteOutcome.FAILED, run(Fake(boom = IOException("offline"))))
        assertEquals("a failed delete must leave capture on so the person can retry", 1, stopped)
        assertEquals(DeleteOutcome.FAILED, LifecycleDeletion.deleteMyData(true, iid, { throw IllegalStateException("x") }) { stopped++ })
        assertEquals(1, stopped)
    }

    @Test fun `deleting twice is fine for the client, the second answer is also a success`() {
        val c = Fake(200)
        assertEquals(DeleteOutcome.DELETED, LifecycleDeletion.deleteMyData(true, iid, { LifecycleSender("https://x.co", "k", "delete", c).send(it) }) {})
        assertEquals(DeleteOutcome.DELETED, LifecycleDeletion.deleteMyData(true, iid, { LifecycleSender("https://x.co", "k", "delete", c).send(it) }) {})
    }

    @Test fun `nothing to delete while capture is off or there is no id, and no request is made`() {
        val c = Fake(); var stopped = 0
        val send = { b: String -> LifecycleSender("https://x.co", "k", "delete", c).send(b) }
        assertEquals(DeleteOutcome.FAILED, LifecycleDeletion.deleteMyData(false, iid, send) { stopped++ })
        assertEquals(DeleteOutcome.FAILED, LifecycleDeletion.deleteMyData(true, null, send) { stopped++ })
        assertEquals(DeleteOutcome.FAILED, LifecycleDeletion.deleteMyData(true, " ", send) { stopped++ })
        assertEquals(0, c.calls); assertEquals(0, stopped)
        assertNull(LifecycleSender.validUrl("", "delete"))
    }

    @Test fun `a 410 means the install was deleted, on a heartbeat or an answer`() {
        assertEquals(SendOutcome.DELETED, LifecycleSender("https://x.co", "k", "heartbeat", Fake(410)).send("{}"))
        assertEquals(SendOutcome.DELETED, LifecycleSender("https://x.co", "k", "signal", Fake(410)).send("{}"))
    }

    @Test fun `heartbeat outcomes - sent and failed keep their back-off, a 410 stops capture and leaves the back-off alone`() {
        val r = LifecycleRecorder(InMemoryLifecycleStore(LifecycleState(installId = iid)))
        var stopped = 0
        val day = 20_000L * MS_PER_DAY
        LifecycleDeletion.afterHeartbeat(SendOutcome.RETRY_LATER, r, day) { stopped++ }
        assertEquals(1, r.snapshot().failures); assertEquals(0, stopped)
        LifecycleDeletion.afterHeartbeat(SendOutcome.SENT, r, day) { stopped++ }
        assertEquals(0, r.snapshot().failures); assertEquals(epochDay(day), r.snapshot().lastHeartbeatDay); assertEquals(0, stopped)
        LifecycleDeletion.afterHeartbeat(SendOutcome.DROP, r, day) { stopped++ }
        assertEquals(1, r.snapshot().failures); assertEquals(0, stopped)
        LifecycleDeletion.afterHeartbeat(SendOutcome.DELETED, r, day + MS_PER_DAY) { stopped++ }
        assertEquals(1, stopped)
    }

    @Test fun `the delete request body carries nothing but the app and the install id`() {
        val b = LifecycleDeletion.requestBody(iid)
        assertTrue(b.length < 120); assertFalse(b.contains("model"))
    }

    private fun res(): File = listOf(File("src/main/res"), File("app/src/main/res"), File("android/app/src/main/res")).first { it.isDirectory }

    @Test fun `every shipped language has the delete strings with the install id placeholder`() {
        val keys = listOf("lifecycle_delete_title", "lifecycle_delete_subtitle", "lifecycle_delete_id", "lifecycle_delete_confirm_title",
            "lifecycle_delete_confirm_body", "lifecycle_delete_confirm_ok", "lifecycle_delete_cancel", "lifecycle_delete_done", "lifecycle_delete_failed")
        val dirs = res().listFiles { f -> f.isDirectory && (f.name == "values" || f.name.startsWith("values-")) && File(f, "strings.xml").exists() }!!
        assertTrue("expected the base and many locales, found ${dirs.size}", dirs.size >= 70)
        for (d in dirs) {
            val root = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File(d, "strings.xml")).documentElement
            val list = root.getElementsByTagName("string")
            val m = (0 until list.length).map { list.item(it) as Element }.associate { it.getAttribute("name") to it.textContent }
            for (k in keys) assertTrue("${d.name} missing $k", !m[k].isNullOrBlank())
            assertTrue("${d.name} id placeholder", m["lifecycle_delete_id"]!!.contains("%1\$s"))
            assertTrue("${d.name} body placeholder", m["lifecycle_delete_confirm_body"]!!.contains("%1\$s"))
        }
    }

    @Test fun deviceExtrasGoOnSignalAndHeartbeatBodiesButNeverOnDelete() {
        try {
            LifecycleSender.extras = { mapOf("device_model" to "OnePlus OnePlus8Pro", "sdk_int" to 30, "installer" to null, "robot_suspect" to true, "app" to "evil") }
            val c = Fake(200)
            LifecycleSender("https://x.co", "k", "signal", c).send("""{"app":"scribeai","type":"event"}""")
            val o = org.json.JSONObject(c.body)
            org.junit.Assert.assertEquals("OnePlus OnePlus8Pro", o.getString("device_model"))
            org.junit.Assert.assertEquals(30, o.getInt("sdk_int"))
            org.junit.Assert.assertTrue(o.isNull("installer"))
            org.junit.Assert.assertEquals("scribeai", o.getString("app"))
            LifecycleSender("https://x.co", "k", "delete", c).send("""{"app":"scribeai","iid":"x"}""")
            org.junit.Assert.assertEquals("""{"app":"scribeai","iid":"x"}""", c.body)
        } finally {
            LifecycleSender.extras = null
        }
    }
}
