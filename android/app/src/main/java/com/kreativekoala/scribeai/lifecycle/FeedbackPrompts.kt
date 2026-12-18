package com.kreativekoala.scribeai.lifecycle

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.kreativekoala.scribeai.BuildConfig
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.io.File
import java.util.Locale

/**
 * App-side glue for the feedback question: builds the [FeedbackEngine] once the lifecycle feature is on, turns app events into
 * requests, and holds the one question the UI ([com.kreativekoala.scribeai.ui.lifecycle.FeedbackPromptHost]) should show.
 * Inert while the feature is off (no file, no request). The policy decides whether a request may show; a denial shows nothing.
 */
object FeedbackPrompts {
    private val _pending = MutableStateFlow<PromptHandle?>(null)
    val pending: StateFlow<PromptHandle?> = _pending.asStateFlow()

    @Volatile private var engine: FeedbackEngine? = null
    @Volatile private var appCtx: Context? = null
    @Volatile private var uiVisible = false
    private val main = Handler(Looper.getMainLooper())

    /** Screens where a question would be an interruption: recording, sign-in, sign-up, onboarding. */
    private val BUSY_SCREENS = setOf("recording", "login", "signup", "onboarding")
    fun isBusyScreen(screen: String?): Boolean = screen != null && screen in BUSY_SCREENS

    fun attach(context: Context) { appCtx = context.applicationContext }

    fun onSessionStart() { engine()?.onSessionStart() }

    /** Call from MainActivity.onCreate on a fresh launch (not a rotation) with the days since the previous cold start. */
    fun onColdStart(daysAway: Long?) {
        val e = engine() ?: return
        Thread { try { e.flush() } catch (_: Throwable) {} }.apply { isDaemon = true }.start()
        if (daysAway != null && daysAway >= ScribeAISignals.RETURN_AFTER_DAYS) scheduleReturn(attempts = 0)
    }

    /** MainActivity onStart / onStop. A question is never raised while the app is in the background; an open one is dropped (counted as ignored). */
    fun onUiVisible(visible: Boolean) {
        uiVisible = visible
        if (!visible) {
            _pending.value?.ignore()
            _pending.value = null
        }
    }

    /** Called by the app's failure hooks. */
    fun request(trigger: String) {
        if (!LifecycleReporter.enabled || !uiVisible) return
        val e = engine() ?: return
        val handle = try { e.request(trigger, isBusyScreen(LifecycleReporter.lastScreen())) } catch (_: Throwable) { null } ?: return
        _pending.value?.ignore()
        _pending.value = handle
    }

    /** The host calls this when a question is closed (answered, dismissed or dropped). */
    fun finished(handle: PromptHandle) {
        if (_pending.value === handle) _pending.value = null
        val e = engine ?: return
        Thread { try { e.flush() } catch (_: Throwable) {} }.apply { isDaemon = true }.start()
    }

    /** Consent withdrawn: forget prompt history and anything waiting to be sent. */
    fun wipe(context: Context) {
        _pending.value = null
        (engine ?: build(context.applicationContext))?.wipe()
        engine = null
    }

    // The "welcome back" question waits for the quiet period and a calm screen: retry every 5 s for up to a minute, then give up.
    private fun scheduleReturn(attempts: Int) {
        if (attempts > 12) return
        main.postDelayed({
            if (_pending.value != null) return@postDelayed
            if (isBusyScreen(LifecycleReporter.lastScreen()) || LifecycleReporter.lastScreen() == null) scheduleReturn(attempts + 1)
            else request(ScribeAISignals.TRIGGER_RETURN)
        }, if (attempts == 0) FeedbackLimits.QUIET_AFTER_SESSION_START_MS + 500 else 5_000)
    }

    private fun engine(): FeedbackEngine? {
        engine?.let { return it }
        if (!LifecycleReporter.enabled) return null
        val c = appCtx ?: return null
        return synchronized(this) { engine ?: build(c)?.also { engine = it } }
    }

    private fun build(c: Context): FeedbackEngine? = try {
        val dir = c.noBackupFilesDir
        val sender = LifecycleSender(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY, "signal")
        FeedbackEngine(
            store = FileFeedbackStore(File(dir, "lifecycle_feedback_v1.json")),
            outbox = FeedbackOutbox(File(dir, "lifecycle_outbox_v1.json")) { body -> if (sender.configured) sender.send(body).also { if (it == SendOutcome.DELETED) LifecycleReporter.onServerDeleted() } else SendOutcome.RETRY_LATER },
            context = {
                val s = LifecycleReporter.snapshot()
                val now = System.currentTimeMillis()
                AnswerContext(
                    sigId = s?.installId.orEmpty(), appVersion = BuildConfig.LIFECYCLE_VERSION, osSdk = Build.VERSION.SDK_INT,
                    locale = Locale.getDefault().toLanguageTag(),
                    daysSinceInstall = if (s == null || s.firstDay == 0L) 0 else epochDay(now) - s.firstDay,
                    screen = s?.lastScreen, error = s?.lastError,
                )
            },
        )
    } catch (_: Throwable) {
        null
    }
}
