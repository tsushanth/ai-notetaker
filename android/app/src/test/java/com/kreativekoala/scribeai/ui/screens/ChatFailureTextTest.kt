package com.kreativekoala.scribeai.ui.screens

import com.kreativekoala.scribeai.utils.FreeTierErrors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** A daily limit in chat and in the summary card is said plainly: no "Sorry, I encountered an error" wrapper, no silence. */
class ChatFailureTextTest {
    private val wrap: (String) -> String = { "Sorry, I encountered an error: $it" }

    @Test fun aDailyLimitIsShownAsWritten() {
        val plain = "You've reached today's daily limit. Please come back tomorrow."
        assertEquals(plain, chatFailureText(FreeTierErrors.DailyLimitException(plain), wrap))
        val allowance = "You have used today's 10 free AI actions. Upgrade to Pro for more, or come back in about 5 hours."
        assertEquals(allowance, chatFailureText(FreeTierErrors.DailyLimitException(allowance), wrap))
    }

    @Test fun anyOtherFailureKeepsTheWrapper() {
        assertEquals("Sorry, I encountered an error: boom", chatFailureText(Exception("boom"), wrap))
        assertEquals("Sorry, I encountered an error: ", chatFailureText(Exception(), wrap))
        assertEquals("Sorry, I encountered an error:  ", chatFailureText(FreeTierErrors.DailyLimitException(" "), wrap))
    }

    @Test fun bothChatScreensAndTheSummaryCardUseIt() {
        val src = File("src/main/java/com/kreativekoala/scribeai/ui/screens/NoteDetailScreen.kt").readText()
        assertEquals(2, Regex("""text = chatFailureText\(e\)""").findAll(src).count())
        // The summary card on the Notes tab shows an error's message instead of only bringing the Generate button back.
        val card = src.substringAfter("private fun SummarySection(").substringBefore("private fun NoSummaryContent(")
        assertTrue(card.contains("is AIContentState.Error ->") && card.contains("summaryState.message"))
    }
}
