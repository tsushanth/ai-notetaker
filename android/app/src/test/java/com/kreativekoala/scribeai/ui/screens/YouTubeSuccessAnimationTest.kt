package com.kreativekoala.scribeai.ui.screens

import com.kreativekoala.scribeai.ui.components.YouTubeProcessingStep
import org.junit.Assert.assertTrue
import org.junit.Test

class YouTubeSuccessAnimationTest {
    @Test
    fun successAppearsWithinAboutASecondAfterServerResponds() {
        val total = YouTubeSuccessAnimation.totalDelayMs(YouTubeProcessingStep.entries.size)
        assertTrue("post-response animation took $total ms", total <= 1200L)
    }

    @Test
    fun stepsStillTickVisibly() {
        assertTrue(YouTubeSuccessAnimation.STEP_IN_PROGRESS_MS > 0)
        assertTrue(YouTubeSuccessAnimation.STEP_COMPLETED_MS > 0)
    }
}
