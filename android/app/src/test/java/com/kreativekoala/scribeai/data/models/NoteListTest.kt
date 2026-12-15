package com.kreativekoala.scribeai.data.models

import com.kreativekoala.scribeai.utils.TutorialContent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NoteListTest {
    private fun note(id: String, createdAt: String, sourceType: String = "youtube") =
        Note(id = id, userId = "u", title = id, content = "", sourceType = sourceType, createdAt = createdAt, updatedAt = createdAt)

    private val welcome = note(TutorialContent.TUTORIAL_ID, "2026-12-15T01:00:00Z", "tutorial")
    private val serverCopy = note("server-copy", "2026-12-15T01:00:02+00:00", "tutorial")

    @Test fun aNewAccountWithOneNoteHasNoCountLine() {
        // The bug: the welcome note is only on the phone, so the list had 2 and the server said 1.
        assertNull(notesCountLine(listed = 2, total = 1, hasMore = false))
        assertNull(notesCountLine(listed = 2, total = 2, hasMore = false))
        assertNull(notesCountLine(listed = 0, total = 0, hasMore = false))
    }

    @Test fun theLineIsShownWhileMoreNotesCanBeLoadedAndNeverCountsMoreThanThereAre() {
        assertEquals(21 to 45, notesCountLine(listed = 21, total = 45, hasMore = true))
        assertNull(notesCountLine(listed = 21, total = 21, hasMore = true))
        assertNull(notesCountLine(listed = 21, total = 20, hasMore = true))
        assertNull(notesCountLine(listed = 45, total = 45, hasMore = false))
    }

    @Test fun theServerCopyOfTheWelcomeNoteIsNotListedTwice() {
        val real = note("a", "2026-12-15T01:15:00+00:00")
        assertEquals(listOf("a", TutorialContent.TUTORIAL_ID), notesForDisplay(listOf(welcome, serverCopy, real, real)).map { it.id })
    }

    @Test fun newestFirstByMomentWhateverTheSpelling() {
        val listed = notesForDisplay(listOf(
            note("no-date", ""),
            note("older", "2026-12-15T01:15:00+00:00"),
            note("newest", "2026-12-14T18:30:00-08:00"), // 02:30 UTC on the 15th, though its text sorts before the others
            note("newer", "2026-12-15T01:15:00.5Z")
        ))
        assertEquals(listOf("newest", "newer", "older", "no-date"), listed.map { it.id })
    }
}
