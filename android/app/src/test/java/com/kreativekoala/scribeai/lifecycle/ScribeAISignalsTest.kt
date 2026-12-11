package com.kreativekoala.scribeai.lifecycle

import com.kreativekoala.scribeai.utils.ErrorReportingService.UserFlow
import com.kreativekoala.scribeai.utils.VideoErrors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ScribeAISignalsTest {
    // The server's allow-lists (sql/001_app_lifecycle.sql): trigger and chip ids, last_error.
    private val serverId = Regex("^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$")
    private val serverError = Regex("^[A-Za-z0-9_.-]{1,32}$")

    @Test fun `every trigger and option id passes the server allow-list`() {
        for (f in ScribeAISignals.forms) {
            assertTrue(f.trigger, serverId.matches(f.trigger))
            assertTrue(f.options.isNotEmpty()); assertEquals(f.options.size, f.options.map { it.id }.toSet().size)
            for (o in f.options) assertTrue("${f.trigger}/${o.id}", serverId.matches(o.id))
            assertTrue("at most 5 chips per answer, one is sent", f.options.size <= 5)
        }
        assertEquals(ScribeAISignals.forms.size, ScribeAISignals.forms.map { it.trigger }.toSet().size)
    }

    @Test fun `failure questions are friction and the welcome back question is return`() {
        assertEquals(FormFamily.RETURN, ScribeAISignals.form(ScribeAISignals.TRIGGER_RETURN)!!.family)
        for (t in listOf(ScribeAISignals.TRIGGER_YOUTUBE, ScribeAISignals.TRIGGER_UPLOAD, ScribeAISignals.TRIGGER_GENERATION))
            assertEquals(FormFamily.FRICTION, ScribeAISignals.form(t)!!.family)
        assertEquals(setOf("friction", "return"), ScribeAISignals.forms.map { it.family.wire }.toSet())
    }

    @Test fun `every flow has a last-error code from the fixed vocabulary`() {
        for (flow in UserFlow.values()) {
            val code = ScribeAISignals.errorCode(flow)
            assertTrue(code, serverError.matches(code)); assertEquals(code, LifecycleIds.clean(code))
        }
    }

    @Test fun `only content failures may ask a question - never sign-in, billing or list loading`() {
        for (flow in listOf(UserFlow.SIGN_IN, UserFlow.SIGN_UP, UserFlow.SIGN_IN_WITH_GOOGLE, UserFlow.SIGN_OUT, UserFlow.PASSWORD_RESET,
            UserFlow.PURCHASE, UserFlow.RESTORE_PURCHASES, UserFlow.FETCH_NOTES, UserFlow.DELETE_NOTE)) assertNull(flow.name, ScribeAISignals.triggerFor(flow))
        for (flow in listOf(UserFlow.UPLOAD_PDF, UserFlow.SCAN_DOCUMENT, UserFlow.RECORD_AUDIO, UserFlow.TRANSCRIPTION)) assertEquals(ScribeAISignals.TRIGGER_UPLOAD, ScribeAISignals.triggerFor(flow))
        for (flow in listOf(UserFlow.GENERATE_SUMMARY, UserFlow.GENERATE_QUIZ, UserFlow.GENERATE_FLASHCARDS, UserFlow.GENERATE_PODCAST, UserFlow.GENERATE_DIAGRAM, UserFlow.GENERATE_INFOGRAPHIC))
            assertEquals(ScribeAISignals.TRIGGER_GENERATION, ScribeAISignals.triggerFor(flow))
        // YouTube asks from the result hook (it knows the reason), not from the generic failure path
        assertNull(ScribeAISignals.triggerFor(UserFlow.YOUTUBE_LINK))
        for (flow in UserFlow.values()) ScribeAISignals.triggerFor(flow)?.let { assertNotNull(it, ScribeAISignals.form(it)) }
    }

    @Test fun `a YouTube question only for failures of ours, not the person's mistakes, allowances, sessions or signal`() {
        for (r in listOf("no_captions", "no_captions_too_long", "no_transcript", "video_unavailable", "transcript_error", "server_error", "app_error", "other"))
            assertTrue(r, ScribeAISignals.youtubeReasonAsksQuestion(r))
        for (r in listOf("bad_link", "refused_in_app", "daily_cap", "generate_cap", "other_cap", "paused", "pending", "session", "rate_limit", "timeout", "no_connection", "ssl", "network"))
            assertFalse(r, ScribeAISignals.youtubeReasonAsksQuestion(r))
        assertFalse(ScribeAISignals.youtubeReasonAsksQuestion(null))
    }

    @Test fun `every reason the app can produce becomes a valid last-error code`() {
        val reasons = listOf("NO_CAPTIONS_TOO_LONG", "NO_CAPTIONS_UNAVAILABLE", "NO_TRANSCRIPT", "NO_SPEECH", "VIDEO_UNAVAILABLE", "DAILY_LIMIT_REACHED", "GENERATE_LIMIT_REACHED",
            "MONTHLY_LIMIT_REACHED", "TEMPORARILY_PAUSED", VideoErrors.PENDING, "TRANSCRIPT_FAILED", "bad_link", "unauthorized", "invalid_token", "refused_in_app", "timeout",
            "no_connection", "ssl", "network", "app_error", "something_new").map { VideoErrors.reasonOf(it, null) } + VideoErrors.reasonOf("x", 429) + VideoErrors.reasonOf("x", 503)
        for (r in reasons) {
            val code = ScribeAISignals.youtubeErrorCode(r)
            assertTrue(code, serverError.matches(code)); assertTrue(code, code.startsWith("yt_"))
            assertFalse("known reason fell into other: $r", code == "yt_other" && r != "other")
        }
        assertEquals("yt_other", ScribeAISignals.youtubeErrorCode("anything unexpected, with spaces"))
    }

    @Test fun `the return question is for 14 or more days away`() {
        assertEquals(14L, ScribeAISignals.RETURN_AFTER_DAYS)
    }
}
