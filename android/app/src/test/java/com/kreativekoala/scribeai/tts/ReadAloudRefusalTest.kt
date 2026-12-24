package com.kreativekoala.scribeai.tts

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReadAloudRefusalTest {

    @Test
    fun `explained 422 gives the server message`() {
        val body = """{"success":false,"code":"TTS_TOO_LONG","error":"This note is too long to read aloud."}"""
        assertEquals("This note is too long to read aloud.", ReadAloudRefusal.messageFor(422, body))
    }

    @Test
    fun `every 422 code the server sends is explained`() {
        listOf("NOTHING_TO_READ", "TOO_LONG", "DEADLINE", "WORKER_SLOW").forEach { code ->
            val body = """{"success":false,"code":"TTS_$code","error":"msg $code"}"""
            assertEquals("msg $code", ReadAloudRefusal.messageFor(422, body))
        }
    }

    @Test
    fun `other statuses, codes and bodies are not explained`() {
        val body = """{"success":false,"code":"TTS_TOO_LONG","error":"x"}"""
        assertNull(ReadAloudRefusal.messageFor(400, body))
        assertNull(ReadAloudRefusal.messageFor(502, body))
        assertNull(ReadAloudRefusal.messageFor(422, """{"code":"OTHER","error":"x"}"""))
        assertNull(ReadAloudRefusal.messageFor(422, """{"error":"x"}"""))
        assertNull(ReadAloudRefusal.messageFor(422, """{"code":"TTS_TOO_LONG","error":"  "}"""))
        assertNull(ReadAloudRefusal.messageFor(422, "not json"))
        assertNull(ReadAloudRefusal.messageFor(422, "[]"))
        assertNull(ReadAloudRefusal.messageFor(422, null))
        assertNull(ReadAloudRefusal.messageFor(422, """{"code":"TTS_X","error":"${"a".repeat(301)}"}"""))
    }
}
