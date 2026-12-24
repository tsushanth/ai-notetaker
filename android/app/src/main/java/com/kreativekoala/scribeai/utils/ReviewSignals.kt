package com.kreativekoala.scribeai.utils

/**
 * Two small rules around Google's review card, kept pure so the JVM tests pin them.
 *
 * - Likely shown: Google never says whether its card appeared (it has its own quota). A flow that stayed open for at least
 *   [LIKELY_SHOWN_MIN_MS] almost certainly showed it; one that returned at once almost certainly did not. Same threshold
 *   as RatingKit's `shownMinMillis`, so the numbers compare across apps.
 * - the Enjoy question (RatingKit-Android :enjoy) never shares an app session with the card: not in the session that
 *   requested Google's flow, and the card is not requested in a session where the question was shown
 *   ([InAppReviewHelper.noteEnjoyShown]). Otherwise it follows the library's rule (after any finished action, from the first
 *   one; once per session). It never decides whether the card shows: the card's own rules ([ReviewPromptPolicy]) have no
 *   answer of the user as an input.
 * - Recent error: a failed flow the user was in (making or opening notes, AI tools, transcription, purchases) keeps the card
 *   away for 2 hours ([ReviewPromptPolicy]). Sign-in and sign-up failures do not: they are mostly a mistyped password, not a
 *   broken app. Limits, paywalls and expired sessions never reach this point (ReportRules).
 */
object ReviewSignals {
    const val LIKELY_SHOWN_MIN_MS = 1_000L

    fun likelyShown(elapsedMs: Long): Boolean = elapsedMs >= LIKELY_SHOWN_MIN_MS

    /** [requestedThisProcess]: Google's flow was requested in this app session. */
    fun enjoyMayShow(requestedThisProcess: Boolean): Boolean = !requestedThisProcess

    private val NOT_QUIETING = setOf("SIGN_IN", "SIGN_UP", "SIGN_IN_WITH_GOOGLE", "SIGN_OUT", "PASSWORD_RESET")

    /** [flowName]: ErrorReportingService.UserFlow name of a reported failure. True when it should keep the card away for a while. */
    fun quietsReviewCard(flowName: String): Boolean = flowName !in NOT_QUIETING
}
