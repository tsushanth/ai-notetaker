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

    /** Owner rule: "Enjoying?" never before the card. Only after one request, and never in the session that made it. */
    @Test fun enjoyOnlyAfterTheCardInALaterSession() {
        assertFalse(ReviewSignals.enjoyMayShow(requestsMade = 0, requestedThisProcess = false))
        assertFalse(ReviewSignals.enjoyMayShow(requestsMade = 1, requestedThisProcess = true))
        assertTrue(ReviewSignals.enjoyMayShow(requestsMade = 1, requestedThisProcess = false))
        assertTrue(ReviewSignals.enjoyMayShow(requestsMade = 4, requestedThisProcess = false))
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
}
