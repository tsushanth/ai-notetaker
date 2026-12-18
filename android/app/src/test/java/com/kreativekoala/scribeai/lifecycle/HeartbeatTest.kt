package com.kreativekoala.scribeai.lifecycle

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class HeartbeatTest {
    private val facts = DeviceFacts("58.37", 98, 35, "Pixel 8", "US", "en", installedDay = 20_760L)
    private val state = LifecycleState(installId = "11111111-1111-1111-1111-111111111111", sessions = 12, lastScreen = "note", lastError = "yt_no_captions")
    private fun keys(body: String) = JsonParser.parseString(body).asJsonObject.keySet()

    @Test fun `payload carries exactly the agreed fields and nothing personal`() {
        val body = HeartbeatPayload.build(state, facts)
        assertEquals(HeartbeatPayload.KEYS, keys(body))
        val o = JsonParser.parseString(body).asJsonObject
        assertEquals("scribeai", o["app"].asString); assertEquals("US", o["country"].asString); assertEquals("en", o["lang"].asString)
        assertEquals(java.time.LocalDate.ofEpochDay(20_760L).toString(), o["installed_day"].asString)
        assertTrue("under 500 bytes", body.toByteArray().size < 500)
    }

    @Test fun `basis says how the person came to send`() {
        fun basis(b: String) = JsonParser.parseString(HeartbeatPayload.build(state, facts, b)).asJsonObject["basis"].asString
        assertEquals("notice_only", basis(HeartbeatPayload.BASIS_NOTICE)); assertEquals("opt_in", basis(HeartbeatPayload.BASIS_OPT_IN))
        assertEquals("notice_only", JsonParser.parseString(HeartbeatPayload.build(state, facts)).asJsonObject["basis"].asString)
    }

    @Test fun `optional fields are left out when unknown`() {
        val k = keys(HeartbeatPayload.build(LifecycleState(installId = "x"), facts.copy(country = null, lang = "", installedDay = null)))
        for (f in listOf("country", "lang", "installed_day", "last_screen", "last_error")) assertFalse(f, f in k)
    }

    @Test fun `a region that is not two letters is not sent`() {
        assertFalse("country" in keys(HeartbeatPayload.build(state, facts.copy(country = "USA"))))
    }

    private class Fake(val code: Int = 200, val boom: Exception? = null) : HttpClient {
        var url: String? = null; var headers: Map<String, String> = emptyMap(); var body = ""; var calls = 0
        override fun post(url: String, headers: Map<String, String>, body: ByteArray, connectTimeoutMs: Int, readTimeoutMs: Int): HttpResponse {
            boom?.let { throw it }
            calls++; this.url = url; this.headers = headers; this.body = String(body)
            return HttpResponse(code)
        }
    }

    @Test fun `2xx is sent, with the key header and the heartbeat path`() {
        val c = Fake(200)
        assertEquals(SendOutcome.SENT, LifecycleSender("https://x.supabase.co/functions/v1/lifecycle/", "k123", "heartbeat", c).send("{}"))
        assertEquals("https://x.supabase.co/functions/v1/lifecycle/v1/heartbeat", c.url)
        assertEquals("k123", c.headers["X-Report-Key"])
    }

    @Test fun `signals go to the signal path`() {
        val c = Fake(200)
        LifecycleSender("https://x.supabase.co/functions/v1/lifecycle", "k123", "signal", c).send("{}")
        assertEquals("https://x.supabase.co/functions/v1/lifecycle/v1/signal", c.url)
    }

    @Test fun `server and network trouble means try later, a refusal is dropped, and nothing ever throws`() {
        for (code in listOf(408, 429, 500, 503)) assertEquals("$code", SendOutcome.RETRY_LATER, LifecycleSender("https://x.co", "k", "signal", Fake(code)).send("{}"))
        assertEquals(SendOutcome.DELETED, LifecycleSender("https://x.co", "k", "heartbeat", Fake(410)).send("{}"))
        for (code in listOf(400, 403, 404)) assertEquals("$code", SendOutcome.DROP, LifecycleSender("https://x.co", "k", "signal", Fake(code)).send("{}"))
        assertEquals(SendOutcome.RETRY_LATER, LifecycleSender("https://x.co", "k", "signal", Fake(boom = IOException("offline"))).send("{}"))
        assertEquals(SendOutcome.RETRY_LATER, LifecycleSender("https://x.co", "k", "signal", Fake(boom = IllegalStateException("x"))).send("{}"))
    }

    @Test fun `a body over the server limit is never sent`() {
        val c = Fake()
        assertEquals(SendOutcome.DROP, LifecycleSender("https://x.co", "k", "signal", c).send("x".repeat(LifecycleSender.MAX_BODY_BYTES + 1)))
        assertEquals(0, c.calls)
    }

    @Test fun `only https endpoints, and an empty config sends nothing`() {
        assertNull(LifecycleSender.validUrl("", "heartbeat")); assertNull(LifecycleSender.validUrl("http://evil.example", "heartbeat")); assertNull(LifecycleSender.validUrl("not a url", "heartbeat"))
        assertEquals("http://localhost:54321/v1/heartbeat", LifecycleSender.validUrl("http://localhost:54321", "heartbeat"))
        val c = Fake()
        assertFalse(LifecycleSender("", "k", "heartbeat", c).configured); assertFalse(LifecycleSender("https://x.co", " ", "heartbeat", c).configured)
        assertEquals(SendOutcome.RETRY_LATER, LifecycleSender("", "k", "heartbeat", c).send("{}")); assertNull(c.url)
        assertEquals(SendOutcome.RETRY_LATER, LifecycleSender("https://x.co", "", "heartbeat", c).send("{}")); assertNull(c.url)
    }
}
