package com.kreativekoala.scribeai.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class RecordingLeaveTest {
    private fun asks(state: RecordingScreenState, hasRecording: Boolean = true, reopened: Boolean = false) =
        asksBeforeLeaving(state, hasRecording, reopened)

    @Test fun `leaving asks while a recording runs or has not been sent`() {
        assertTrue(asks(RecordingScreenState.Recording))
        assertTrue(asks(RecordingScreenState.Paused))
        assertTrue(asks(RecordingScreenState.ReviewingRecording))
        assertTrue(asks(RecordingScreenState.Processing(RecordingStep.UPLOADING_AUDIO)))
        assertTrue(asks(RecordingScreenState.Error("x")))
        assertTrue(asks(RecordingScreenState.Error("x", dailyLimit = true)))
    }

    @Test fun `it does not ask when nothing is unsent or the person knows it is kept`() {
        assertFalse(asks(RecordingScreenState.Idle))
        assertFalse(asks(RecordingScreenState.Success("n1")))
        assertFalse(asks(RecordingScreenState.Processing(RecordingStep.TRANSCRIBING_AUDIO, uploadComplete = true)))
        assertFalse(asks(RecordingScreenState.Error("could not start"), hasRecording = false))
        assertFalse(asks(RecordingScreenState.ReviewingRecording, reopened = true))
        assertFalse(asks(RecordingScreenState.Error("x"), reopened = true))
    }

    /** Needs a recorder and an activity to run, so only the source can be checked here. */
    @Test fun `the recorder lives in the view model, which closes the file when the screen is left`() {
        val dir = File("src/main/java/com/kreativekoala/scribeai/ui/screens")
        assertFalse(File(dir, "RecordingScreen.kt").readText().contains("MediaRecorder"))
        val viewModel = File(dir, "RecordingViewModel.kt").readText()
        assertTrue(Regex("override fun onCleared\\(\\) \\{\\s+closeRecorder\\(\\)").containsMatchIn(viewModel))
        assertFalse("sending must outlive the screen", Regex("viewModelScope\\.launch \\{\\s+try").containsMatchIn(viewModel))
        val home = File(dir, "HomeScreen.kt").readText()
        assertEquals("account deletion removes the audio", 1, Regex("RecordingStore\\.getInstance\\(context\\)\\.deleteAll").findAll(home).count())
    }
}
