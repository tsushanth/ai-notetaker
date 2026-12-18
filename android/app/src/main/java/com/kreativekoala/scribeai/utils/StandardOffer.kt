package com.kreativekoala.scribeai.utils

/**
 * The offer the normal Go Pro screen sells, named explicitly per plan.
 *
 * Google Play returns every offer the buyer is eligible for, in an order it does not promise. Besides the base plan and
 * its trial these include offers meant only for other flows (the win-back offer `winback14`, the untagged
 * `promo-1month-free` on the yearly plan, retention offers). Taking "the first offer that is not X" could therefore
 * sell any new or untagged offer by accident. Instead the normal purchase takes:
 *  1. the plan's intended trial offer ([Plan.trialOfferId]) on the plan's base plan, if Google Play returned it
 *     (it is not returned to buyers who already used a trial), otherwise
 *  2. the base plan itself (the entry with no offer id).
 * Any other offer is never picked here. If an offer is renamed in Play Console, the purchase falls back to the base
 * plan (no trial) rather than to some other offer.
 */
object StandardOffer {
    data class Plan(val basePlanId: String, val trialOfferId: String?)

    /** Play Console ids, checked against the Play Developer API on 2026-12-18. */
    val PLANS: Map<String, Plan> = mapOf(
        SubscriptionManager.MONTHLY_SUB_ID to Plan(basePlanId = "monthly-base", trialOfferId = "free-trial-3d"),
        SubscriptionManager.YEARLY_SUB_ID to Plan(basePlanId = "yearly-base", trialOfferId = "free-trial-7d"),
    )

    /**
     * The intended trial, else the base plan, else null (unknown product, or Google Play did not return the base plan).
     * [basePlanId] and [offerId] read an entry of Google Play's offer list; [offerId] is null for the base plan itself.
     */
    fun <T> pick(productId: String, offers: List<T>, basePlanId: (T) -> String, offerId: (T) -> String?): T? {
        val plan = PLANS[productId] ?: return null
        val onPlan = offers.filter { basePlanId(it) == plan.basePlanId }
        return plan.trialOfferId?.let { trial -> onPlan.firstOrNull { offerId(it) == trial } }
            ?: onPlan.firstOrNull { offerId(it) == null }
    }
}
