package com.kreativekoala.scribeai.lifecycle

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.kreativekoala.scribeai.BuildConfig
import com.kreativekoala.scribeai.utils.ErrorReportingService
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.io.File
import java.util.Locale
import java.util.concurrent.TimeUnit

/**
 * Entry point for the install lifecycle record: session count, last screen, last error, and a heartbeat sent at most once per
 * UTC day by WorkManager (network required, never on the main thread, failures are silent and back off).
 *
 * Does nothing at all unless [LifecycleGate] says so: endpoint + key compiled in (empty by default), the switch on (default OFF),
 * and the person tapped Allow on the wording that names what is sent. While it is off no file is written, no WorkManager call is
 * made and no request is sent. Declining or turning it off stops the work and deletes the on-phone record.
 * Why this cannot see an uninstall itself: Android sends the app no signal when it is removed, so "gone" is inferred
 * server-side from missing heartbeats (see docs/uninstall-capture.md).
 */
object LifecycleReporter {
    private const val TAG = "Lifecycle"
    private const val PREFS = "lifecycle_flags"
    private const val WORK_DAILY = "lifecycle_heartbeat"
    private const val WORK_NOW = "lifecycle_heartbeat_now"

    @Volatile private var appCtx: Context? = null
    @Volatile private var recorder: LifecycleRecorder? = null
    @Volatile private var on = false
    @Volatile private var switchedOn = false

    private val _consentPrompt = MutableStateFlow(ConsentPrompt.NONE)
    /** Which consent screen is due (ASK / REASK), NONE while the feature is off or the person has answered. */
    val consentPrompt: StateFlow<ConsentPrompt> = _consentPrompt.asStateFlow()

    private val _granted = MutableStateFlow(false)
    /** The person has allowed it (and the feature is available). Drives the menu entry's current state. */
    val granted: StateFlow<Boolean> = _granted.asStateFlow()

    private val _featureOnFlow = MutableStateFlow(false)
    /** [featureOn] as a flow, so the menu entry appears when the remote switch arrives after the first screen. */
    val featureOnFlow: StateFlow<Boolean> = _featureOnFlow.asStateFlow()

    /** Everything holds: the record is being kept and sent. */
    val enabled: Boolean get() = on

    /** The switch (flag, endpoint, key) is on, whatever the person has chosen: the menu entry and the consent screen may then show. */
    val featureOn: Boolean get() = switchedOn

    /** Call once from Application.onCreate. Cheap; never throws. */
    fun init(context: Context) {
        appCtx = context.applicationContext
        refresh()
    }

    /** Recomputes the gate and schedules or cancels the daily work. Call after the consent or the remote flag changes. */
    fun refresh() {
        val c = appCtx ?: return
        try {
            val p = prefs(c)
            val state = consentState(p)
            val version = p.getInt("consent_v", 0)
            switchedOn = LifecycleGate.featureOn(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY, opt(p, "override"), opt(p, "remote"), BuildConfig.LIFECYCLE_DEFAULT)
            on = switchedOn && LifecycleGate.consentGranted(state, version)
            _featureOnFlow.value = switchedOn
            _granted.value = on
            _consentPrompt.value = LifecycleGate.prompt(switchedOn, state, version)
            // WorkManager is touched only when there is something to schedule, or something scheduled earlier to cancel.
            if (on) {
                WorkManager.getInstance(c).enqueueUniquePeriodicWork(
                    WORK_DAILY, ExistingPeriodicWorkPolicy.KEEP,
                    // 24 h period with a 6 h flex window: the phones of one day do not all call in the same minute.
                    PeriodicWorkRequestBuilder<HeartbeatWorker>(24, TimeUnit.HOURS, 6, TimeUnit.HOURS).setConstraints(constraints()).build(),
                )
                p.edit().putBoolean("scheduled", true).apply()
            } else if (p.getBoolean("scheduled", false)) {
                val wm = WorkManager.getInstance(c)
                wm.cancelUniqueWork(WORK_DAILY)
                wm.cancelUniqueWork(WORK_NOW)
                p.edit().remove("scheduled").apply()
            }
        } catch (t: Throwable) {
            on = false
            _granted.value = false
            Log.d(TAG, "lifecycle off: ${t.message}")
        }
    }

    /** The person tapped Allow (true) or No thanks / Turn off (false). Turning off deletes everything kept on the phone. */
    fun setConsent(allowed: Boolean) {
        val c = appCtx ?: return
        if (!switchedOn && allowed) return
        prefs(c).edit().putString("consent", if (allowed) "granted" else "declined").putInt("consent_v", if (allowed) LifecycleGate.WORDING_VERSION else 0).apply()
        if (!allowed) wipeLocal(c)
        refresh()
        if (allowed) recorder()?.takeIf { it.snapshot().sessions == 0 }?.onSessionStart(System.currentTimeMillis())
    }

    /** Remote switch from `GET /api/config/features` -> `data.lifecycle`. Absent clears it (back to the build default). */
    fun storeRemote(c: Context, configBody: String?) {
        val v = LifecycleGate.parseRemote(configBody)
        val p = prefs(c)
        if (opt(p, "remote") == v) return // unchanged: no write, no recompute
        p.edit().apply { if (v == null) remove("remote") else putBoolean("remote", v) }.apply()
        if (c.applicationContext === appCtx) refresh()
    }

    /** Once per cold start. Returns days since the previous cold start (null: first ever, or feature off). */
    fun onSessionStart(): Long? {
        if (!on) return null
        val r = recorder() ?: return null
        val now = System.currentTimeMillis()
        val gap = r.onSessionStart(now)
        FeedbackPrompts.onSessionStart()
        if (r.heartbeatDue(now)) {
            // WorkManager's daily slot can be delayed for days by battery buckets; a cold start nudges one run.
            runCatching {
                WorkManager.getInstance(appCtx!!).enqueueUniqueWork(
                    WORK_NOW, ExistingWorkPolicy.KEEP, OneTimeWorkRequestBuilder<HeartbeatWorker>().setConstraints(constraints()).build(),
                )
            }
        }
        return gap
    }

    fun onScreen(route: String?) { if (on) recorder()?.onScreen(route) }

    /** A handled failure in [flow] (the same place that reports it to the failure reporter). Records the error code; may raise a question. */
    fun onFailure(flow: ErrorReportingService.UserFlow) {
        if (!on) return
        recorder()?.onError(ScribeAISignals.errorCode(flow))
        ScribeAISignals.triggerFor(flow)?.let { FeedbackPrompts.request(it) }
    }

    /** The result of a YouTube link ([reason] from VideoErrors.reasonOf, null = it worked). */
    fun onVideoResult(reason: String?) {
        if (!on || reason == null) return
        recorder()?.onError(ScribeAISignals.youtubeErrorCode(reason))
        if (ScribeAISignals.youtubeReasonAsksQuestion(reason)) FeedbackPrompts.request(ScribeAISignals.TRIGGER_YOUTUBE)
    }

    fun lastScreen(): String? = if (on) recorder()?.snapshot()?.lastScreen else null
    fun snapshot(): LifecycleState? = if (on) recorder()?.snapshot() else null

    /** The same random id the heartbeat uses, or null while the feature is off. Also becomes the feedback sig_id. */
    fun installId(): String? = if (on) recorder()?.installId() else null

    /** Debug/adb override. null = follow the remote value and the build default. */
    fun setOverride(c: Context, value: Boolean?) {
        prefs(c).edit().apply { if (value == null) remove("override") else putBoolean("override", value) }.apply()
        refresh()
    }

    /** Called by [HeartbeatWorker]. Blocking network; never throws. */
    internal fun runHeartbeat() {
        if (!on) return
        val c = appCtx ?: return
        val r = recorder() ?: return
        val now = System.currentTimeMillis()
        if (!r.heartbeatDue(now)) return
        val sender = LifecycleSender(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY, "heartbeat")
        if (!sender.configured) return
        when (sender.send(HeartbeatPayload.build(r.snapshot(), facts(c)))) {
            SendOutcome.SENT -> r.markHeartbeatSent(now)
            SendOutcome.RETRY_LATER, SendOutcome.DROP -> r.markHeartbeatFailed(now)
        }
    }

    private fun facts(c: Context): DeviceFacts {
        val info = try { c.packageManager.getPackageInfo(c.packageName, 0) } catch (e: PackageManager.NameNotFoundException) { null }
        val locale = Locale.getDefault()
        return DeviceFacts(
            appVersion = BuildConfig.VERSION_NAME, versionCode = BuildConfig.VERSION_CODE, osSdk = Build.VERSION.SDK_INT,
            model = Build.MODEL ?: "", country = locale.country.takeIf { it.length == 2 }, lang = locale.language.takeIf { it.length in 2..3 },
            installedDay = info?.firstInstallTime?.takeIf { it > 0 }?.let { epochDay(it) },
        )
    }

    private fun wipeLocal(c: Context) {
        recorder?.wipe() ?: LifecycleRecorder(FileLifecycleStore(stateFile(c))).wipe()
        FeedbackPrompts.wipe(c)
    }

    private fun recorder(): LifecycleRecorder? {
        recorder?.let { return it }
        val c = appCtx ?: return null
        return synchronized(this) { recorder ?: LifecycleRecorder(FileLifecycleStore(stateFile(c))).also { recorder = it } }
    }

    /** noBackupFilesDir: not part of Auto Backup, so a restore onto a new phone starts a new install id (one record per install). */
    internal fun stateFile(c: Context) = File(c.noBackupFilesDir, "lifecycle_v1.json")
    private fun constraints() = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).setRequiresBatteryNotLow(true).build()
    private fun prefs(c: Context) = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun opt(p: android.content.SharedPreferences, key: String): Boolean? = p.takeIf { it.contains(key) }?.getBoolean(key, false)
    private fun consentState(p: android.content.SharedPreferences) = when (p.getString("consent", null)) {
        "granted" -> ConsentState.GRANTED
        "declined" -> ConsentState.DECLINED
        else -> ConsentState.UNSET
    }
}

/** Runs [LifecycleReporter.runHeartbeat]. Always reports success: a failed heartbeat is retried by the recorder's own back-off, not by WorkManager. */
class HeartbeatWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        try { LifecycleReporter.runHeartbeat() } catch (_: Throwable) {}
        return Result.success()
    }
}
