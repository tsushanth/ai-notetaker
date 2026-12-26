package com.kreativekoala.scribeai

import com.kreativekoala.scribeai.utils.NotesReady
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NotesReadyTest {
    @Test fun postsOnlyOffScreenWithPermissionAndANote() {
        assertTrue(NotesReady.shouldPost(appVisible = false, permitted = true, noteId = "n1"))
        assertFalse(NotesReady.shouldPost(appVisible = true, permitted = true, noteId = "n1"))
        assertFalse(NotesReady.shouldPost(appVisible = false, permitted = false, noteId = "n1"))
        assertFalse(NotesReady.shouldPost(appVisible = false, permitted = true, noteId = ""))
        assertFalse(NotesReady.shouldPost(appVisible = false, permitted = true, noteId = null))
    }
}
