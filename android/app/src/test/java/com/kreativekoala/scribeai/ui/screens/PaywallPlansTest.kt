package com.kreativekoala.scribeai.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class PaywallPlansTest {
    @Test fun plansAreShownAsSoonAsThereAreAny() {
        assertEquals(PlansStatus.READY, plansStatus(planCount = 2, timedOut = false))
        // They arrived after the wait was over, or after a retry.
        assertEquals(PlansStatus.READY, plansStatus(planCount = 1, timedOut = true))
    }

    @Test fun withoutPlansItWaitsAndThenOffersARetry() {
        assertEquals(PlansStatus.LOADING, plansStatus(planCount = 0, timedOut = false))
        assertEquals(PlansStatus.UNAVAILABLE, plansStatus(planCount = 0, timedOut = true))
    }

    @Test fun theScreenKeepsClearOfTheSystemBarsAndTheButtonDoesNotScroll() {
        val content = File("src/main/java/com/kreativekoala/scribeai/ui/screens/PaywallScreen.kt").readText()
            .substringAfter("internal fun TurboPaywallContent(").substringBefore("private fun TurboFeatureRow(")
        val inset = content.indexOf("WindowInsets.safeDrawing")
        val scroll = content.indexOf("verticalScroll(")
        assertTrue("insets go outside the scrolling part", inset in 0 until scroll)
        val benefits = content.indexOf("R.string.pro_feature_limits)")
        assertTrue("the benefits do not depend on the plans", benefits in scroll until content.indexOf("when (plans)"))
        assertTrue(content.indexOf("R.string.pro_go_pro") > content.indexOf("R.string.pro_terms"))
    }
}
