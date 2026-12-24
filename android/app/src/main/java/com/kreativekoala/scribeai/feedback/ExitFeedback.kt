package com.kreativekoala.scribeai.feedback

import android.content.Context
import android.os.Build
import com.kreativekoala.scribeai.BuildConfig
import com.kreativekoala.scribeai.R
import com.kreativekoala.ratingkit.RatingKit
import com.kreativekoala.usersignal.AndroidSignalStores
import com.kreativekoala.usersignal.DeviceInfo
import com.kreativekoala.usersignal.FieldMode
import com.kreativekoala.usersignal.FormConfig
import com.kreativekoala.usersignal.FormFamily
import com.kreativekoala.usersignal.HostState
import com.kreativekoala.usersignal.Localized
import com.kreativekoala.usersignal.Option
import com.kreativekoala.usersignal.Origin
import com.kreativekoala.usersignal.PromptContext
import com.kreativekoala.usersignal.PromptHandle
import com.kreativekoala.usersignal.PromptResult
import com.kreativekoala.usersignal.Question
import com.kreativekoala.usersignal.QuestionType
import com.kreativekoala.usersignal.SignalConfig
import com.kreativekoala.usersignal.SignalEngine
import com.kreativekoala.usersignal.SignalStores
import com.kreativekoala.usersignal.Signals
import com.kreativekoala.usersignal.Transport
import com.kreativekoala.usersignal.Transports
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Exit questions (UserSignalKit, same server as the app's lifecycle questions: Supabase app_lifecycle.feedback, app id "scribeai").
 *
 * - Why are you cancelling? when the person comes back from Google Play's subscription page (opened from the menu). It never
 *   stands between them and cancelling: the page opens first, the question waits until they return.
 * - Why are you leaving? after the account was deleted, only when no reason was picked in the delete dialog (never asked twice).
 * - What is not working for you? from "Send feedback" in the menu, every time the person taps it (they asked for it). Where the
 *   question cannot show (Android 7 or older), the row opens an email to support instead.
 *
 * The cancel and delete questions are shown at most once, every question is always dismissible, and "Don't ask again" stops the
 * cancel and delete questions (not the row: tapping it is asking). Nothing identifies the person: no
 * install id (sendSigId = false), no context keys, no account data. Only the chosen option id, the optional note they type, app
 * version (+test for debug and .prtest builds), Android SDK and language. Independent of the daily lifecycle check-in switch:
 * nothing here can be linked to a person or an install. ScribeAI's own "welcome back" question stays in lifecycle/.
 */
object ExitFeedback {
    const val APP_ID = "scribeai"
    const val TRIGGER_DELETE = "delete_account"
    const val TRIGGER_CANCEL = "cancel_subscription"
    const val TRIGGER_SETTINGS = "settings_feedback"
    const val SUPPORT_EMAIL = "support@kreativekoala.llc"

    private const val PREFS = "exit_feedback"
    private const val KEY_PENDING_TRIGGER = "pending_trigger"

    private val NOTE_MODE = FieldMode.OPTIONAL

    // The server stores ids only. The text on screen comes from string resources in every shipped language (ExitFeedbackHost):
    // the questions from strings_exit.xml, the reasons from the delete dialog's translated reasons. The config carries the ids.
    private fun chips(id: String, options: List<Pair<String, Int>>) = Question(
        id = id, type = QuestionType.CHIPS, prompt = Localized.en(id),
        options = options.map { (oid, _) -> Option(oid, Localized.en(oid)) },
    )

    const val QUESTION_CANCEL = "why_cancel"
    const val QUESTION_LEAVING = "why_leaving"
    const val QUESTION_NOT_WORKING = "not_working"

    /** Why people leave ScribeAI: option id (what the server stores) to its translated label. */
    val LEAVING_REASONS: List<Pair<String, Int>> = listOf(
        "price" to R.string.deletion_reason_too_expensive,
        "not_useful" to R.string.deletion_reason_not_useful,
        "not_working" to R.string.deletion_reason_bugs,
        "too_complicated" to R.string.deletion_reason_too_complicated,
        "other_app" to R.string.deletion_reason_found_alternative,
        "privacy" to R.string.deletion_reason_privacy,
        "other" to R.string.deletion_reason_other,
    )

    /** "Send feedback": what is not working, for someone who is still here. */
    val NOT_WORKING_REASONS: List<Pair<String, Int>> = listOf(
        "not_working" to R.string.deletion_reason_bugs,
        "missing_feature" to R.string.exit_reason_missing_feature,
        "too_complicated" to R.string.deletion_reason_too_complicated,
        "price" to R.string.deletion_reason_too_expensive,
        "not_useful" to R.string.deletion_reason_not_useful,
        "other" to R.string.deletion_reason_other,
    )

    fun questionRes(questionId: String): Int = when (questionId) {
        QUESTION_CANCEL -> R.string.exit_q_cancel
        QUESTION_NOT_WORKING -> R.string.exit_q_not_working
        else -> R.string.exit_q_leaving
    }

    fun optionRes(optionId: String): Int =
        (LEAVING_REASONS + NOT_WORKING_REASONS).firstOrNull { it.first == optionId }?.second ?: R.string.deletion_reason_other

    fun config(): SignalConfig = SignalConfig(
        app = APP_ID,
        forms = listOf(
            FormConfig(
                id = "exit_delete", family = FormFamily.EXIT, triggers = setOf(TRIGGER_DELETE),
                questions = listOf(chips(QUESTION_LEAVING, LEAVING_REASONS)),
                maxShows = 1, note = NOTE_MODE,
            ),
            FormConfig(
                id = "exit_cancel", family = FormFamily.EXIT, triggers = setOf(TRIGGER_CANCEL),
                questions = listOf(chips(QUESTION_CANCEL, LEAVING_REASONS)),
                maxShows = 1, note = NOTE_MODE,
            ),
            FormConfig(
                id = "exit_settings", family = FormFamily.EXIT, triggers = setOf(TRIGGER_SETTINGS),
                questions = listOf(chips(QUESTION_NOT_WORKING, NOT_WORKING_REASONS)),
                maxShows = 3, note = NOTE_MODE,
            ),
        ),
        ctxKeys = emptyList(),
        sendSigId = false,
    )

    private val _pending = MutableStateFlow<PromptHandle?>(null)
    val pending: StateFlow<PromptHandle?> = _pending.asStateFlow()

    @Volatile private var signals: Signals? = null

    /** For tests: build the engine over any stores and transport. */
    fun create(stores: SignalStores, transport: Transport, device: DeviceInfo = DeviceInfo()): Signals =
        SignalEngine(config = config(), stores = stores, transport = transport, device = device, host = HostState { emptySet() })

    /** "1.2.3" in a store build; "1.2.3+test" in debug and .prtest builds, so test answers are easy to tell apart (and delete). */
    fun versionLabel(versionName: String, debug: Boolean, packageName: String): String =
        if (debug || packageName.endsWith(".prtest")) "$versionName+test" else versionName

    private fun engine(context: Context): Signals? {
        signals?.let { return it }
        if (Build.VERSION.SDK_INT < 26) return null
        return synchronized(this) {
            signals ?: try {
                val app = context.applicationContext
                create(
                    stores = AndroidSignalStores.create(app, "exit_feedback_signals"),
                    transport = Transports.create(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY),
                    device = DeviceInfo(
                        appVersion = versionLabel(BuildConfig.VERSION_NAME, BuildConfig.DEBUG, app.packageName),
                        osSdk = Build.VERSION.SDK_INT,
                        locale = java.util.Locale.getDefault().toLanguageTag(),
                    ),
                ).also { signals = it }
            } catch (_: Throwable) {
                null
            }
        }
    }

    /** Call from MainActivity.onCreate on a fresh launch (not a rotation): sends anything left from an offline answer. */
    fun onColdStart(context: Context) {
        val e = engine(context) ?: return
        try { e.onSessionStart() } catch (_: Throwable) {}
        flushAsync()
    }

    /** MainActivity onResume: a question waiting for the person to come back (from Play's subscription page) is asked now. */
    fun onResumed(context: Context) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val trigger = prefs.getString(KEY_PENDING_TRIGGER, null) ?: return
        prefs.edit().remove(KEY_PENDING_TRIGGER).apply()
        engine(context)
        request(trigger)
    }

    /** The person is about to open Google Play's subscription page (manage / cancel). The question waits until they come back. */
    fun onSubscriptionPageOpened(context: Context) {
        engine(context)
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_PENDING_TRIGGER, TRIGGER_CANCEL).apply()
    }

    /** The account was deleted on the server. [reasonPicked]: a reason was chosen in the delete dialog, so nothing is asked again. */
    fun onAccountDeleted(context: Context, reasonPicked: Boolean) {
        if (reasonPicked) return
        engine(context)
        request(TRIGGER_DELETE)
    }

    /**
     * The person tapped "Send feedback". Returns true when the question is on screen; false when it could not be shown (Android 7
     * or older, the engine failed to start), and the caller opens an email to [SUPPORT_EMAIL] instead.
     */
    fun onSettingsFeedback(context: Context): Boolean {
        engine(context)
        return request(TRIGGER_SETTINGS, Origin.USER_REQUESTED) is PromptResult.Granted
    }

    fun finished(handle: PromptHandle) {
        if (_pending.value === handle) _pending.value = null
        flushAsync()
    }

    private fun request(trigger: String, origin: Origin = Origin.USER_ACTION): PromptResult? {
        val e = signals ?: return null
        val r = try { e.requestPrompt(trigger, origin, FormFamily.EXIT, PromptContext()) } catch (_: Throwable) { return null }
        if (r is PromptResult.Granted) {
            _pending.value?.ignore()
            _pending.value = r.handle
            // One prompt per session: a Play review ask waits for the next cold start (RatingKit's session gate).
            try { RatingKit.noteOtherPromptShown() } catch (_: Throwable) {}
        }
        android.util.Log.d("ExitFeedback", "request $trigger -> ${r.javaClass.simpleName}") // i18n-ok
        return r
    }

    private fun flushAsync() {
        val e = signals ?: return
        Thread { try { e.flush() } catch (_: Throwable) {} }.apply { isDaemon = true }.start()
    }
}
