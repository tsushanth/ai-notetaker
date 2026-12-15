package com.kreativekoala.scribeai.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Test

class RecordingRetryTest {
    @Test
    fun `after a failed upload the recording is offered again`() =
        assertEquals(RecordingScreenState.ReviewingRecording, stateForRetry(stopped = true, bytes = 74_144))

    @Test
    fun `without a usable recording a new one is started`() {
        assertEquals(RecordingScreenState.Idle, stateForRetry(stopped = true, bytes = 0))
        assertEquals(RecordingScreenState.Idle, stateForRetry(stopped = false, bytes = 74_144)) // stopping failed: the file is not complete
    }
}
