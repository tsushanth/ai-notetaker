package com.kreativekoala.scribeai.utils

import com.kreativekoala.scribeai.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.SocketTimeoutException
import java.net.UnknownHostException

class VideoErrorsTest {

    private fun body(error: String, code: String? = null) =
        """{"success":false,"error":"$error"${code?.let { ""","code":"$it"""" } ?: ""}}"""

    @Test fun theDailyLimitShowsTheServersOwnWords() {
        val f = VideoErrors.fromResponse(429, body("You have reached today's limit of 10 uploads.", "DAILY_LIMIT_REACHED"))
        assertEquals("You have reached today's limit of 10 uploads.", f.serverMessage)
        assertEquals("DAILY_LIMIT_REACHED", f.code)
    }

    @Test fun aVideoWithoutATranscriptIsNotCalledPrivate() {
        val text = "This video has no captions, so there is no transcript to make a note from. Try a video with captions."
        val f = VideoErrors.fromResponse(404, body(text, "NO_CAPTIONS_UNAVAILABLE"))
        assertEquals(text, f.serverMessage)
        assertFalse(f.isPending)
    }

    @Test fun stillWritingIsNotAFailure() {
        val f = VideoErrors.fromResponse(409, body("ScribeAI is still writing the transcript.", "TRANSCRIPT_PENDING"))
        assertTrue(f.isPending)
        assertEquals("ScribeAI is still writing the transcript.", f.serverMessage)
    }

    @Test fun aRejectedLinkGetsAPlainLinkMessage() {
        for (text in listOf("Validation error", "Invalid YouTube URL", "Could not extract video ID from URL")) {
            val f = VideoErrors.fromResponse(400, body(text))
            assertNull(f.serverMessage)
            assertEquals(R.string.error_youtube_link, f.textRes)
            assertEquals("bad_link", f.code)
        }
    }

    @Test fun anExpiredSessionSaysSo() {
        val f = VideoErrors.fromResponse(401, body("Invalid token"))
        assertEquals(R.string.error_session_expired, f.textRes)
        assertNull(f.serverMessage)
    }

    @Test fun anAnswerWithoutAReadableMessageKeepsTheStatus() {
        val f = VideoErrors.fromResponse(502, "<html>Bad gateway</html>")
        assertEquals(R.string.error_video_process_code, f.textRes)
        assertEquals(502, f.textArg)
        assertEquals("http_502", f.code)
        assertEquals("id ${R.string.error_video_process_code} 502", f.message { id, args -> "id $id ${args.single()}" })
    }

    @Test fun aLimitMessageThatSellsAnUpgradeIsReplacedUnlessTheServerSaysUpgradeRequired() {
        UpgradePrompts.clear()
        // An older server, a paying user at their cap or an abuse cap: the plain local text, and no offer.
        val f = VideoErrors.fromResponse(429, body("Upgrade to Pro for more videos.", "DAILY_LIMIT_REACHED"))
        assertEquals(R.string.error_daily_limit, f.textRes)
        assertNull(f.serverMessage)
        val notRequired = """{"success":false,"error":"Upgrade to Pro for more videos.","code":"DAILY_LIMIT_REACHED","details":{"scope":"upload","upgradeRequired":false}}"""
        assertNull(VideoErrors.fromResponse(429, notRequired).serverMessage)
        // The Pro-feature gate (403) is not a daily allowance either.
        val gate = """{"success":false,"error":"Podcasts requires a premium subscription","code":"SUBSCRIPTION_REQUIRED","details":{"feature":"podcast","upgradeRequired":true}}"""
        assertNull(VideoErrors.fromResponse(403, gate).serverMessage)
        assertNull(UpgradePrompts.pending.value)

        // The free daily allowance: the server's words are shown and the Go Pro offer is queued.
        val text = "You have used today's 5 free new sources. Upgrade to Pro for more, or come back in about 5 hours."
        val allowance = """{"success":false,"error":"$text","code":"DAILY_LIMIT_REACHED","details":{"scope":"upload","limit":5,"used":5,"retryAfterSeconds":18000,"upgradeRequired":true,"feature":"upload","reason":"daily_allowance_reached","proLimit":40}}"""
        val g = VideoErrors.fromResponse(429, allowance)
        assertEquals(text, g.serverMessage)
        assertEquals("daily_cap", g.reason)
        assertEquals(UpgradeOffer(text, "upload"), UpgradePrompts.pending.value)
        UpgradePrompts.clear()
    }

    /** The server holds the request open instead of answering "still writing" unless the app says it can show that. */
    @Test fun theVideoRequestSaysItCanShowStillWriting() {
        val viewModel = java.io.File("src/main/java/com/kreativekoala/scribeai/viewmodel/NoteViewModel.kt").readText()
        val request = viewModel.substringAfter("/api/uploads/video-url\")").substringBefore(".build()")
        assertTrue(request.contains(".addHeader(VideoErrors.ACCEPTS_PENDING_HEADER, \"1\")"))
        val server = java.io.File("../../ai-notetaker-backend/src/utils/holdOpen.js").readText()
        assertTrue(server.contains("'${VideoErrors.ACCEPTS_PENDING_HEADER}'"))
    }

    @Test fun noAnswerIsToldApart() {
        assertEquals("timeout", VideoErrors.fromException(SocketTimeoutException("timeout")).code)
        assertEquals("no_connection", VideoErrors.fromException(UnknownHostException("x")).code)
        assertEquals(R.string.error_network_generic, VideoErrors.fromException(java.io.IOException("reset")).textRes)
        assertEquals(R.string.error_video_process, VideoErrors.fromException(IllegalStateException()).textRes)
    }
    @Test fun everyFailureHasAShortReason() {
        fun reason(status: Int, text: String, code: String? = null) = VideoErrors.fromResponse(status, body(text, code)).reason
        assertEquals("no_captions_too_long", reason(422, "x", "NO_CAPTIONS_TOO_LONG"))
        assertEquals("no_captions", reason(404, "x", "NO_CAPTIONS_UNAVAILABLE"))
        assertEquals("no_transcript", reason(404, "x", "NO_TRANSCRIPT"))
        assertEquals("video_unavailable", reason(404, "x", "VIDEO_UNAVAILABLE"))
        assertEquals("daily_cap", reason(429, "x", "DAILY_LIMIT_REACHED"))
        assertEquals("generate_cap", reason(429, "x", "GENERATE_LIMIT_REACHED"))
        assertEquals("other_cap", reason(429, "x", "GLOBAL_DAILY_BUDGET_REACHED"))
        assertEquals("paused", reason(503, "x", "TEMPORARILY_PAUSED"))
        assertEquals("pending", reason(409, "x", "TRANSCRIPT_PENDING"))
        assertEquals("transcript_error", reason(502, "x", "TRANSCRIPT_FAILED"))
        assertEquals("bad_link", reason(400, "Validation error"))
        assertEquals("session", reason(401, "Invalid token"))
        assertEquals("rate_limit", reason(429, "Too many requests from this IP"))
        assertEquals("server_error", reason(500, "Failed to process YouTube video"))
        assertEquals("other", reason(403, "nope"))
        assertEquals("timeout", VideoErrors.fromException(SocketTimeoutException("t")).reason)
        assertEquals("no_connection", VideoErrors.fromException(UnknownHostException("x")).reason)
        assertEquals("network", VideoErrors.fromException(java.io.IOException("reset")).reason)
        assertEquals("app_error", VideoErrors.fromException(IllegalStateException()).reason)
        assertEquals("refused_in_app", VideoFailure("refused_in_app").reason)
    }

    @Test fun onlyAllowancesCountAsACap() {
        assertTrue(VideoErrors.fromResponse(429, body("x", "DAILY_LIMIT_REACHED")).isCap)
        assertTrue(VideoErrors.fromResponse(429, body("x", "GENERATE_LIMIT_REACHED")).isCap)
        assertFalse(VideoErrors.fromResponse(429, body("Too many requests from this IP")).isCap)
        assertFalse(VideoErrors.fromResponse(422, body("x", "NO_CAPTIONS_TOO_LONG")).isCap)
        assertFalse(VideoErrors.fromException(SocketTimeoutException("t")).isCap)
    }

    @Test fun theCapDetailsAreKeptForMeasurement() {
        val json = """{"success":false,"error":"You have reached today's limit of 10 uploads. You can try again in about 5 hours.","code":"DAILY_LIMIT_REACHED","details":{"scope":"upload","limit":10,"used":10,"retryAfterSeconds":18000,"upgradeRequired":false}}"""
        val f = VideoErrors.fromResponse(429, json)
        assertEquals("upload", f.scope)
        assertEquals(10, f.limit)
        assertEquals(18000, f.retryAfterSec)
        assertEquals("daily_cap", f.reason)
        // The words shown to the person are unchanged.
        assertEquals("You have reached today's limit of 10 uploads. You can try again in about 5 hours.", f.serverMessage)
    }

    @Test fun aVideoThatCanNeverWorkIsToldApartFromOneThatMightLater() {
        for ((status, code) in listOf(422 to "NO_CAPTIONS_TOO_LONG", 404 to "NO_CAPTIONS_UNAVAILABLE", 404 to "NO_TRANSCRIPT", 404 to "VIDEO_UNAVAILABLE", 404 to "NO_SPEECH")) {
            assertTrue(code, VideoErrors.fromResponse(status, body("x", code)).isPermanentForLink)
        }
        for ((status, code) in listOf(503 to "TRANSCRIPT_SERVICE_ERROR", 502 to "TRANSCRIPT_FAILED", 409 to "TRANSCRIPT_PENDING", 429 to "DAILY_LIMIT_REACHED")) {
            assertFalse(code, VideoErrors.fromResponse(status, body("x", code)).isPermanentForLink)
        }
        assertFalse(VideoErrors.fromException(SocketTimeoutException("t")).isPermanentForLink)
    }
}
