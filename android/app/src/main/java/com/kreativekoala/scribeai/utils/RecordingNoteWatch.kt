package com.kreativekoala.scribeai.utils

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import org.json.JSONObject
import okhttp3.Request
import java.util.concurrent.TimeUnit

/**
 * Background watch for a sent recording, the recording twin of [VideoNoteWatch]. Android freezes the app about a minute after it
 * leaves the screen, so the screen's own transcription request (up to 5 minutes) cannot post "Your notes are ready" reliably. Once
 * the audio is uploaded, this WorkManager job reads the recording (GET /api/recordings/{id}, read-only, never starts a second
 * transcription) about once a minute until the server marks it completed with a note, then posts the notice through
 * [NotesReady.notifyWhenAway] (which skips it when the app is on screen). It stops on "failed", on 401/403/404, or after
 * [MAX_ATTEMPTS]. When the screen itself gets the note while the app is in the background it hands the note id over
 * ([startWithNote]), so the notice comes from this job rather than from a process that may be frozen mid-summary.
 */
object RecordingNoteWatch {
    const val MAX_ATTEMPTS = 30
    const val KEY_RECORDING_ID = "recording_id"
    const val KEY_NOTE_ID = "note_id"
    const val KEY_TITLE = "title"
    private const val BASE_URL = "https://ai-notetaker-backend.fly.dev"

    enum class Next { NOTIFY, RETRY, STOP }

    /** Pure rule, unit tested: what to do with one read of the recording. */
    fun next(httpCode: Int, status: String?, noteId: String?, attempt: Int): Next {
        val more = attempt + 1 < MAX_ATTEMPTS
        return when {
            httpCode in 200..299 && status == "completed" && !noteId.isNullOrBlank() -> Next.NOTIFY
            httpCode in 200..299 && status == "failed" -> Next.STOP
            httpCode in 200..299 -> if (more) Next.RETRY else Next.STOP // uploaded / processing
            httpCode >= 500 -> if (more) Next.RETRY else Next.STOP
            else -> Next.STOP // 401, 403, 404: not ours, or gone
        }
    }

    /** Status and note id from a GET /api/recordings/{id} answer ({"data": {"status": ..., "note_id": ...}}). */
    fun parse(body: String?): Pair<String?, String?> = try {
        val d = JSONObject(body.orEmpty()).getJSONObject("data")
        fun s(k: String) = d.optString(k, "").takeIf { it.isNotBlank() && it != "null" }
        s("status") to s("note_id")
    } catch (_: Exception) {
        null to null
    }

    /** After the upload: watch the recording from a minute on. */
    fun start(c: Context, recordingId: String, title: String) =
        enqueue(c, recordingId, workDataOf(KEY_RECORDING_ID to recordingId, KEY_TITLE to title), delaySec = 60)

    /** The screen already has the note but the app is off screen: post from this job now. */
    fun startWithNote(c: Context, recordingId: String, noteId: String, title: String) =
        enqueue(c, recordingId, workDataOf(KEY_RECORDING_ID to recordingId, KEY_NOTE_ID to noteId, KEY_TITLE to title), delaySec = 0)

    fun cancel(c: Context, recordingId: String) {
        try { WorkManager.getInstance(c.applicationContext).cancelUniqueWork(workName(recordingId)) } catch (_: Throwable) { }
    }

    private fun enqueue(c: Context, recordingId: String, data: androidx.work.Data, delaySec: Long) {
        try {
            val req = OneTimeWorkRequestBuilder<RecordingNoteWorker>()
                .setInputData(data)
                .setInitialDelay(delaySec, TimeUnit.SECONDS)
                .setBackoffCriteria(BackoffPolicy.LINEAR, 60, TimeUnit.SECONDS)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(c.applicationContext)
                .enqueueUniqueWork(workName(recordingId), ExistingWorkPolicy.REPLACE, req)
        } catch (_: Throwable) { }
    }

    private fun workName(recordingId: String) = "recording_note:$recordingId"

    /** True the first time for a note: the polling run and the screen's hand-over never both post for one note. */
    @Synchronized
    fun claim(c: Context, noteId: String): Boolean {
        val p = c.getSharedPreferences("recording_note_watch", Context.MODE_PRIVATE)
        val done = p.getString("posted", "").orEmpty().split(',').filter { it.isNotBlank() }
        if (noteId in done) return false
        p.edit().putString("posted", (done + noteId).takeLast(20).joinToString(",")).commit()
        return true
    }

    internal fun request(recordingId: String, token: String): Request = Request.Builder()
        .url("$BASE_URL/api/recordings/$recordingId")
        .get()
        .addHeader("Authorization", "Bearer ${token.removePrefix("Bearer ").trim()}")
        .build()
}

class RecordingNoteWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val recordingId = inputData.getString(RecordingNoteWatch.KEY_RECORDING_ID) ?: return Result.failure()
        val title = inputData.getString(RecordingNoteWatch.KEY_TITLE).orEmpty()
        val token = AuthManager.getInstance(applicationContext).getFreshToken() ?: return Result.failure() // signed out: stop
        inputData.getString(RecordingNoteWatch.KEY_NOTE_ID)?.takeIf { it.isNotBlank() }?.let { noteId ->
            if (RecordingNoteWatch.claim(applicationContext, noteId)) NotesReady.notifyWhenAway(applicationContext, token, noteId, title)
            return Result.success()
        }
        return try {
            VideoNoteWatch.client.newCall(RecordingNoteWatch.request(recordingId, token)).execute().use { resp ->
                val (status, noteId) = RecordingNoteWatch.parse(resp.body?.string())
                when (RecordingNoteWatch.next(resp.code, status, noteId, runAttemptCount)) {
                    RecordingNoteWatch.Next.NOTIFY -> {
                        if (RecordingNoteWatch.claim(applicationContext, noteId!!)) NotesReady.notifyWhenAway(applicationContext, token, noteId, title)
                        Result.success()
                    }
                    RecordingNoteWatch.Next.RETRY -> Result.retry()
                    RecordingNoteWatch.Next.STOP -> Result.failure()
                }
            }
        } catch (_: Exception) {
            if (runAttemptCount + 1 < RecordingNoteWatch.MAX_ATTEMPTS) Result.retry() else Result.failure()
        }
    }
}
