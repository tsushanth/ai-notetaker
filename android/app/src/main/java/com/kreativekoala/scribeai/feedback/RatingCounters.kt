package com.kreativekoala.scribeai.feedback

import android.content.Context
import android.os.Build
import android.provider.Settings
import com.kreativekoala.scribeai.BuildConfig
import com.kreativekoala.usersignal.CounterEvent
import com.kreativekoala.usersignal.FormFamily
import com.kreativekoala.usersignal.LifecycleEvent
import com.kreativekoala.usersignal.Payload
import com.kreativekoala.usersignal.Transports
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors

/**
 * Events of the Enjoy card (RatingKit-Android :enjoy) and of Google's review card (InAppReviewHelper) as id-free daily counters, so we
 * can see how often each is shown and answered. Review card triggers match the RatingKit apps: rating_ask (flow requested),
 * rating_card shown/ignored (likely shown or not, same 1 s rule as RatingKit) and rating_request_failed.
 * Same server and key as the exit questions (Supabase app_lifecycle.prompt_counters, app "scribeai"): each event adds 1 to a
 * (day, family, trigger, event) row. No install id, no version, no text. Debug builds send nothing; store robots, emulators and non-Play installs send with the trigger tagged ".robot".
 *
 * Nothing is sent once the person has said Not now / switched off the usage record (LifecycleReporter.declined).
 * Fire and forget: a counter that cannot be sent (offline) is lost. These are rare events and the counts are a floor.
 * The app sets ONE Enjoy event listener (Application.onCreate); it calls [onEnjoy] alongside its analytics forwarding.
 */
object RatingCounters {
    /** (trigger, event) for a RatingKit-Android :enjoy event, or null when it is not counted. [params] carries `step` for enjoy_abandoned. */
    fun forEnjoy(name: String, params: Map<String, String> = emptyMap()): Pair<String, LifecycleEvent>? = when (name) {
        "enjoy_prompt_shown" -> "enjoy" to LifecycleEvent.SHOWN
        "enjoy_yes" -> "enjoy_yes" to LifecycleEvent.ANSWERED
        "enjoy_no" -> "enjoy_no" to LifecycleEvent.ANSWERED
        "enjoy_dismissed" -> "enjoy" to LifecycleEvent.DISMISSED
        "enjoy_skip" -> "enjoy_feedback" to LifecycleEvent.DISMISSED
        "enjoy_feedback_sent" -> "enjoy_feedback_sent" to LifecycleEvent.ANSWERED
        "enjoy_email_opened" -> "enjoy_email_opened" to LifecycleEvent.ANSWERED
        "enjoy_abandoned" -> (if (params["step"] == "feedback") "enjoy_feedback" else "enjoy") to LifecycleEvent.IGNORED
        else -> null
    }

    /** Google's review flow, as InAppReviewHelper sees it. */
    enum class Review { REQUESTED, LIKELY_SHOWN, NOT_SHOWN, REQUEST_FAILED }

    /** (trigger, event) for a review card step: the same triggers and events as the RatingKit apps (family "pulse"). */
    fun forReview(step: Review): Pair<String, LifecycleEvent> = when (step) {
        Review.REQUESTED -> "rating_ask" to LifecycleEvent.SHOWN
        Review.LIKELY_SHOWN -> "rating_card" to LifecycleEvent.SHOWN
        Review.NOT_SHOWN -> "rating_card" to LifecycleEvent.IGNORED
        Review.REQUEST_FAILED -> "rating_request_failed" to LifecycleEvent.SHOWN
    }

    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "rating-counters").apply { isDaemon = true } }
    @Volatile private var enabled = false
    /** Why this install looks like a store robot or a non-Play install (RobotDevice), or null. Robots are tagged, not dropped. */
    @Volatile private var robot: String? = null

    /** Call once from Application.onCreate. Sets no listener: the app's single Enjoy listener calls [onEnjoy]. */
    fun init(context: Context) {
        robot = com.kreativekoala.ratingkit.RobotDevice.reason(context)
        enabled = try {
            !BuildConfig.DEBUG && Build.VERSION.SDK_INT >= 26 && BuildConfig.LIFECYCLE_APP_KEY.isNotBlank()
        } catch (_: Throwable) {
            false
        }
    }

    /** Counts one Enjoy event (no-op when disabled or not counted). Never throws. */
    fun onEnjoy(name: String, params: Map<String, String>) {
        forEnjoy(name, params)?.let { send(it) }
    }

    /** Counts one review card step (no-op when disabled). Never throws. */
    fun onReview(step: Review) {
        try { send(forReview(step)) } catch (_: Throwable) {}
    }

    private fun isTestLab(context: Context): Boolean =
        try { Settings.System.getString(context.contentResolver, "firebase.test.lab") == "true" } catch (_: Throwable) { false }

    private fun send(counter: Pair<String, LifecycleEvent>) {
        if (!enabled || com.kreativekoala.scribeai.lifecycle.LifecycleReporter.declined) return
        try {
            val day = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date())
            val payload = Payload.CounterPayload(CounterEvent(ExitFeedback.APP_ID, day, FormFamily.PULSE, com.kreativekoala.ratingkit.RobotDevice.tagTrigger(counter.first, robot), counter.second))
            io.execute {
                try { Transports.create(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY).send(payload) } catch (_: Throwable) {}
            }
        } catch (_: Throwable) {
        }
    }
}
