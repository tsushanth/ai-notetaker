package com.kreativekoala.scribeai.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class RecordingSizeTest {
    private val limit = 52_428_800L // ai-notetaker-backend/src/routes/recordings.js

    @Test fun `audio over the server's limit is not uploaded`() {
        assertNull(tooLargeToSend(0))
        assertNull(tooLargeToSend(limit))
        assertEquals(50, tooLargeToSend(limit + 1)?.second)
        assertTrue(tooLargeToSend(60L * 1024 * 1024)!!.first.startsWith("60"))
    }

    @Test fun `an hour and 45 minutes of speech fits`() {
        val audio = SPEECH_BIT_RATE / 8L * 105 * 60
        assertNull(tooLargeToSend(audio + audio / 50)) // 2% for the file's index
    }

    /** The recorder needs a phone, so only the source can be checked here. */
    @Test fun `speech is recorded in mono, and the size is checked before the upload`() {
        val viewModel = File("src/main/java/com/kreativekoala/scribeai/ui/screens/RecordingViewModel.kt").readText()
        assertTrue(viewModel.contains("setAudioChannels(1)"))
        assertTrue(viewModel.contains("setAudioEncodingBitRate(SPEECH_BIT_RATE)"))
        assertTrue(viewModel.indexOf("tooLargeToSend(file.length())") in 1 until viewModel.indexOf("sending.launch"))
    }
}
