package com.kreativekoala.scribeai.utils

import com.kreativekoala.scribeai.navigation.Screen
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class CreatedNoteTest {
    private val id = "3f2b8c1e-0d4a-4f6b-9a3e-5c7d8e9f0a1b"

    @Test fun readsTheNoteIdFromTheVideoAnswer() {
        assertEquals(id, CreatedNote.idFromVideoResponse("""{"success":true,"data":{"note":{"id":"$id","title":"T"},"stats":{"words":3}}}"""))
    }

    @Test fun anAnswerWithoutAnIdGivesNull() {
        for (body in listOf(null, "", "<html>", "[]", "{}", """{"data":null}""", """{"data":{}}""", """{"data":{"note":null}}""",
            """{"data":{"note":{"id":null}}}""", """{"data":{"note":{"id":""}}}""")) {
            assertNull("$body", CreatedNote.idFromVideoResponse(body))
        }
    }

    @Test fun viewNoteOpensTheNoteThatWasMade() {
        assertEquals("note/$id", Screen.NoteDetail.routeForCreated(id))
        // "note/" is not a screen and opening it would crash; "null" is what optString gives for a JSON null.
        for (missing in listOf(null, "", "  ", "null")) assertNull(Screen.NoteDetail.routeForCreated(missing))
    }

    @Test fun everyReadyScreenSendsViewNoteToTheNoteAndNotHome() {
        // The bug: "View Note" and "Go to Home" shared one callback that only went back.
        val nav = main("navigation/AppNavigation.kt")
        for (screen in listOf("YouTubeInputScreen(", "PDFUploadScreen(")) {
            assertTrue(screen, nav.substringAfter(screen).substringBefore("composable(").contains("onViewNote = ::openCreatedNote"))
        }
        assertTrue(nav.substringAfter("RecordingScreen(").substringBefore("composable(").contains("onNavigateToNote = ::openCreatedNote"))
        assertTrue(main("ui/screens/YouTubeInputScreen.kt").contains("onViewNote = { onViewNote(state.noteId) }"))
        assertTrue(main("ui/screens/PDFUploadScreen.kt").contains("onViewNote = { onViewNote(state.noteId) }"))
        assertTrue(main("ui/screens/RecordingScreen.kt").contains("onViewNote = { onNavigateToNote(state.noteId) }"))
        assertFalse(main("ui/screens/YouTubeInputScreen.kt").contains("ProcessingState.Success()"))
    }

    private fun main(path: String) = File("src/main/java/com/kreativekoala/scribeai/$path").readText()
}
