package com.kreativekoala.scribeai.lifecycle

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class FeedbackEngineTest {
    private val day = MS_PER_DAY
    private var now = 100 * day
    private val sent = ArrayList<String>()
    private var outcome = SendOutcome.SENT
    private val ctx = AnswerContext("11111111-1111-1111-1111-111111111111", "58.37", 35, "en-US", 5, "youtube", "yt_no_captions")
    private val store = InMemoryFeedbackStore()
    private val outbox = FeedbackOutbox(null) { body -> if (outcome == SendOutcome.SENT) sent.add(body); outcome }
    private fun engine() = FeedbackEngine(store, outbox, { ctx }, { now }).also { it.onSessionStart() }
    private fun settle() { now += FeedbackLimits.QUIET_AFTER_SESSION_START_MS + 1 }
    private fun obj(s: String) = JsonParser.parseString(s).asJsonObject

    // ---- limits ----------------------------------------------------------------------------------------------------

    @Test fun `the hard limits are the agreed ones`() {
        assertEquals(1, FeedbackLimits.PROMPTS_PER_SESSION); assertEquals(3L, FeedbackLimits.MIN_DAYS_BETWEEN_PROMPTS)
        assertEquals(14L, FeedbackLimits.SNOOZE_DAYS); assertEquals(2, FeedbackLimits.MAX_DISMISSALS); assertEquals(500, FeedbackLimits.NOTE_MAX_CHARS)
    }

    @Test fun `nothing in the first seconds of a session`() {
        val e = engine()
        assertNull(e.request(ScribeAISignals.TRIGGER_YOUTUBE, busy = false))
        settle(); assertNotNull(e.request(ScribeAISignals.TRIGGER_YOUTUBE, busy = false))
    }

    @Test fun `never while busy, and an unknown trigger shows nothing`() {
        val e = engine(); settle()
        assertNull(e.request(ScribeAISignals.TRIGGER_YOUTUBE, busy = true)); assertNull(e.request("made_up", busy = false))
        assertEquals(FeedbackState(), store.load())   // a refusal leaves no trace
    }

    @Test fun `one question per session`() {
        val e = engine(); settle()
        e.request(ScribeAISignals.TRIGGER_YOUTUBE, false)!!.ignore()
        assertEquals(Decision.Deny(DenyReason.SESSION_LIMIT), FeedbackPolicy.decide(now, ScribeAISignals.form(ScribeAISignals.TRIGGER_UPLOAD), store.load(), SessionState(now - 99_999, promptsShown = 1), false))
        assertNull(e.request(ScribeAISignals.TRIGGER_UPLOAD, false))
    }

    @Test fun `a second question waits 3 days even in a new session`() {
        val e = engine(); settle()
        e.request(ScribeAISignals.TRIGGER_YOUTUBE, false)!!.ignore()
        now += 2 * day; e.onSessionStart(); settle()
        assertNull(e.request(ScribeAISignals.TRIGGER_UPLOAD, false))
        now += 2 * day; e.onSessionStart(); settle()
        assertNotNull(e.request(ScribeAISignals.TRIGGER_UPLOAD, false))
    }

    @Test fun `a question is not shown while another is on screen`() {
        val decision = FeedbackPolicy.decide(now, ScribeAISignals.form(ScribeAISignals.TRIGGER_UPLOAD), FeedbackState(), SessionState(now - 99_999, promptActive = true), false)
        assertEquals(Decision.Deny(DenyReason.PROMPT_ACTIVE), decision)
    }

    @Test fun `not now snoozes that question for 14 days, twice and it is gone for good`() {
        val e = engine(); settle()
        e.request(ScribeAISignals.TRIGGER_YOUTUBE, false)!!.dismiss()
        now += 4 * day; e.onSessionStart(); settle()                       // spacing passed, snooze not
        assertNull(e.request(ScribeAISignals.TRIGGER_YOUTUBE, false))
        now += 11 * day; e.onSessionStart(); settle()                      // 15 days after the dismissal
        e.request(ScribeAISignals.TRIGGER_YOUTUBE, false)!!.dismiss()
        now += 30 * day; e.onSessionStart(); settle()
        assertNull(e.request(ScribeAISignals.TRIGGER_YOUTUBE, false))      // 2 dismissals = never again
    }

    @Test fun `dont ask again silences every question`() {
        val e = engine(); settle()
        e.request(ScribeAISignals.TRIGGER_YOUTUBE, false)!!.dontAskAgain()
        now += 400 * day; e.onSessionStart(); settle()
        for (f in ScribeAISignals.forms) assertNull(f.trigger, e.request(f.trigger, false))
    }

    @Test fun `an answered question is not asked again, and the max shows per question holds`() {
        val e = engine(); settle()
        assertTrue(e.request(ScribeAISignals.TRIGGER_UPLOAD, false)!!.answer("too_slow", null))
        now += 30 * day; e.onSessionStart(); settle()
        assertNull(e.request(ScribeAISignals.TRIGGER_UPLOAD, false))
        // the return question may be shown once only, even if it was just ignored
        e.request(ScribeAISignals.TRIGGER_RETURN, false)!!.ignore()
        now += 30 * day; e.onSessionStart(); settle()
        assertNull(e.request(ScribeAISignals.TRIGGER_RETURN, false))
    }

    @Test fun `the clock set back counts as just now`() {
        val e = engine(); settle()
        e.request(ScribeAISignals.TRIGGER_YOUTUBE, false)!!.ignore()
        now -= 50 * day; e.onSessionStart(); settle()
        assertNull(e.request(ScribeAISignals.TRIGGER_UPLOAD, false))
    }

    // ---- what is sent ----------------------------------------------------------------------------------------------

    @Test fun `an answer carries exactly the agreed keys and the same id as the heartbeat`() {
        val e = engine(); settle()
        e.request(ScribeAISignals.TRIGGER_YOUTUBE, false)!!.answer("no_result", "  it hung  ")
        e.flush()
        val answer = sent.map(::obj).single { it["type"].asString == "answer" }
        assertEquals(FeedbackWire.ANSWER_KEYS, answer.keySet())
        assertEquals("scribeai", answer["app"].asString); assertEquals("friction", answer["form"].asString)
        assertEquals("youtube_failed", answer["trigger"].asString); assertEquals("no_result", answer["answer"].asJsonArray[0].asString)
        assertEquals("it hung", answer["note"].asString); assertEquals(ctx.sigId, answer["sig_id"].asString)
        assertEquals("4-7", answer["days_bucket"].asString)
        assertEquals(setOf("screen", "error"), answer["ctx"].asJsonObject.keySet())
        assertTrue(answer.toString().toByteArray().size < LifecycleSender.MAX_BODY_BYTES)
    }

    @Test fun `counters carry no id and no text`() {
        val e = engine(); settle()
        e.request(ScribeAISignals.TRIGGER_RETURN, false)!!.dismiss(); e.flush()
        val events = sent.map(::obj).filter { it["type"].asString == "event" }
        assertEquals(listOf("shown", "dismissed"), events.map { it["event"].asString })
        for (ev in events) { assertEquals(FeedbackWire.EVENT_KEYS, ev.keySet()); assertEquals("return", ev["form"].asString); assertEquals(1, ev["n"].asInt) }
    }

    @Test fun `the note is optional, trimmed and capped, and an empty one is left out`() {
        val form = ScribeAISignals.form(ScribeAISignals.TRIGGER_UPLOAD)!!
        assertFalse(obj(FeedbackWire.answer(form, "other", "   ", ctx)).has("note"))
        assertFalse(obj(FeedbackWire.answer(form, "other", null, ctx)).has("note"))
        assertEquals(FeedbackLimits.NOTE_MAX_CHARS, obj(FeedbackWire.answer(form, "other", "x".repeat(900), ctx))["note"].asString.length)
    }

    @Test fun `ctx drops anything that is not a short id`() {
        val form = ScribeAISignals.form(ScribeAISignals.TRIGGER_UPLOAD)!!
        val o = obj(FeedbackWire.answer(form, "other", null, ctx.copy(screen = "Some Free Text", error = "a@b.com")))
        assertFalse(o.has("ctx"))
    }

    @Test fun `an option that is not on the form is refused and nothing is recorded`() {
        val e = engine(); settle()
        val h = e.request(ScribeAISignals.TRIGGER_UPLOAD, false)!!
        assertFalse(h.answer("was_broken", null))        // a return option on an upload form
        assertFalse(h.answer("'; drop table", null))
        e.flush(); assertTrue(sent.none { obj(it)["type"].asString == "answer" })
        assertTrue(h.answer("too_slow", null))            // the handle is still usable
    }

    @Test fun `only the first outcome of a question counts`() {
        val e = engine(); settle()
        val h = e.request(ScribeAISignals.TRIGGER_UPLOAD, false)!!
        h.answer("too_slow", null); h.dismiss(); h.dontAskAgain(); h.ignore()
        e.flush()
        assertEquals(listOf("shown", "answered"), sent.map(::obj).filter { it["type"].asString == "event" }.map { it["event"].asString })
        assertFalse(store.load().dontAskAgain)
    }

    // ---- outbox ----------------------------------------------------------------------------------------------------

    @Test fun `offline answers wait and go out later, in order`() {
        outcome = SendOutcome.RETRY_LATER
        val e = engine(); settle()
        e.request(ScribeAISignals.TRIGGER_UPLOAD, false)!!.answer("too_slow", null)
        e.flush(); assertTrue(sent.isEmpty()); assertEquals(3, outbox.size)
        outcome = SendOutcome.SENT; e.flush()
        assertEquals(0, outbox.size); assertEquals("event", obj(sent.first())["type"].asString); assertEquals("shown", obj(sent.first())["event"].asString)
    }

    @Test fun `a refused item is dropped, not retried for ever`() {
        outcome = SendOutcome.DROP
        val e = engine(); settle()
        e.request(ScribeAISignals.TRIGGER_UPLOAD, false)!!.ignore(); e.flush()
        assertEquals(0, outbox.size)
    }

    @Test fun `the outbox is bounded and expires old items`() {
        outcome = SendOutcome.RETRY_LATER
        repeat(FeedbackOutbox.MAX_ITEMS + 10) { outbox.enqueue("{}", now) }
        assertEquals(FeedbackOutbox.MAX_ITEMS, outbox.size)
        outcome = SendOutcome.SENT
        outbox.flush(now + (FeedbackOutbox.EXPIRY_DAYS + 1) * day)
        assertEquals(0, outbox.size); assertTrue(sent.isEmpty())    // expired, never sent
    }

    @Test fun `the outbox and the prompt history survive a restart through files`() {
        val dir = File.createTempFile("fbtest", "").also { it.delete(); it.mkdirs() }
        val of = File(dir, "o.json"); val sf = File(dir, "s.json")
        val o1 = FeedbackOutbox(of) { SendOutcome.RETRY_LATER }
        val e1 = FeedbackEngine(FileFeedbackStore(sf), o1, { ctx }, { now }).also { it.onSessionStart() }; settle()
        e1.request(ScribeAISignals.TRIGGER_UPLOAD, false)!!.answer("too_slow", "n")
        val o2 = FeedbackOutbox(of) { SendOutcome.RETRY_LATER }
        assertEquals(3, o2.size)
        assertTrue(FileFeedbackStore(sf).load().form(ScribeAISignals.TRIGGER_UPLOAD).answered)
        File(of.path).writeText("garbage"); assertEquals(0, FeedbackOutbox(of) { SendOutcome.SENT }.size)   // a corrupt file never crashes
    }

    @Test fun `withdrawing consent forgets the history and everything waiting`() {
        outcome = SendOutcome.RETRY_LATER
        val e = engine(); settle()
        e.request(ScribeAISignals.TRIGGER_UPLOAD, false)!!.answer("too_slow", "private words")
        e.wipe()
        assertEquals(FeedbackState(), store.load()); assertEquals(0, outbox.size)
    }
}
