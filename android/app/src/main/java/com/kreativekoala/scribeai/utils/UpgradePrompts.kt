package com.kreativekoala.scribeai.utils

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * The server said a non-paying user has used the free daily allowance (HTTP 429 DAILY_LIMIT_REACHED with
 * details.upgradeRequired true). [message] is the server's text; [feature] is which allowance ran out ("upload",
 * "ai_generations"), cleaned for use in analytics.
 */
data class UpgradeOffer(val message: String, val feature: String) {
    /** The `source` of the paywall_viewed event when the Go Pro screen is opened from this offer. */
    val paywallSource: String get() = "daily_allowance_$feature"

    companion object {
        const val UNKNOWN_FEATURE = "unknown"

        /** Lower case, letters, digits and underscores only, at most 40 characters; "unknown" when nothing is left. */
        fun cleanFeature(raw: String?): String =
            raw.orEmpty().lowercase().replace(Regex("[^a-z0-9_]+"), "_").trim('_').take(40).ifEmpty { UNKNOWN_FEATURE }
    }
}

/**
 * One pending upgrade offer, shown by DailyAllowanceUpgradeHost over whatever screen is open. Plain state, no Android
 * types: the code that reads a limit response posts here from any thread, and the host collects it.
 */
object UpgradePrompts {
    private val _pending = MutableStateFlow<UpgradeOffer?>(null)
    val pending: StateFlow<UpgradeOffer?> = _pending.asStateFlow()

    /** Ask for the offer to be shown. A second identical offer while one is pending changes nothing. */
    fun offer(offer: UpgradeOffer) { _pending.value = offer }

    /** The offer was answered (Go Pro or Not now) or cannot be shown. */
    fun clear() { _pending.value = null }
}
