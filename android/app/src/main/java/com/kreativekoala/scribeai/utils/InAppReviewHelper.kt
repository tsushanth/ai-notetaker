package com.kreativekoala.scribeai.utils

import android.app.Activity
import android.content.Context
import android.content.SharedPreferences
import android.os.SystemClock
import android.util.Log
import com.google.android.play.core.review.ReviewManagerFactory
import com.kreativekoala.ratingkit.RatingKit
import com.kreativekoala.scribeai.feedback.RatingCounters
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Google Play In-App Review. When [ReviewPromptPolicy] allows it, the app opens Google's review card directly.
 *
 * Play's guidelines forbid asking anything before or while the card shows (whether they enjoy the app, "Would you rate
 * us 5 stars?") and choosing who sees it by their answer. So there is no question of ours in front of it, and
 * nothing the user says anywhere in the app decides whether they get it: only usage, timing and recent errors do.
 * https://developer.android.com/guide/playcore/in-app-review
 */
object InAppReviewHelper {
    private const val TAG = "InAppReviewHelper"
    private const val PREFS_NAME = "review_helper_prefs"

    // Preference keys
    private const val KEY_SUCCESS_ACTIONS = "successful_actions_count"
    /**
     * Set by 58.44 when Google's review flow was launched (before 58.44: once the user answered "Yes, I love it!").
     * Read only: an install that has it and no [KEY_REVIEW_REQUESTS] counts as one request made.
     */
    private const val KEY_USER_RATED = "user_has_rated"
    /** How many times Google's review flow has been requested on this install (see [ReviewPromptPolicy.MAX_REQUESTS]). */
    private const val KEY_REVIEW_REQUESTS = "review_requests_made"
    /** Written before 58.44 when the user answered "Not yet". An answer must not decide who sees the card: removed on start. */
    private const val KEY_USER_DECLINED = "user_declined_review"
    private const val KEY_LAST_PROMPT_TIME = "last_review_prompt_time"
    private const val KEY_LAST_ERROR_TIME = "last_critical_error_time"

    /** True when Google's review card should be opened by the activity on screen ([launchPendingReview]). */
    private val _reviewPending = MutableStateFlow(false)
    val reviewPending: StateFlow<Boolean> = _reviewPending.asStateFlow()

    private var prefs: SharedPreferences? = null

    /** Google's flow was requested in this app session (not saved: a cold start is a new session). */
    @Volatile private var requestedThisProcess = false

    /** The Enjoy question was shown in this app session: no review card for the rest of it (Play: never right after it). */
    @Volatile private var enjoyShownThisProcess = false

    /** Called from the app's Enjoy event listener when the question appears. Reads no answer. */
    fun noteEnjoyShown() { enjoyShownThisProcess = true }

    fun initialize(context: Context) {
        prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .also { if (it.contains(KEY_USER_DECLINED)) it.edit().remove(KEY_USER_DECLINED).apply() }
        Log.d(TAG, "InAppReviewHelper initialized")
    }

    /**
     * Call when user successfully creates content (note, quiz, flashcard, etc.)
     */
    fun recordSuccessfulAction() {
        val currentCount = prefs?.getInt(KEY_SUCCESS_ACTIONS, 0) ?: 0
        prefs?.edit()?.putInt(KEY_SUCCESS_ACTIONS, currentCount + 1)?.apply()
        Log.d(TAG, "Successful action recorded: ${currentCount + 1}")
    }

    /**
     * A failure the user saw (from ErrorReportingService, see [ReviewSignals.quietsReviewCard]): no review card for 2 hours
     * ([ReviewPromptPolicy]).
     */
    fun recordCriticalError() {
        prefs?.edit()?.putLong(KEY_LAST_ERROR_TIME, System.currentTimeMillis())?.apply()
        Log.d(TAG, "Critical error recorded")
    }

    // Not saved: after a restart the user opens a note again before being asked.
    private var openedOwnNote = false
    private var notesOnHome: Int? = null

    /** One of the user's own notes is on screen. */
    fun ownNoteOpened() { openedOwnNote = true }

    /** The user came back because they deleted it: not a moment to ask. */
    fun ownNoteDeleted() { openedOwnNote = false }

    /** Home is in front and quiet. [ownNotes] = notes the user has made, without the welcome note. */
    fun homeShown(ownNotes: Int) {
        notesOnHome = ownNotes
        checkAndShowPromptIfEligible()
        openedOwnNote = false
    }

    fun homeLeft() {
        notesOnHome = null
        _reviewPending.value = false
    }

    /**
     * Ask for Google's review card if [ReviewPromptPolicy] allows it now. Anywhere but on Home right after the user's
     * own note, for example just after a purchase, this does nothing.
     */
    fun checkAndShowPromptIfEligible() {
        val prefs = prefs ?: return
        if (enjoyShownThisProcess) return
        val facts = ReviewFacts(
            notesOnHome = notesOnHome,
            openedOwnNote = openedOwnNote,
            requestsMade = requestsMade(prefs),
            lastPromptAt = prefs.getLong(KEY_LAST_PROMPT_TIME, 0),
            lastErrorAt = prefs.getLong(KEY_LAST_ERROR_TIME, 0)
        )
        if (!ReviewPromptPolicy.mayShow(facts, System.currentTimeMillis())) return
        _reviewPending.value = true
        Log.d(TAG, "Review flow due")
    }

    /**
     * Opens Google's review card if one is due. Called by the activity on screen; no dialog of ours comes first.
     * Google decides whether the card actually shows (it has its own quota) and does not tell us, so this counts as
     * one request; [ReviewPromptPolicy] allows another after 30 days, up to its cap.
     */
    fun launchPendingReview(activity: Activity) {
        if (!_reviewPending.value) return
        _reviewPending.value = false
        prefs?.let {
            it.edit()
                .putLong(KEY_LAST_PROMPT_TIME, System.currentTimeMillis())
                .putInt(KEY_REVIEW_REQUESTS, requestsMade(it) + 1)
                .apply()
        }
        requestedThisProcess = true
        // One prompt per app session: the WhatsNew card and the the Enjoy question question stay away for the rest of it.
        RatingKit.noteOtherPromptShown()
        FirebaseAnalyticsHelper.logReviewPromptShown()
        RatingCounters.onReview(RatingCounters.Review.REQUESTED)
        launchReviewFlow(activity)
    }

    /**
     * May the Enjoy question be offered now? Not in the session that requested Google's card ([ReviewSignals.enjoyMayShow]);
     * the library decides the rest. Never reads an answer.
     */
    fun enjoyMayShow(): Boolean = ReviewSignals.enjoyMayShow(requestedThisProcess)

    private fun requestsMade(prefs: SharedPreferences): Int =
        prefs.getInt(KEY_REVIEW_REQUESTS, if (prefs.getBoolean(KEY_USER_RATED, false)) 1 else 0)

    /**
     * Launch the Google Play In-App Review flow
     */
    private fun launchReviewFlow(activity: Activity) {
        val reviewManager = ReviewManagerFactory.create(activity)
        val requestFlow = reviewManager.requestReviewFlow()

        requestFlow.addOnCompleteListener { request ->
            if (request.isSuccessful) {
                val reviewInfo = request.result
                val started = SystemClock.elapsedRealtime()
                val flow = reviewManager.launchReviewFlow(activity, reviewInfo)
                flow.addOnCompleteListener {
                    val elapsed = SystemClock.elapsedRealtime() - started
                    val likely = ReviewSignals.likelyShown(elapsed)
                    Log.d(TAG, "Review flow completed elapsed_ms=$elapsed likely_shown=$likely")
                    FirebaseAnalyticsHelper.logReviewPromptCompleted(likely, elapsed)
                    RatingCounters.onReview(if (likely) RatingCounters.Review.LIKELY_SHOWN else RatingCounters.Review.NOT_SHOWN)
                }
            } else {
                Log.e(TAG, "Failed to request review flow: ${request.exception?.message}")
                RatingCounters.onReview(RatingCounters.Review.REQUEST_FAILED)
            }
        }
    }

    /**
     * Reset for testing
     */
    fun resetForTesting() {
        prefs?.edit()?.clear()?.apply()
        _reviewPending.value = false
        Log.d(TAG, "InAppReviewHelper reset for testing")
    }

    fun printDebugInfo() {
        val prefs = prefs ?: return
        Log.d(TAG, """
            InAppReviewHelper Debug:
            - Success actions: ${prefs.getInt(KEY_SUCCESS_ACTIONS, 0)}
            - Review flow requests: ${requestsMade(prefs)}
            - Last prompt: ${prefs.getLong(KEY_LAST_PROMPT_TIME, 0)}
        """.trimIndent())
    }
}
