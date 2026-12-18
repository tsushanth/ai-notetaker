package com.kreativekoala.scribeai.utils

/** What the phone knows when Google's review card could be opened. Times are epoch milliseconds, 0 = never. */
data class ReviewFacts(
    /** Notes the user has made (without the welcome note), or null when Home is not the screen in front. */
    val notesOnHome: Int?,
    /** The user has opened one of their own notes since the review card was last considered. */
    val openedOwnNote: Boolean,
    /** How many times Google's review flow has been requested on this install. */
    val requestsMade: Int = 0,
    val lastPromptAt: Long = 0,
    val lastErrorAt: Long = 0
)

/**
 * May Google's review card be requested now? Only on Home, after the user opened one of their own notes and came back,
 * from the second note on, never within 2 hours of an error, at most once every 30 days and at most [MAX_REQUESTS]
 * times per install. Google has its own quota and does not tell the app whether the card showed, so a request is not
 * a review: asking again later lets Google decide. Nothing the user answered anywhere is an input (Play policy: no
 * sentiment gate). So it never covers a result the user is waiting for.
 */
object ReviewPromptPolicy {
    const val MIN_NOTES = 2
    const val MIN_DAYS_BETWEEN_REQUESTS = 30
    /** Hard cap per install, in case Google keeps not showing the card. */
    const val MAX_REQUESTS = 4
    private const val HOUR = 60 * 60 * 1000L
    private const val DAY = 24 * HOUR

    fun mayShow(facts: ReviewFacts, now: Long): Boolean = when {
        facts.requestsMade >= MAX_REQUESTS -> false
        (facts.notesOnHome ?: 0) < MIN_NOTES || !facts.openedOwnNote -> false
        facts.lastErrorAt > 0 && now - facts.lastErrorAt < 2 * HOUR -> false
        facts.lastPromptAt > 0 && now - facts.lastPromptAt < MIN_DAYS_BETWEEN_REQUESTS * DAY -> false
        else -> true
    }
}
