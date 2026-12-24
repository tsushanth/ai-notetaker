package com.kreativekoala.scribeai.feedback

import com.kreativekoala.usersignal.Answer
import com.kreativekoala.usersignal.FieldMode
import com.kreativekoala.usersignal.FormFamily
import com.kreativekoala.usersignal.Origin
import com.kreativekoala.usersignal.Payload
import com.kreativekoala.usersignal.PromptContext
import com.kreativekoala.usersignal.PromptResult
import com.kreativekoala.usersignal.SignalStores
import com.kreativekoala.usersignal.Transport
import com.kreativekoala.usersignal.TransportResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ExitFeedbackTest {
    private class Capture : Transport {
        val sent = ArrayList<Map<String, Any?>>()
        override val enabled = true
        override fun send(payload: Payload): TransportResult { sent.add(payload.toWire()); return TransportResult.Success }
    }

    @Test fun configIsValidAndIdFree() {
        val c = ExitFeedback.config()
        assertEquals(emptyList<String>(), c.errors)
        assertEquals("scribeai", c.app)
        assertFalse(c.sendSigId)
        assertTrue(c.ctxKeys.isEmpty())
        assertEquals(setOf("exit_delete", "exit_cancel", "exit_settings"), c.forms.map { it.id }.toSet())
        assertTrue(c.forms.all { it.family == FormFamily.EXIT })
        assertEquals(1, c.forms.single { it.id == "exit_delete" }.maxShows)
        assertEquals(1, c.forms.single { it.id == "exit_cancel" }.maxShows)
        assertEquals(3, c.forms.single { it.id == "exit_settings" }.maxShows)
        assertEquals(setOf(ExitFeedback.TRIGGER_DELETE), c.forms.single { it.id == "exit_delete" }.triggers)
        assertEquals(setOf(ExitFeedback.TRIGGER_CANCEL), c.forms.single { it.id == "exit_cancel" }.triggers)
        assertEquals(setOf(ExitFeedback.TRIGGER_SETTINGS), c.forms.single { it.id == "exit_settings" }.triggers)
        assertTrue(c.forms.all { it.note == FieldMode.OPTIONAL })
    }

    /** "Send feedback" is user-requested: it shows at once (no quiet period), sends id-free, and every tap shows it again. */
    @Test fun settingsFeedbackShowsOnEveryTap() {
        val t = Capture()
        val s = ExitFeedback.create(SignalStores.inMemory(), t)
        s.onSessionStart()
        val r = s.requestPrompt(ExitFeedback.TRIGGER_SETTINGS, Origin.USER_REQUESTED, FormFamily.EXIT, PromptContext())
        assertTrue(r is PromptResult.Granted)
        val h = (r as PromptResult.Granted).handle
        assertEquals(ExitFeedback.QUESTION_NOT_WORKING, h.form.questions.single().id)
        h.answer(Answer(chips = listOf("missing_feature"), note = "offline mode"))
        s.flush()
        val answer = t.sent.single { it["type"] == "answer" }
        assertEquals("exit", answer["form"])
        assertEquals(ExitFeedback.TRIGGER_SETTINGS, answer["trigger"])
        assertNull(answer["sig_id"])
        repeat(4) {
            val again = s.requestPrompt(ExitFeedback.TRIGGER_SETTINGS, Origin.USER_REQUESTED, FormFamily.EXIT, PromptContext())
            (again as PromptResult.Granted).handle.dismiss()
        }
    }

    /** "Don't ask again" on it stops the unasked cancel/delete questions; the row itself still works when tapped. */
    @Test fun settingsDontAskAgainStopsTheActionQuestionsNotTheRow() {
        val s = ExitFeedback.create(SignalStores.inMemory(), Capture())
        s.onSessionStart()
        val r = s.requestPrompt(ExitFeedback.TRIGGER_SETTINGS, Origin.USER_REQUESTED, FormFamily.EXIT, PromptContext())
        (r as PromptResult.Granted).handle.dontAskAgain()
        assertTrue(s.requestPrompt(ExitFeedback.TRIGGER_CANCEL, Origin.USER_ACTION, FormFamily.EXIT, PromptContext()) is PromptResult.Denied)
        assertTrue(s.requestPrompt(ExitFeedback.TRIGGER_SETTINGS, Origin.USER_REQUESTED, FormFamily.EXIT, PromptContext()) is PromptResult.Granted)
    }

    /** Every option id the forms carry has a translated label (the chip text comes from string resources). */
    @Test fun everyOptionHasALabel() {
        val known = (ExitFeedback.LEAVING_REASONS + ExitFeedback.NOT_WORKING_REASONS).map { it.first }.toSet()
        ExitFeedback.config().forms.flatMap { it.questions }.flatMap { it.options }.forEach { assertTrue(it.id, it.id in known) }
    }

    @Test fun cancelQuestionOnReturnSendsNoIdAndIsAskedOnce() {
        val t = Capture()
        val s = ExitFeedback.create(SignalStores.inMemory(), t)
        s.onSessionStart()
        // USER_ACTION skips the quiet gates: it shows right when the person comes back from Play.
        val r = s.requestPrompt(ExitFeedback.TRIGGER_CANCEL, Origin.USER_ACTION, FormFamily.EXIT, PromptContext())
        assertTrue(r is PromptResult.Granted)
        (r as PromptResult.Granted).handle.answer(Answer(chips = listOf("price")))
        s.flush()
        val answer = t.sent.single { it["type"] == "answer" }
        assertEquals("scribeai", answer["app"])
        assertEquals("exit", answer["form"])
        assertEquals(ExitFeedback.TRIGGER_CANCEL, answer["trigger"])
        assertNull(answer["sig_id"])
        assertTrue(s.requestPrompt(ExitFeedback.TRIGGER_CANCEL, Origin.USER_ACTION, FormFamily.EXIT, PromptContext()) is PromptResult.Denied)
    }

    @Test fun deleteQuestionDismissedIsNotAskedAgain() {
        val s = ExitFeedback.create(SignalStores.inMemory(), Capture())
        s.onSessionStart()
        val r = s.requestPrompt(ExitFeedback.TRIGGER_DELETE, Origin.USER_ACTION, FormFamily.EXIT, PromptContext())
        (r as PromptResult.Granted).handle.dismiss()
        assertTrue(s.requestPrompt(ExitFeedback.TRIGGER_DELETE, Origin.USER_ACTION, FormFamily.EXIT, PromptContext()) is PromptResult.Denied)
    }

    @Test fun versionLabelMarksTestBuilds() {
        assertEquals("58.47", ExitFeedback.versionLabel("58.47", false, "com.kreativekoala.scribeai"))
        assertEquals("58.47+test", ExitFeedback.versionLabel("58.47", true, "com.kreativekoala.scribeai"))
        assertEquals("58.47+test", ExitFeedback.versionLabel("58.47", false, "com.kreativekoala.scribeai.prtest"))
    }

    /** Wiring: the cancel question is armed only after Play's page opened, and the delete one only without a picked reason. */
    @Test fun wiredAtTheSubscriptionPageAndAfterDeletion() {
        val home = File("src/main/java/com/kreativekoala/scribeai/ui/screens/HomeScreen.kt").readText()
        assertTrue(Regex("""context\.startActivity\(intent\); com\.kreativekoala\.scribeai\.feedback\.ExitFeedback\.onSubscriptionPageOpened""").containsMatchIn(home))
        assertTrue(home.contains("ExitFeedback.onAccountDeleted(context, reasonPicked = reason != null)"))
        val main = File("src/main/java/com/kreativekoala/scribeai/MainActivity.kt").readText()
        assertTrue(main.contains("ExitFeedback.onResumed(this)"))
        assertTrue(home.contains("ExitFeedback.onSettingsFeedback(context)"))
        assertTrue(home.contains("R.string.menu_send_feedback"))
    }
}
