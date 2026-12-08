package com.kreativekoala.scribeai.retention

import android.content.Context
import com.google.gson.JsonParser
import com.kreativekoala.scribeai.BuildConfig
import com.kreativekoala.scribeai.data.api.RetrofitClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext

/**
 * The four retention features. Each one is OFF in code and stays off unless the server says true and that answer is
 * fresh (see [RetentionFlags]). The server key is the name used in GET /api/config/features.
 */
enum class RetentionFlag(val serverKey: String) {
    CHANNEL_FOLLOW("retention_channel_follow"),
    LIBRARY("retention_library"),
    SAVE_QUEUE("retention_save_queue"),
    SHARE_CARD("retention_share_card"),
}

/** What the last successful answer from the server said, and when it arrived (epoch ms). */
data class RetentionFlagSnapshot(val on: Set<RetentionFlag> = emptySet(), val fetchedAtMs: Long = 0L)

/**
 * Remote switches for the retention features. Read with [isEnabled] (anywhere) or [enabled] (Compose).
 *
 * Fail closed:
 *  - Every flag is off until a server answer says a literal JSON `true` for it.
 *  - The answer is only trusted for [MAX_AGE_MS] (24 h). If the app cannot reach the server for longer, or the phone's
 *    clock moved back before the answer was stored, every retention feature is off again.
 *  - A failed fetch never switches anything on, and never extends the life of an old answer.
 *
 * The answer is fetched with the existing feature-flag request (FeatureFlags.refresh hands the body to [record]); the app
 * also asks again when it comes to the front, at most every [REFRESH_INTERVAL_MS], so a kill switch reaches people who
 * leave the app open. Turning one on or off needs no app release: see docs/RETENTION-FOUNDATION.md.
 */
object RetentionFlags {
    const val MAX_AGE_MS = 24L * 60 * 60 * 1000
    const val REFRESH_INTERVAL_MS = 30L * 60 * 1000

    private const val PREFS = "retention_flags"
    private const val KEY_FETCHED_AT = "fetched_at"
    /** Debug builds only: lets a developer force a flag on or off. Ignored by release builds (see [resolve]). */
    private const val OVERRIDE_PREFS = "retention_flag_overrides"

    private val snapshot = MutableStateFlow(RetentionFlagSnapshot())
    private val overrides = MutableStateFlow<Map<RetentionFlag, Boolean>>(emptyMap())
    private val _enabled = MutableStateFlow<Set<RetentionFlag>>(emptySet())

    /** The flags that are on right now, for Compose. Re-evaluated whenever a server answer or an override arrives. */
    val enabled: StateFlow<Set<RetentionFlag>> = _enabled

    @Volatile private var lastAttemptMs: Long = System.currentTimeMillis()
    @Volatile var clock: () -> Long = { System.currentTimeMillis() }
        internal set

    // ---------------------------------------------------------------- pure rules (unit tested)

    /** Pure: only a literal JSON true switches a flag on. A broken or missing body gives an empty set. */
    fun parse(body: String?): Set<RetentionFlag> {
        val data = try {
            JsonParser.parseString(body ?: "").asJsonObject.getAsJsonObject("data")
        } catch (e: Exception) {
            null
        } ?: return emptySet()
        return RetentionFlag.values().filter { f ->
            val el = data.get(f.serverKey)
            el != null && el.isJsonPrimitive && el.asJsonPrimitive.isBoolean && el.asBoolean
        }.toSet()
    }

    /** Pure: the flags to trust at [nowMs]. An answer that is missing, older than [MAX_AGE_MS] or from the future counts as off. */
    fun fresh(s: RetentionFlagSnapshot, nowMs: Long): Set<RetentionFlag> {
        if (s.fetchedAtMs <= 0L || s.fetchedAtMs > nowMs) return emptySet()
        if (nowMs - s.fetchedAtMs > MAX_AGE_MS) return emptySet()
        return s.on
    }

    /** Pure: server answer first, then developer overrides, which only count when [allowOverrides] (debug builds). */
    fun resolve(s: RetentionFlagSnapshot, nowMs: Long, overrides: Map<RetentionFlag, Boolean>, allowOverrides: Boolean): Set<RetentionFlag> {
        val base = fresh(s, nowMs).toMutableSet()
        if (allowOverrides) for ((f, v) in overrides) if (v) base.add(f) else base.remove(f)
        return base
    }

    // ---------------------------------------------------------------- reading

    fun isEnabled(flag: RetentionFlag): Boolean = current().contains(flag)

    /** Flags that are on now, including a freshness check at call time (the [enabled] flow only refreshes on changes). */
    fun current(): Set<RetentionFlag> = resolve(snapshot.value, clock(), overrides.value, BuildConfig.DEBUG)

    // ---------------------------------------------------------------- loading and refreshing

    /** Load the last stored answer (call once at startup). Stale answers load as off. */
    fun load(context: Context) {
        try {
            val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val on = RetentionFlag.values().filter { p.getBoolean("on_${it.serverKey}", false) }.toSet()
            snapshot.value = RetentionFlagSnapshot(on, p.getLong(KEY_FETCHED_AT, 0L))
            if (BuildConfig.DEBUG) loadOverrides(context)
            publish()
        } catch (e: Exception) {
            snapshot.value = RetentionFlagSnapshot()
            publish()
        }
    }

    /**
     * Called by FeatureFlags.refresh after a successful answer from /api/config/features. Never throws.
     * An answer without retention keys (an older server) simply switches everything off.
     */
    fun record(context: Context, body: String?) {
        try {
            val now = clock()
            val on = parse(body)
            lastAttemptMs = now
            snapshot.value = RetentionFlagSnapshot(on, now)
            val e = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong(KEY_FETCHED_AT, now)
            RetentionFlag.values().forEach { e.putBoolean("on_${it.serverKey}", it in on) }
            e.apply()
            publish()
            NotificationBudget.registerChannels(context)
        } catch (e: Exception) {
            // keep what we had; it ages out by itself
        }
    }

    /** Ask the server again if the last answer is older than [REFRESH_INTERVAL_MS]. Call when the app comes to the front. */
    suspend fun refreshIfDue(context: Context) = withContext(Dispatchers.IO) {
        val now = clock()
        if (now - lastAttemptMs < REFRESH_INTERVAL_MS && now >= lastAttemptMs) return@withContext
        lastAttemptMs = now
        try {
            val response = RetrofitClient.apiService.getFeatureFlags()
            if (!response.isSuccessful) return@withContext
            record(context, response.body()?.string())
        } catch (e: Exception) {
            // fail closed: nothing changes, the old answer keeps aging
        }
    }

    private fun publish() {
        _enabled.value = current()
    }

    private fun loadOverrides(context: Context) {
        val p = context.getSharedPreferences(OVERRIDE_PREFS, Context.MODE_PRIVATE)
        overrides.value = RetentionFlag.values().filter { p.contains(it.serverKey) }.associateWith { p.getBoolean(it.serverKey, false) }
    }

    /** Unit tests only. */
    internal fun setForTest(on: Set<RetentionFlag>, fetchedAtMs: Long = clock()) {
        snapshot.value = RetentionFlagSnapshot(on, fetchedAtMs)
        publish()
    }
}
