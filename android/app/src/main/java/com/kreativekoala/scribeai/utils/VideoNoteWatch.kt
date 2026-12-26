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
import com.kreativekoala.scribeai.FailureReporterInterceptor
import com.kreativekoala.scribeai.data.api.FreshTokenInterceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Background watch for a YouTube link being turned into a note. Android freezes an app's process about a minute after it leaves the
 * screen, so the screen's own request cannot post a notice reliably. This WorkManager job asks the server again from a minute on
 * (about once a minute, up to [MAX_ATTEMPTS] tries). While the transcript is being written the server answers 409 TRANSCRIPT_PENDING
 * (this app sends x-accepts-pending); when it is done, the same link returns the saved note (reused, no second charge). Then, if the
 * app is not on screen, it posts "Your notes are ready" (NotesReady). The screen cancels the watch when the person saw the result
 * on screen, or when the server refused the link.
 */
object VideoNoteWatch {
    const val MAX_ATTEMPTS = 30
    const val KEY_URL = "url"
    private const val BASE_URL = "https://ai-notetaker-backend.fly.dev"

    /** Pure rule, unit tested: what to do with one answer to the repeated request. */
    enum class Next { DONE, RETRY, STOP }

    fun next(httpCode: Int, pending: Boolean, attempt: Int): Next = when {
        httpCode in 200..299 -> Next.DONE
        pending && attempt + 1 < MAX_ATTEMPTS -> Next.RETRY
        httpCode >= 500 && attempt + 1 < MAX_ATTEMPTS -> Next.RETRY
        else -> Next.STOP
    }

    fun start(c: Context, url: String) {
        try {
            val req = OneTimeWorkRequestBuilder<VideoNoteWorker>()
                .setInputData(workDataOf(KEY_URL to url))
                .setInitialDelay(60, TimeUnit.SECONDS)
                .setBackoffCriteria(BackoffPolicy.LINEAR, 60, TimeUnit.SECONDS)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(c.applicationContext)
                .enqueueUniqueWork(workName(url), ExistingWorkPolicy.REPLACE, req)
        } catch (_: Throwable) { }
    }

    fun cancel(c: Context, url: String) {
        try { WorkManager.getInstance(c.applicationContext).cancelUniqueWork(workName(url)) } catch (_: Throwable) { }
    }

    private fun workName(url: String) = "video_note:" + url.hashCode()

    internal val client: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .addInterceptor(FailureReporterInterceptor())
            .addInterceptor(FreshTokenInterceptor())
            .connectTimeout(60, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .build()
    }

    internal fun request(url: String, token: String): Request = Request.Builder()
        .url("$BASE_URL/api/uploads/video-url")
        .post(JSONObject().put("url", url).toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
        .addHeader("Authorization", "Bearer ${token.removePrefix("Bearer ").trim()}")
        .addHeader(VideoErrors.ACCEPTS_PENDING_HEADER, "1")
        .build()

    /** The new note's title in a video-url answer ({"data": {"note": {"title": ...}}}), or "". */
    fun titleFromVideoResponse(body: String?): String = try {
        JSONObject(body.orEmpty()).getJSONObject("data").getJSONObject("note").optString("title", "").let { if (it == "null") "" else it }
    } catch (_: Exception) {
        ""
    }
}

class VideoNoteWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val url = inputData.getString(VideoNoteWatch.KEY_URL) ?: return Result.failure()
        val token = AuthManager.getInstance(applicationContext).getFreshToken() ?: return Result.failure() // signed out: stop
        return try {
            VideoNoteWatch.client.newCall(VideoNoteWatch.request(url, token)).execute().use { resp ->
                val body = resp.body?.string()
                val pending = !resp.isSuccessful && VideoErrors.fromResponse(resp.code, body).isPending
                when (VideoNoteWatch.next(resp.code, pending, runAttemptCount)) {
                    VideoNoteWatch.Next.DONE -> {
                        val noteId = CreatedNote.idFromVideoResponse(body)
                        if (noteId != null) NotesReady.notifyWhenAway(applicationContext, token, noteId, VideoNoteWatch.titleFromVideoResponse(body), video = true)
                        Result.success()
                    }
                    VideoNoteWatch.Next.RETRY -> Result.retry()
                    VideoNoteWatch.Next.STOP -> Result.failure()
                }
            }
        } catch (_: Exception) {
            if (runAttemptCount + 1 < VideoNoteWatch.MAX_ATTEMPTS) Result.retry() else Result.failure()
        }
    }
}
