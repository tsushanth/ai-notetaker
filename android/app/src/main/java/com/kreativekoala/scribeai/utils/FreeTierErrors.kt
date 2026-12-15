package com.kreativekoala.scribeai.utils

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.kreativekoala.scribeai.R

/**
 * The server answers HTTP 429 when a daily limit is hit. There are two kinds:
 *
 * - An abuse backstop, or a paying user at their own cap (`details.upgradeRequired` false or missing, and every older
 *   server): NOT a paywall. The message must be plain and must not tell the user to upgrade.
 * - The free daily allowance (`code` DAILY_LIMIT_REACHED and `details.upgradeRequired` true): the server's message offers
 *   Pro, it is shown as written, and the user is offered the Go Pro screen (see [UpgradePrompts]).
 */
object FreeTierErrors {
    // A daily-limit message must not push an upgrade unless the server says an upgrade is what helps: ignore text that does.
    private val UPSELL_WORDS = listOf("upgrade", "subscri", "premium")
    private const val MAX_MESSAGE_CHARS = 300
    private const val DAILY_LIMIT_CODE = "DAILY_LIMIT_REACHED"

    /**
     * What a limit response says. [message] is the server's text (`error`, else `message`), null when missing or too long.
     * [upgradeRequired] is true only for DAILY_LIMIT_REACHED with `details.upgradeRequired` true. Unknown fields are ignored.
     */
    data class DailyLimit(val message: String?, val upgradeRequired: Boolean, val feature: String?)

    /** Localized default message for a daily-limit response. */
    fun defaultMessage(): String = AppStrings.get(R.string.error_daily_limit)

    /** Reads a JSON error body. Never throws: a missing or malformed body is a limit with no message and no upgrade. */
    fun parse(errorBody: String?): DailyLimit {
        val obj = try {
            JsonParser.parseString(errorBody ?: "").asJsonObject
        } catch (e: Exception) {
            return DailyLimit(null, false, null)
        }
        val message = listOf("error", "message")
            .mapNotNull { key -> obj.string(key)?.trim() }
            .firstOrNull { it.isNotEmpty() }
            ?.takeIf { it.length <= MAX_MESSAGE_CHARS }
        val details = obj.get("details")?.takeIf { it.isJsonObject }?.asJsonObject
        val flag = details?.get("upgradeRequired")
        val upgrade = obj.string("code") == DAILY_LIMIT_CODE &&
            flag != null && flag.isJsonPrimitive && flag.asJsonPrimitive.isBoolean && flag.asBoolean
        val feature = (details?.string("feature") ?: details?.string("scope"))?.trim()?.takeIf { it.isNotEmpty() }
        return DailyLimit(message, upgrade, feature)
    }

    /**
     * The text to show for a limit response: the server's message, else [fallback]. Server text that pushes an upgrade is
     * used only when the server says upgradeRequired; otherwise [fallback] replaces it. Does nothing else.
     */
    fun messageFor(limit: DailyLimit, fallback: () -> String = ::defaultMessage): String {
        val text = limit.message
        val usable = text != null &&
            (limit.upgradeRequired || UPSELL_WORDS.none { text.contains(it, ignoreCase = true) })
        return if (usable) text!! else fallback()
    }

    /**
     * The message for a limit response (see [messageFor]). When the server says upgradeRequired, this also queues the
     * Go Pro offer ([UpgradePrompts.offer]), which makes the app show the message with a Go Pro button on whatever screen
     * is open. Every caller that turns a 429 body into text goes through here, so each of those screens gets the offer
     * without its own code.
     */
    fun dailyLimitMessage(errorBody: String?, fallback: () -> String = ::defaultMessage): String =
        limitMessageAndOffer(errorBody, fallback, UpgradePrompts::offer)

    /** [dailyLimitMessage] with the receiver of the upgrade offer given by the caller. */
    fun limitMessageAndOffer(errorBody: String?, fallback: () -> String, onUpgrade: (UpgradeOffer) -> Unit): String {
        val limit = parse(errorBody)
        val message = messageFor(limit, fallback)
        if (limit.upgradeRequired) offerUpgrade(limit, onUpgrade)
        return message
    }

    /** For a caller that builds its own text: only makes the upgrade offer, when the server says upgradeRequired. */
    fun offerUpgradeIfRequired(errorBody: String?, onUpgrade: (UpgradeOffer) -> Unit = UpgradePrompts::offer) {
        val limit = parse(errorBody)
        if (limit.upgradeRequired) offerUpgrade(limit, onUpgrade)
    }

    private fun offerUpgrade(limit: DailyLimit, onUpgrade: (UpgradeOffer) -> Unit) {
        // The dialog always has text: the server's, else the plain default.
        onUpgrade(UpgradeOffer(limit.message ?: defaultMessageOrEmpty(), UpgradeOffer.cleanFeature(limit.feature)))
    }

    private fun defaultMessageOrEmpty(): String = try { defaultMessage() } catch (e: Exception) { "" }

    private fun JsonObject.string(key: String): String? {
        val el = get(key)
        return if (el != null && el.isJsonPrimitive && el.asJsonPrimitive.isString) el.asString else null
    }

    /**
     * The failure for a limit response: [dailyLimitMessage] as its message (so the Go Pro offer is queued the same way),
     * and [DailyLimitException.upgradeOffered] true when that offer was made, which means the app-wide dialog already
     * shows the message.
     */
    fun dailyLimitException(
        errorBody: String?,
        fallback: () -> String = ::defaultMessage,
        onUpgrade: (UpgradeOffer) -> Unit = UpgradePrompts::offer
    ): DailyLimitException =
        DailyLimitException(limitMessageAndOffer(errorBody, fallback, onUpgrade), parse(errorBody).upgradeRequired)

    /**
     * Thrown for a 429 so callers can show the message as is: without a "failed" prefix, an error icon or a retry button
     * (trying again cannot work until the limit resets). [upgradeOffered]: the Go Pro dialog was queued with this message.
     */
    class DailyLimitException(message: String, val upgradeOffered: Boolean = false) : Exception(message)
}
