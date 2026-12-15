package com.kreativekoala.scribeai.utils

import android.app.Activity
import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import com.google.android.play.core.review.ReviewManagerFactory
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Smart, user-friendly in-app review prompts using Google Play In-App Review API.
 * Shows a soft prompt first ("Enjoying Scribe AI?"), then triggers the native review flow
 * only when user responds positively.
 */
object InAppReviewHelper {
    private const val TAG = "InAppReviewHelper"
    private const val PREFS_NAME = "review_helper_prefs"

    // Preference keys
    private const val KEY_SUCCESS_ACTIONS = "successful_actions_count"
    private const val KEY_USER_RATED = "user_has_rated"
    private const val KEY_USER_DECLINED = "user_declined_review"
    private const val KEY_LAST_PROMPT_TIME = "last_review_prompt_time"
    private const val KEY_LAST_ERROR_TIME = "last_critical_error_time"

    // State for showing soft prompt
    private val _showSoftPrompt = MutableStateFlow(false)
    val showSoftPrompt: StateFlow<Boolean> = _showSoftPrompt.asStateFlow()

    private var prefs: SharedPreferences? = null

    fun initialize(context: Context) {
        prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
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
     * Call when a critical error occurs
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

    fun homeLeft() { notesOnHome = null }

    /**
     * Show the soft prompt if [ReviewPromptPolicy] allows it now. Anywhere but on Home right after the user's own note,
     * for example just after a purchase, this does nothing.
     */
    fun checkAndShowPromptIfEligible() {
        val prefs = prefs ?: return
        val facts = ReviewFacts(
            notesOnHome = notesOnHome,
            openedOwnNote = openedOwnNote,
            alreadyRated = prefs.getBoolean(KEY_USER_RATED, false),
            declined = prefs.getBoolean(KEY_USER_DECLINED, false),
            lastPromptAt = prefs.getLong(KEY_LAST_PROMPT_TIME, 0),
            lastErrorAt = prefs.getLong(KEY_LAST_ERROR_TIME, 0)
        )
        if (!ReviewPromptPolicy.mayShow(facts, System.currentTimeMillis())) return
        // A "Not yet" from 30 or more days ago is over.
        if (facts.declined) prefs.edit().putBoolean(KEY_USER_DECLINED, false).apply()
        _showSoftPrompt.value = true
        FirebaseAnalyticsHelper.logReviewPromptShown()
        Log.d(TAG, "Showing soft review prompt")
    }

    /**
     * User tapped "Yes, I love it!" - launch Google Play review flow
     */
    fun userRespondedPositive(activity: Activity) {
        _showSoftPrompt.value = false
        prefs?.edit()?.putLong(KEY_LAST_PROMPT_TIME, System.currentTimeMillis())?.apply()

        // Track response
        FirebaseAnalyticsHelper.logReviewPromptResponse("positive")

        // Launch the native Google Play review flow
        launchReviewFlow(activity)

        // Assume they'll rate (we can't know for sure)
        prefs?.edit()?.putBoolean(KEY_USER_RATED, true)?.apply()
        Log.d(TAG, "User responded positive, launching review flow")
    }

    /**
     * User tapped "Not yet"
     */
    fun userRespondedNegative() {
        _showSoftPrompt.value = false
        prefs?.edit()
            ?.putBoolean(KEY_USER_DECLINED, true)
            ?.putLong(KEY_LAST_PROMPT_TIME, System.currentTimeMillis())
            ?.apply()
        FirebaseAnalyticsHelper.logReviewPromptResponse("negative")
        Log.d(TAG, "User declined review prompt")
    }

    /**
     * User dismissed without responding
     */
    fun userDismissed() {
        _showSoftPrompt.value = false
        prefs?.edit()?.putLong(KEY_LAST_PROMPT_TIME, System.currentTimeMillis())?.apply()
        FirebaseAnalyticsHelper.logReviewPromptResponse("dismissed")
        Log.d(TAG, "User dismissed review prompt")
    }

    /**
     * Launch the Google Play In-App Review flow
     */
    private fun launchReviewFlow(activity: Activity) {
        val reviewManager = ReviewManagerFactory.create(activity)
        val requestFlow = reviewManager.requestReviewFlow()

        requestFlow.addOnCompleteListener { request ->
            if (request.isSuccessful) {
                val reviewInfo = request.result
                val flow = reviewManager.launchReviewFlow(activity, reviewInfo)
                flow.addOnCompleteListener {
                    Log.d(TAG, "Review flow completed")
                }
            } else {
                Log.e(TAG, "Failed to request review flow: ${request.exception?.message}")
            }
        }
    }

    /**
     * Reset for testing
     */
    fun resetForTesting() {
        prefs?.edit()?.clear()?.apply()
        _showSoftPrompt.value = false
        Log.d(TAG, "InAppReviewHelper reset for testing")
    }

    fun printDebugInfo() {
        val prefs = prefs ?: return
        Log.d(TAG, """
            InAppReviewHelper Debug:
            - Success actions: ${prefs.getInt(KEY_SUCCESS_ACTIONS, 0)}
            - User rated: ${prefs.getBoolean(KEY_USER_RATED, false)}
            - User declined: ${prefs.getBoolean(KEY_USER_DECLINED, false)}
            - Last prompt: ${prefs.getLong(KEY_LAST_PROMPT_TIME, 0)}
        """.trimIndent())
    }
}
