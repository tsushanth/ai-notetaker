package com.kreativekoala.scribeai.utils

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ReviewSignalsTest {
    @Test fun likelyShownFromOneSecond() {
        assertFalse(ReviewSignals.likelyShown(0))
        assertFalse(ReviewSignals.likelyShown(999))
        assertTrue(ReviewSignals.likelyShown(1_000))
        assertTrue(ReviewSignals.likelyShown(25_000))
    }

    /** Owner rule 2026-12-23: the question after any finished action from the first, but never in the card's session. */
    @Test fun enjoyNeverSharesASessionWithTheCard() {
        assertFalse(ReviewSignals.enjoyMayShow(requestedThisProcess = true))
        assertTrue(ReviewSignals.enjoyMayShow(requestedThisProcess = false))
        val helper = File("src/main/java/com/kreativekoala/scribeai/utils/InAppReviewHelper.kt").readText()
        assertTrue(helper.contains("if (enjoyShownThisProcess) return"))
        val app = File("src/main/java/com/kreativekoala/scribeai/ScribeAIApplication.kt").readText()
        assertTrue(app.contains("if (name == \"enjoy_prompt_shown\") com.kreativekoala.scribeai.utils.InAppReviewHelper.noteEnjoyShown()"))
        for (k in listOf("minSuccesses", "minDistinctDays", "totalSuccesses")) assertFalse(k, app.contains(k))
    }

    /** Every finished piece of content is an Enjoy success (one hook, called by every content type). */
    @Test fun everyFinishedActionRecordsAnEnjoySuccess() {
        val analytics = File("src/main/java/com/kreativekoala/scribeai/utils/AnalyticsService.kt").readText()
        assertTrue(analytics.contains("com.kreativekoala.enjoy.Enjoy.recordSuccess("))
        for (t in listOf("\"quiz\"", "\"flashcards\"", "\"podcast\"", "\"summary\"", "\"diagram\"")) {
            assertTrue(t, analytics.contains("trackReachedValue($t)"))
        }
    }

    /** Play policy: the Enjoy answer never decides whether the card shows; the card code does not know Enjoy exists. */
    @Test fun theCardNeverReadsEnjoy() {
        val utils = File("src/main/java/com/kreativekoala/scribeai/utils")
        for (name in listOf("InAppReviewHelper.kt", "ReviewPromptPolicy.kt", "ReviewSignals.kt")) {
            assertFalse("$name must not use Enjoy", utils.resolve(name).readText().contains("com.kreativekoala.enjoy"))
        }
        val nav = File("src/main/java/com/kreativekoala/scribeai/navigation/AppNavigation.kt").readText()
        val calls = Regex("""Enjoy\.maybeShow""").findAll(nav).count()
        assertEquals(1, calls)
        assertTrue(nav.contains("!InAppReviewHelper.reviewPending.value && InAppReviewHelper.enjoyMayShow()) {"))
    }

    @Test fun contentFailuresQuietTheCardButSignInMistakesDoNot() {
        for (f in com.kreativekoala.scribeai.utils.ErrorReportingService.UserFlow.values()) {
            val auth = f.name in setOf("SIGN_IN", "SIGN_UP", "SIGN_IN_WITH_GOOGLE", "SIGN_OUT", "PASSWORD_RESET")
            assertEquals(f.name, !auth, ReviewSignals.quietsReviewCard(f.name))
        }
        val src = java.io.File("src/main/java/com/kreativekoala/scribeai/utils/ErrorReportingService.kt").readText()
        assertTrue(src.contains("if (ReviewSignals.quietsReviewCard(flow.name)) InAppReviewHelper.recordCriticalError()"))
    }
}
