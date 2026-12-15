package com.kreativekoala.scribeai.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Texts that once said something untrue. Compose screens do not run on the JVM here, so the source is checked. */
class ScreenTextTest {

    private fun source(name: String) = File("src/main/java/com/kreativekoala/scribeai/ui/$name").readText()

    @Test
    fun eachReadyScreenNamesItsOwnSource() {
        val texts = mapOf(
            "screens/RecordingScreen.kt" to "note_ready_description",
            "screens/PDFUploadScreen.kt" to "note_ready_document",
            "components/ProcessingSteps.kt" to "note_ready_video", // YouTube
        )
        for ((file, expected) in texts) {
            val used = Regex("R\\.string\\.(note_ready_\\w+)").findAll(source(file)).map { it.groupValues[1] }.toList()
            assertEquals(file, listOf(expected), used)
            // The sentence can wrap to two lines: centred, like the heading above it.
            val text = source(file).substringAfter("R.string.$expected)").substringBefore("\n        )")
            assertTrue(file, text.contains("textAlign = TextAlign.Center"))
        }
    }

    @Test
    fun theHomeMenuShowsTheRealVersion() {
        val home = source("screens/HomeScreen.kt")
        assertTrue(home.contains("BuildConfig.VERSION_NAME"))
        assertFalse(Regex("\"v\\d").containsMatchIn(home))
    }

    /** Quiz and flashcards each show one position. The old header passed the total as the position ("Card 19 of 19"). */
    @Test
    fun quizAndFlashcardsShowOnePositionEach() {
        val detail = source("screens/NoteDetailScreen.kt")
        fun arguments(key: String) = Regex("R\\.string\\.$key, ([^)]*)\\)").findAll(detail).map { it.groupValues[1] }.toList()
        assertEquals(listOf("questionNumber, totalQuestions"), arguments("question_count_format"))
        assertEquals(listOf("number, total"), arguments("flashcard_count_format"))
        assertTrue(detail.contains("questionNumber = currentQuestionIndex + 1"))
        assertTrue(detail.contains("FlashcardItem(index + 1, flashcards.size,"))
    }

    /** Go Pro is drawn over the screen that opened it: Back closes Go Pro, not that screen or the app. */
    @Test
    fun backClosesGoPro() {
        assertTrue(source("screens/PaywallScreen.kt").contains("BackHandler(onBack = onDismiss)"))
    }
}
