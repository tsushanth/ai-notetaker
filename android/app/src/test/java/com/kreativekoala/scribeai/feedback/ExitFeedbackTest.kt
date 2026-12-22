package com.kreativekoala.scribeai.feedback

import com.kreativekoala.usersignal.Answer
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
        assertEquals(setOf("exit_delete", "exit_cancel"), c.forms.map { it.id }.toSet())
        assertTrue(c.forms.all { it.family == FormFamily.EXIT && it.maxShows == 1 })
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
    }
}
