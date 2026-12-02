package com.kreativekoala.scribeai.utils

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * A YouTube link that is waiting to be summarized: shared from the YouTube app, or taken from the clipboard on
 * the Home front door. The YouTube screen picks it up and starts the summary.
 *
 * It is also written to SharedPreferences so a link shared by someone who is not signed in yet (new install:
 * onboarding, sign-up, maybe an email confirmation that restarts the app) survives until they reach the app.
 * A link older than [MAX_AGE_MS] is dropped. Only the link and where it came from are stored.
 */
object IncomingYouTubeLink {

    const val SOURCE_SHARE = "share_target"
    const val SOURCE_CLIPBOARD = "clipboard_detected"
    const val SOURCE_PASTE_BUTTON = "front_door_paste"
    const val SOURCE_MANUAL = "manual"

    data class Pending(val url: String, val source: String)

    private const val PREFS = "incoming_youtube_link"
    private const val KEY_URL = "url"
    private const val KEY_SOURCE = "source"
    private const val KEY_TIME = "time"
    private const val MAX_AGE_MS = 24L * 60 * 60 * 1000

    private val _pending = MutableStateFlow<Pending?>(null)
    val pending: StateFlow<Pending?> = _pending

    fun offer(context: Context, url: String, source: String, now: Long = System.currentTimeMillis()) {
        _pending.value = Pending(url, source)
        runCatching {
            context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString(KEY_URL, url).putString(KEY_SOURCE, source).putLong(KEY_TIME, now).apply()
        }
    }

    /** Takes the waiting link, if any, and forgets it. */
    fun consume(context: Context): Pending? {
        val p = _pending.value
        _pending.value = null
        runCatching {
            context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
        }
        return p
    }

    /** Call once at start-up: brings back a link saved before the process died. */
    fun restore(context: Context, now: Long = System.currentTimeMillis()) {
        if (_pending.value != null) return
        runCatching {
            val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val url = prefs.getString(KEY_URL, null) ?: return
            val source = prefs.getString(KEY_SOURCE, null) ?: SOURCE_SHARE
            val time = prefs.getLong(KEY_TIME, 0L)
            if (now - time > MAX_AGE_MS || YouTubeLink.find(url) == null) {
                prefs.edit().clear().apply()
            } else {
                _pending.value = Pending(url, source)
            }
        }
    }
}
