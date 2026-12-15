package com.kreativekoala.scribeai.utils

/** What the phone knows when the rating question could be asked. Times are epoch milliseconds, 0 = never. */
data class ReviewFacts(
    /** Notes the user has made (without the welcome note), or null when Home is not the screen in front. */
    val notesOnHome: Int?,
    /** The user has opened one of their own notes since the question was last considered. */
    val openedOwnNote: Boolean,
    val alreadyRated: Boolean = false,
    val declined: Boolean = false,
    val lastPromptAt: Long = 0,
    val lastErrorAt: Long = 0
)

/**
 * May "Enjoying Scribe AI?" be shown now? Only on Home, after the user opened one of their own notes and came back, and only
 * from the second note on. So it never covers a result the user is waiting for. How often it may come back is unchanged.
 */
object ReviewPromptPolicy {
    const val MIN_NOTES = 2
    private const val HOUR = 60 * 60 * 1000L
    private const val DAY = 24 * HOUR

    fun mayShow(facts: ReviewFacts, now: Long): Boolean = when {
        facts.alreadyRated -> false
        (facts.notesOnHome ?: 0) < MIN_NOTES || !facts.openedOwnNote -> false
        facts.declined && now - facts.lastPromptAt < 30 * DAY -> false
        facts.lastErrorAt > 0 && now - facts.lastErrorAt < 2 * HOUR -> false
        facts.lastPromptAt > 0 && now - facts.lastPromptAt < 7 * DAY -> false
        else -> true
    }
}
