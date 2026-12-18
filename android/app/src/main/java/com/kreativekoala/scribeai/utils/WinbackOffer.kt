package com.kreativekoala.scribeai.utils

/**
 * The win-back offer: Google Play's developer-determined offer tagged [TAG] (14 days free, then the normal monthly price,
 * card required, renews unless cancelled). Google Play returns it to every app that asks, so:
 *  - the normal Go Pro screen never uses it ([standard] leaves it out), and
 *  - it is offered only when the server says this account is eligible (GET /api/offers/winback), and found by its tag,
 *    never by its place in Google Play's list ([pick]).
 */
object WinbackOffer {
    const val TAG = "winback14"
    /** The plan the card offers: the monthly plan (14 days free, then the monthly price). */
    const val PRODUCT_ID = SubscriptionManager.MONTHLY_SUB_ID

    data class Phase(val priceAmountMicros: Long, val billingPeriod: String, val formattedPrice: String)
    data class Candidate(val offerId: String?, val offerToken: String, val tags: List<String>, val phases: List<Phase>)

    /** What the card says, and the token that opens Google Play's purchase screen for this offer. */
    data class Terms(val freeDays: Int, val price: String, val offerToken: String)

    fun isWinback(offer: Candidate): Boolean = TAG in offer.tags

    /** Every offer except the win-back one, in Google Play's order (what the Go Pro screen picked from before). */
    fun standard(offers: List<Candidate>): List<Candidate> = offers.filterNot(::isWinback)

    /** The offer tagged [TAG] made of exactly one free phase then a paid monthly phase, or null. */
    fun pick(offers: List<Candidate>): Terms? {
        val offer = offers.firstOrNull(::isWinback) ?: return null
        if (offer.phases.size != 2) return null
        val (free, paid) = offer.phases
        if (free.priceAmountMicros != 0L || paid.priceAmountMicros <= 0L || paid.billingPeriod != "P1M") return null
        val days = periodToDays(free.billingPeriod) ?: return null
        return Terms(days, paid.formattedPrice, offer.offerToken)
    }

    /** ISO-8601 period (P14D, P2W, P1M) to days; a month counts as 30. Null if malformed or zero. */
    fun periodToDays(period: String): Int? {
        val m = Regex("^P(?:(\\d+)Y)?(?:(\\d+)M)?(?:(\\d+)W)?(?:(\\d+)D)?$").matchEntire(period) ?: return null
        if (m.groupValues.drop(1).all { it.isEmpty() }) return null
        val (y, mo, w, d) = m.groupValues.drop(1).map { it.toLongOrNull() ?: 0L }
        val days = y * 365 + mo * 30 + w * 7 + d
        return if (days in 1..Int.MAX_VALUE) days.toInt() else null
    }
}
