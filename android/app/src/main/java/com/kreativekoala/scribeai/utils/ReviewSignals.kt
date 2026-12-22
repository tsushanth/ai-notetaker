package com.kreativekoala.scribeai.utils

/**
 * Two small rules around Google's review card, kept pure so the JVM tests pin them.
 *
 * - Likely shown: Google never says whether its card appeared (it has its own quota). A flow that stayed open for at least
 *   [LIKELY_SHOWN_MIN_MS] almost certainly showed it; one that returned at once almost certainly did not. Same threshold
 *   as RatingKit's `shownMinMillis`, so the numbers compare across apps.
 * - "Enjoying ScribeAI?" (RatingKit-Android :enjoy) only ever comes AFTER the card: not before Google's flow has been
 *   requested once on this install, and never in the same app session as that request. It never decides whether the card
 *   shows: the card's own rules ([ReviewPromptPolicy]) have no answer of the user as an input.
 */
object ReviewSignals {
    const val LIKELY_SHOWN_MIN_MS = 1_000L

    fun likelyShown(elapsedMs: Long): Boolean = elapsedMs >= LIKELY_SHOWN_MIN_MS

    /** [requestsMade]: review flows requested on this install so far; [requestedThisProcess]: one was requested in this app session. */
    fun enjoyMayShow(requestsMade: Int, requestedThisProcess: Boolean): Boolean = requestsMade >= 1 && !requestedThisProcess
}
