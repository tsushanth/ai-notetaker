package com.kreativekoala.scribeai.retention

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import androidx.annotation.StringRes
import androidx.core.app.NotificationManagerCompat
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.ScribeAIApplication
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime

/** Every notification the retention features may send comes from one of these. One notification channel each. */
enum class NotificationSource(
    val id: String,
    val channelId: String,
    /** The feature flag that must be on before this source may notify. */
    val flag: RetentionFlag,
    @StringRes val channelNameRes: Int,
    @StringRes val channelDescRes: Int,
) {
    FOLLOW("follow", "rt_follow", RetentionFlag.CHANNEL_FOLLOW, R.string.rt_channel_follow_name, R.string.rt_channel_follow_desc),
    DIGEST("digest", "rt_digest", RetentionFlag.SAVE_QUEUE, R.string.rt_channel_digest_name, R.string.rt_channel_digest_desc),
}

/** Why [NotificationBudget.tryAcquire] said no. [code] is what is stored in the `rt_notification_denied` event. */
enum class DenyReason(val code: String) {
    FLAG_OFF("flag_off"),
    MASTER_OFF("master_off"),
    SOURCE_OFF("source_off"),
    BACKED_OFF("backed_off"),
    NO_PERMISSION("no_permission"),
    CHANNEL_BLOCKED("channel_blocked"),
    QUIET_HOURS("quiet_hours"),
    DAILY_CAP("daily_cap"),
}

/** [granted] true means the caller may post exactly one notification now. [reason] is set when it is false. */
data class BudgetDecision(val granted: Boolean, val reason: DenyReason? = null)

/** Everything the rules need to remember. Kept on the device only. */
data class BudgetState(
    val masterOn: Boolean = true,
    val sourceOn: Map<String, Boolean> = emptyMap(),
    /** Notifications sent per source that the person has not opened since. */
    val ignoredStreak: Map<String, Int> = emptyMap(),
    /** Local date (yyyy-MM-dd) of the last grant and how many grants that date has had, across all sources. */
    val lastGrantDay: String? = null,
    val grantsToday: Int = 0,
) {
    fun isSourceOn(s: NotificationSource) = sourceOn[s.id] ?: true
    fun streak(s: NotificationSource) = ignoredStreak[s.id] ?: 0
}

/** What the phone and the server say right now. */
data class BudgetEnv(
    val flagOn: Boolean,
    /** Notifications allowed for the app (Android 13+ permission included). */
    val permissionGranted: Boolean,
    /** The person turned this source's channel off in the phone's settings. */
    val channelBlocked: Boolean,
    val nowLocal: LocalDateTime,
)

/** The rules, with no Android in them so they can be unit tested. */
object BudgetRules {
    /** One notification a day across ALL sources. */
    const val MAX_PER_DAY = 1
    /** After this many in a row that were not opened, the source stops until the person opens one. */
    const val BACKOFF_AFTER_IGNORED = 3
    val QUIET_START: LocalTime = LocalTime.of(21, 0)
    val QUIET_END: LocalTime = LocalTime.of(8, 0)

    /** 21:00 up to (not including) 08:00, device local time. */
    fun isQuiet(t: LocalTime): Boolean = !t.isBefore(QUIET_START) || t.isBefore(QUIET_END)

    fun dayKey(d: LocalDate): String = d.toString()

    /** Decide, and return the state after the decision (changed only when granted). */
    fun acquire(state: BudgetState, source: NotificationSource, env: BudgetEnv): Pair<BudgetDecision, BudgetState> {
        fun no(r: DenyReason) = BudgetDecision(false, r) to state
        if (!env.flagOn) return no(DenyReason.FLAG_OFF)
        if (!state.masterOn) return no(DenyReason.MASTER_OFF)
        if (!state.isSourceOn(source)) return no(DenyReason.SOURCE_OFF)
        if (state.streak(source) >= BACKOFF_AFTER_IGNORED) return no(DenyReason.BACKED_OFF)
        if (!env.permissionGranted) return no(DenyReason.NO_PERMISSION)
        if (env.channelBlocked) return no(DenyReason.CHANNEL_BLOCKED)
        if (isQuiet(env.nowLocal.toLocalTime())) return no(DenyReason.QUIET_HOURS)
        val today = dayKey(env.nowLocal.toLocalDate())
        val grantsToday = if (state.lastGrantDay == today) state.grantsToday else 0
        if (grantsToday >= MAX_PER_DAY) return no(DenyReason.DAILY_CAP)
        val next = state.copy(
            lastGrantDay = today,
            grantsToday = grantsToday + 1,
            ignoredStreak = state.ignoredStreak + (source.id to state.streak(source) + 1),
        )
        return BudgetDecision(true) to next
    }

    /** The caller got a grant but did not show the notification: give the slot and the streak count back. */
    fun release(state: BudgetState, source: NotificationSource, nowLocal: LocalDateTime): BudgetState {
        val sameDay = state.lastGrantDay == dayKey(nowLocal.toLocalDate())
        return state.copy(
            grantsToday = if (sameDay) maxOf(0, state.grantsToday - 1) else state.grantsToday,
            ignoredStreak = state.ignoredStreak + (source.id to maxOf(0, state.streak(source) - 1)),
        )
    }

    /** The person opened the app from one of this source's notifications: it may notify again. */
    fun opened(state: BudgetState, source: NotificationSource): BudgetState =
        state.copy(ignoredStreak = state.ignoredStreak + (source.id to 0))
}

/**
 * The one gate every retention notification must pass. Call [tryAcquire] right before you build a notification and post it
 * only when it is granted. Nothing else decides whether a retention notification may be shown.
 *
 * Rules (see [BudgetRules]): the feature flag is on, the master switch and the source switch (Settings > Notifications and
 * suggestions) are on, the source is not backed off after 3 unopened notifications in a row, the phone allows notifications
 * (Android 13+ permission) and the source's channel is not blocked, it is not between 21:00 and 08:00 on the phone's clock,
 * and no notification went out today from any source.
 *
 * The app never asks for the notification permission on its own; a feature asks in context with
 * [rememberNotificationPermissionRequest]. All state is stored on the device. Every acquire and every deny is an event
 * (`rt_notification_acquired`, `rt_notification_denied` with `reason`).
 */
object NotificationBudget {
    /** Put on the Intent behind a notification so the app knows which source was opened. */
    const val EXTRA_SOURCE = "rt_notification_source"

    private const val PREFS = "retention_notifications"
    private const val K_MASTER = "master_on"
    private const val K_LAST_DAY = "last_grant_day"
    private const val K_GRANTS = "grants_today"

    @Volatile internal var clock: () -> LocalDateTime = { LocalDateTime.now() }
    private val lock = Any()
    private val deniedLoggedToday = HashSet<String>()
    private var deniedLoggedDay: String? = null

    private fun context(): Context? = try { ScribeAIApplication.appContext } catch (e: UninitializedPropertyAccessException) { null }

    // ------------------------------------------------------------------ the gate

    fun tryAcquire(source: NotificationSource): BudgetDecision {
        val ctx = context() ?: return BudgetDecision(false, DenyReason.NO_PERMISSION)
        return tryAcquire(ctx, source)
    }

    fun tryAcquire(context: Context, source: NotificationSource): BudgetDecision = synchronized(lock) {
        val now = clock()
        val flagOn = RetentionFlags.isEnabled(source.flag)
        if (flagOn) ensureChannel(context, source)
        val env = BudgetEnv(flagOn, notificationsAllowed(context), channelBlocked(context, source), now)
        val (decision, next) = BudgetRules.acquire(load(context), source, env)
        if (decision.granted) {
            save(context, next)
            trackFeature("notification", "acquired", extra = mapOf("source" to source.id))
        } else {
            logDenied(source, decision.reason!!, now)
        }
        decision
    }

    /** You were granted but did not show the notification (a build error, nothing to say). Gives the slot back. */
    fun release(source: NotificationSource) {
        val ctx = context() ?: return
        synchronized(lock) { save(ctx, BudgetRules.release(load(ctx), source, clock())) }
    }

    /** The person opened the app from a notification of [source]. Resets the back-off for that source. */
    fun recordOpenedFromNotification(source: NotificationSource) {
        val ctx = context() ?: return
        synchronized(lock) { save(ctx, BudgetRules.opened(load(ctx), source)) }
        trackFeature("notification", "opened", extra = mapOf("source" to source.id))
    }

    /** Add the source to an Intent that a notification will open, so [onAppIntent] can tell. */
    fun markIntent(intent: Intent, source: NotificationSource): Intent = intent.putExtra(EXTRA_SOURCE, source.id)

    /** Called by MainActivity for every Intent it receives. Does nothing unless the Intent came from one of our notifications. */
    fun onAppIntent(intent: Intent?) {
        val id = intent?.getStringExtra(EXTRA_SOURCE) ?: return
        intent.removeExtra(EXTRA_SOURCE) // handled once, even if the same Intent is delivered again
        NotificationSource.values().firstOrNull { it.id == id }?.let { recordOpenedFromNotification(it) }
    }

    // ------------------------------------------------------------------ settings (Settings > Notifications and suggestions)

    fun isMasterEnabled(context: Context): Boolean = load(context).masterOn
    fun isSourceEnabled(context: Context, source: NotificationSource): Boolean = load(context).isSourceOn(source)

    fun setMasterEnabled(context: Context, on: Boolean) = synchronized(lock) {
        save(context, load(context).copy(masterOn = on))
        trackFeature("notification", "master_toggled", extra = mapOf("on" to on))
    }

    fun setSourceEnabled(context: Context, source: NotificationSource, on: Boolean) = synchronized(lock) {
        val s = load(context)
        save(context, s.copy(sourceOn = s.sourceOn + (source.id to on)))
        trackFeature("notification", "source_toggled", extra = mapOf("source" to source.id, "on" to on))
    }

    /** Sources whose feature flag is on: these are the rows Settings shows. */
    fun visibleSources(): List<NotificationSource> = NotificationSource.values().filter { RetentionFlags.isEnabled(it.flag) }

    // ------------------------------------------------------------------ channels

    /** Create the notification channels of the sources whose flag is on. Creates nothing while a flag is off. Nothing is sent. */
    fun registerChannels(context: Context) {
        NotificationSource.values().filter { RetentionFlags.isEnabled(it.flag) }.forEach { ensureChannel(context, it) }
    }

    private fun ensureChannel(context: Context, source: NotificationSource) {
        try {
            val nm = context.getSystemService(NotificationManager::class.java) ?: return
            if (nm.getNotificationChannel(source.channelId) != null) return
            val ch = NotificationChannel(source.channelId, context.getString(source.channelNameRes), NotificationManager.IMPORTANCE_DEFAULT)
            ch.description = context.getString(source.channelDescRes)
            nm.createNotificationChannel(ch)
        } catch (e: Exception) {
            // a missing channel only means the later post is dropped by the system
        }
    }

    // ------------------------------------------------------------------ phone state

    /** True when the app may post notifications at all (Android 13+ permission included). */
    fun notificationsAllowed(context: Context): Boolean =
        try { NotificationManagerCompat.from(context).areNotificationsEnabled() } catch (e: Exception) { false }

    private fun channelBlocked(context: Context, source: NotificationSource): Boolean = try {
        val ch = context.getSystemService(NotificationManager::class.java)?.getNotificationChannel(source.channelId)
        ch != null && ch.importance == NotificationManager.IMPORTANCE_NONE
    } catch (e: Exception) { false }

    // ------------------------------------------------------------------ storage

    private fun load(context: Context): BudgetState {
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val sources = NotificationSource.values()
        return BudgetState(
            masterOn = p.getBoolean(K_MASTER, true),
            sourceOn = sources.filter { p.contains("src_${it.id}") }.associate { it.id to p.getBoolean("src_${it.id}", true) },
            ignoredStreak = sources.associate { it.id to p.getInt("streak_${it.id}", 0) },
            lastGrantDay = p.getString(K_LAST_DAY, null),
            grantsToday = p.getInt(K_GRANTS, 0),
        )
    }

    private fun save(context: Context, s: BudgetState) {
        val e = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putBoolean(K_MASTER, s.masterOn).putString(K_LAST_DAY, s.lastGrantDay).putInt(K_GRANTS, s.grantsToday)
        NotificationSource.values().forEach {
            e.putBoolean("src_${it.id}", s.isSourceOn(it)).putInt("streak_${it.id}", s.streak(it))
        }
        e.apply()
    }

    /** One `rt_notification_denied` per source and reason per day: a worker that asks every minute must not flood the table. */
    private fun logDenied(source: NotificationSource, reason: DenyReason, now: LocalDateTime) {
        val day = BudgetRules.dayKey(now.toLocalDate())
        if (deniedLoggedDay != day) { deniedLoggedToday.clear(); deniedLoggedDay = day }
        if (!deniedLoggedToday.add("${source.id}|${reason.code}")) return
        trackFeature("notification", "denied", extra = mapOf("source" to source.id, "reason" to reason.code))
    }
}
