package com.kreativekoala.scribeai.utils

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

    @Test fun theExistingLimitsStay() {
        assertFalse(mayShow(ready.copy(alreadyRated = true)))
        assertFalse(mayShow(ready.copy(lastPromptAt = now - 7 * day + 1)))
        assertTrue(mayShow(ready.copy(lastPromptAt = now - 7 * day)))
        assertFalse(mayShow(ready.copy(declined = true, lastPromptAt = now - 30 * day + 1)))
        assertTrue(mayShow(ready.copy(declined = true, lastPromptAt = now - 30 * day)))
        assertFalse(mayShow(ready.copy(lastErrorAt = now - 2 * hour + 1)))
        assertTrue(mayShow(ready.copy(lastErrorAt = now - 2 * hour)))
    }
}
