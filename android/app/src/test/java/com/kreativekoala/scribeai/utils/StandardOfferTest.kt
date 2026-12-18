package com.kreativekoala.scribeai.utils

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The normal purchase sells the plan's intended trial, else its base plan; never promo, win-back or retention offers. */
class StandardOfferTest {
    private data class Offer(val basePlanId: String, val offerId: String?)

    private fun pick(productId: String, vararg offers: Offer) =
        StandardOffer.pick(productId, offers.toList(), { it.basePlanId }, { it.offerId })

    private val Y = SubscriptionManager.YEARLY_SUB_ID
    private val M = SubscriptionManager.MONTHLY_SUB_ID
    private val yBase = Offer("yearly-base", null)
    private val yTrial = Offer("yearly-base", "free-trial-7d")
    private val yPromo = Offer("yearly-base", "promo-1month-free")
    private val yWinback = Offer("yearly-base", "winback14")
    private val yRetention = Offer("yearly-base", "retention-yearly-25x1")

    @Test fun `yearly takes the 7-day trial even when the promo comes first`() {
        assertEquals(yTrial, pick(Y, yPromo, yWinback, yTrial, yBase))
        assertEquals(yTrial, pick(Y, yWinback, yRetention, yPromo, yBase, yTrial))
    }

    @Test fun `no trial returned (already used) means the base plan, never the promo or win-back`() {
        assertEquals(yBase, pick(Y, yPromo, yWinback, yRetention, yBase))
        assertEquals(yBase, pick(Y, Offer("yearly-base", "some-new-offer"), yBase))
    }

    @Test fun `monthly takes its own trial, else its base plan`() {
        val mBase = Offer("monthly-base", null)
        val mTrial = Offer("monthly-base", "free-trial-3d")
        val mWinback = Offer("monthly-base", "winback14")
        assertEquals(mTrial, pick(M, mWinback, mTrial, mBase))
        assertEquals(mBase, pick(M, mWinback, mBase))
        // The yearly plan's trial id is not a monthly trial.
        assertEquals(mBase, pick(M, Offer("monthly-base", "free-trial-7d"), mBase))
    }

    @Test fun `offers on another base plan or an unknown product are ignored`() {
        assertEquals(yBase, pick(Y, Offer("yearly-prepaid", null), Offer("yearly-prepaid", "free-trial-7d"), yBase))
        assertNull(pick(Y, yPromo, yWinback))
        assertNull(pick("scribe_ai_weekly", Offer("weekly-base", null)))
    }
}
