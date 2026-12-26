package com.kreativekoala.scribeai.utils

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import com.google.firebase.analytics.FirebaseAnalytics
import com.kreativekoala.scribeai.MainActivity
import com.kreativekoala.scribeai.R
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * "Your notes are ready" / "\"{title}\" has a transcript and summary. Tap to read." (owner-approved 2026-12-25), posted when a
 * recording's processing finishes while the app is not on screen. The tap opens that note.
 * Permission (Android 13+) is asked once, when the first recording stops.
 * Events (Firebase Analytics): notif_shown {kind}, notif_opened {kind}, notif_permission {result, source}. No titles or text.
 */
object NotesReady {
    const val KIND = "notes_ready"
    const val EXTRA_NOTE_ID = "com.kreativekoala.scribeai.OPEN_NOTE_ID"
    const val EXTRA_NOTIF_KIND = "com.kreativekoala.scribeai.NOTIF_KIND"
    private const val CHANNEL = "notes_ready"
    private const val PREFS = "notes_ready_notif"
    private const val KEY_ASKED = "permission_asked_at_first_stop"
    private const val KEY_ON = "notes_ready_on"

    private val _enabled = MutableStateFlow(true)
    /** The menu switch "Notes ready notice" (on by default). Off: no notice is posted. */
    val enabled: StateFlow<Boolean> = _enabled

    fun loadSwitch(c: Context) { _enabled.value = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ON, true) }

    fun setEnabled(c: Context, on: Boolean) {
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_ON, on).apply()
        _enabled.value = on
        log(c, "notif_setting", "kind" to KIND, "enabled" to if (on) "true" else "false")
    }

    private fun switchOn(c: Context): Boolean = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ON, true)

    private val _pendingNote = MutableStateFlow<String?>(null)
    /** A note a notification tap asked to open; AppNavigation opens it once signed in, then calls [consumed]. */
    val pendingNote: StateFlow<String?> = _pendingNote
    fun consumed() { _pendingNote.value = null }

    fun appInForeground(): Boolean = try {
        ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
    } catch (_: Throwable) {
        true
    }

    fun canPost(c: Context): Boolean =
        (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
            NotificationManagerCompat.from(c).areNotificationsEnabled()

    /** Pure rule, unit tested: only off screen, only with permission, only with a note to open. */
    fun shouldPost(appVisible: Boolean, permitted: Boolean, noteId: String?): Boolean =
        !appVisible && permitted && !noteId.isNullOrBlank()

    fun shouldAskPermission(c: Context): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            !c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ASKED, false)

    fun markAsked(c: Context) { c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_ASKED, true).apply() }

    fun permissionResult(c: Context, granted: Boolean, source: String = SOURCE_RECORDING) =
        log(c, "notif_permission", "result" to if (granted) "granted" else "denied", "source" to source)

    const val SOURCE_RECORDING = "first_recording_stop"
    const val SOURCE_YOUTUBE = "first_youtube_link"

    /**
     * Off screen when a note is done (a recording's processing, or a YouTube link's transcript): make the summary, as the notice
     * promises "a transcript and summary" (it is stored with the note, so opening it later shows it without another run), then
     * post the notice. Nothing when the app is on screen, the permission is missing, or the summary fails. Never throws.
     */
    suspend fun notifyWhenAway(c: Context, token: String, noteId: String, knownTitle: String, video: Boolean = false) {
        if (!switchOn(c) || !shouldPost(appInForeground(), canPost(c), noteId)) return
        try {
            val repo = com.kreativekoala.scribeai.data.repository.NoteRepository()
            val prefs = c.getSharedPreferences("scribe_prefs", Context.MODE_PRIVATE)
            val language = AiLanguage.preferred(c, prefs)
            val summary = repo.generateAIContent(token, noteId, "summary", com.kreativekoala.scribeai.data.models.AIOptions(length = "medium", language = language))
            if (summary.isFailure) return
            val title = knownTitle.trim().ifEmpty { repo.getNote(token, noteId).getOrNull()?.title.orEmpty() }
            if (title.isBlank()) return
            post(c, noteId, title, video)
        } catch (e: Exception) {
            android.util.Log.w("NotesReady", "notes-ready notice skipped: ${e.javaClass.simpleName}")
        }
    }

    fun post(c: Context, noteId: String, title: String, video: Boolean = false) {
        try {
            if (!switchOn(c) || !shouldPost(appInForeground(), canPost(c), noteId)) return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                c.getSystemService(NotificationManager::class.java)?.createNotificationChannel(
                    NotificationChannel(CHANNEL, c.getString(R.string.notif_notes_ready_title), NotificationManager.IMPORTANCE_DEFAULT)
                )
            }
            val req = 9100 + (noteId.hashCode() and 0x3FF)
            val open = PendingIntent.getActivity(
                c, req,
                Intent(c, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                    .putExtra(EXTRA_NOTE_ID, noteId)
                    .putExtra(EXTRA_NOTIF_KIND, KIND),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val n = NotificationCompat.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(c.getString(R.string.notif_notes_ready_title))
                .setContentText(c.getString(if (video) R.string.notif_video_ready_body else R.string.notif_notes_ready_body, title))
                .setAutoCancel(true)
                .setContentIntent(open)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .build()
            @Suppress("MissingPermission") // canPost checked above
            NotificationManagerCompat.from(c).notify(req, n)
            log(c, "notif_shown", "kind" to KIND)
        } catch (_: Throwable) { }
    }

    /** MainActivity (onCreate for a fresh launch, and onNewIntent): a tap on the notice opens the note and logs notif_opened. */
    fun onLaunchIntent(c: Context, intent: Intent?) {
        if (intent?.getStringExtra(EXTRA_NOTIF_KIND) != KIND) return
        val noteId = intent.getStringExtra(EXTRA_NOTE_ID)
        intent.removeExtra(EXTRA_NOTIF_KIND)
        intent.removeExtra(EXTRA_NOTE_ID)
        log(c, "notif_opened", "kind" to KIND)
        if (!noteId.isNullOrBlank()) _pendingNote.value = noteId
    }

    private fun log(c: Context, name: String, vararg params: Pair<String, String>) {
        try {
            val b = Bundle()
            params.forEach { (k, v) -> b.putString(k, v) }
            FirebaseAnalytics.getInstance(c.applicationContext).logEvent(name, b)
        } catch (_: Throwable) { }
    }
}
