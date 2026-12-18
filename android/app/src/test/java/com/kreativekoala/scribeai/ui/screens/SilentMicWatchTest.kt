package com.kreativekoala.scribeai.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A microphone that gives only zero samples is reported while recording, instead of failing later as "no speech". */
class SilentMicWatchTest {
    @Test fun allZeroSamplesAreReportedAfterTheGracePeriod() {
        val watch = SilentMicWatch()
        val seen = (1..SILENT_MIC_SECONDS).map { watch.reading(0) }
        assertEquals(List(SILENT_MIC_SECONDS - 1) { false } + true, seen)
        assertTrue(watch.reading(0))
    }

    @Test fun aQuietRoomIsNotSilence() {
        val watch = SilentMicWatch()
        repeat(60) { assertFalse(watch.reading(if (it == 0) 0 else 3)) } // the first reading of a new recorder is always 0
    }

    @Test fun soundClearsTheWarning() {
        val watch = SilentMicWatch()
        repeat(SILENT_MIC_SECONDS) { watch.reading(0) }
        assertFalse(watch.reading(1200))
        repeat(SILENT_MIC_SECONDS - 1) { assertFalse(watch.reading(0)) }
        assertTrue(watch.reading(0))
    }

    @Test fun theScreenShowsTheWarningFromAString() {
        val vm = java.io.File("src/main/java/com/kreativekoala/scribeai/ui/screens/RecordingViewModel.kt").readText()
        assertTrue("the recorder's level feeds the watch", vm.contains("watch.reading(level)"))
        val screen = java.io.File("src/main/java/com/kreativekoala/scribeai/ui/screens/RecordingScreen.kt").readText()
        assertTrue(screen.contains("R.string.recording_mic_silent"))
    }
}
