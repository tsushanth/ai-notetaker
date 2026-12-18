package com.kreativekoala.scribeai.utils

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReviewPromptPolicyTest {
    private val hour = 60 * 60 * 1000L
    private val day = 24 * hour
    private val now = 1_000 * day
    private val ready = ReviewFacts(notesOnHome = 2, openedOwnNote = true)

    private fun mayShow(facts: ReviewFacts) = ReviewPromptPolicy.mayShow(facts, now)

    @Test fun asksOnHomeAfterASecondNoteWasMadeAndANoteWasOpened() = assertTrue(mayShow(ready))

    @Test fun neverAfterTheFirstNote() {
        assertFalse(mayShow(ready.copy(notesOnHome = 0)))
        assertFalse(mayShow(ready.copy(notesOnHome = 1)))
    }

    @Test fun notBeforeANoteWasOpened() = assertFalse(mayShow(ready.copy(openedOwnNote = false)))

    @Test fun neverOverAnotherScreen() = assertFalse(mayShow(ready.copy(notesOnHome = null)))

    @Test fun notWithinTwoHoursOfAnError() {
        assertFalse(mayShow(ready.copy(lastErrorAt = now - 2 * hour + 1)))
        assertTrue(mayShow(ready.copy(lastErrorAt = now - 2 * hour)))
    }

    @Test fun askedAgainOnlyAfter30Days() {
        val once = ready.copy(requestsMade = 1)
        assertFalse(mayShow(once.copy(lastPromptAt = now - 1)))
        assertFalse(mayShow(once.copy(lastPromptAt = now - 7 * day)))
        assertFalse(mayShow(once.copy(lastPromptAt = now - 30 * day + 1)))
        assertTrue(mayShow(once.copy(lastPromptAt = now - 30 * day)))
        assertTrue(mayShow(once.copy(lastPromptAt = now - 90 * day)))
    }

    @Test fun theOtherRulesStillApplyAfter30Days() {
        val due = ready.copy(requestsMade = 1, lastPromptAt = now - 31 * day)
        assertFalse(mayShow(due.copy(openedOwnNote = false)))
        assertFalse(mayShow(due.copy(notesOnHome = null)))
        assertFalse(mayShow(due.copy(lastErrorAt = now - hour)))
    }

    @Test fun stopsAfterFourRequestsPerInstall() {
        assertEquals(4, ReviewPromptPolicy.MAX_REQUESTS)
        val longAgo = ready.copy(lastPromptAt = now - 365 * day)
        for (n in 0 until ReviewPromptPolicy.MAX_REQUESTS) assertTrue("request ${n + 1}", mayShow(longAgo.copy(requestsMade = n)))
        assertFalse(mayShow(longAgo.copy(requestsMade = 4)))
        assertFalse(mayShow(longAgo.copy(requestsMade = 10)))
    }

    @Test fun aSequenceOfRequestsIsSpacedAndCapped() {
        // Simulate a user who opens a note on Home every day for a year: the card is requested on days 0, 30, 60, 90 only.
        var facts = ready
        val requestedOn = mutableListOf<Int>()
        for (d in 0 until 365) {
            val t = now + d * day
            if (ReviewPromptPolicy.mayShow(facts, t)) {
                requestedOn += d
                facts = facts.copy(requestsMade = facts.requestsMade + 1, lastPromptAt = t)
            }
        }
        assertEquals(listOf(0, 30, 60, 90), requestedOn)
    }
}
