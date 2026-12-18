package com.kreativekoala.scribeai.utils

import androidx.annotation.StringRes
import com.google.gson.JsonParser
import com.kreativekoala.scribeai.R
import java.io.IOException
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.UnknownHostException
import javax.net.ssl.SSLException

/**
 * Why a YouTube link did not become a note. [serverMessage] is the server's own explanation and is shown as it is
 * (it is written for users, in English); when there is none, [textRes] says what happened.
 */
data class VideoFailure(
    /** The server's error code, or a short app code. Used for analytics, never shown. */
    val code: String,
    val status: Int? = null,
    val serverMessage: String? = null,
    @StringRes val textRes: Int = 0,
    val textArg: Int? = null,
    /** From the server's 429 `details`: which allowance ran out (for example "upload"), its size and when room opens. Measurement only. */
    val scope: String? = null,
    val limit: Int? = null,
    val retryAfterSec: Int? = null,
) {
    /** A short, fixed set of words for why this failed (see [VideoErrors.reasonOf]). Used for analytics, never shown. */
    val reason: String get() = VideoErrors.reasonOf(code, status)

    /** A usage allowance (daily, monthly, address or global) is what stopped this request. */
    val isCap: Boolean get() = VideoErrors.isCapReason(reason)

    /** This link can never work (no captions, too long to transcribe, private or missing): asking again gets the same answer. */
    val isPermanentForLink: Boolean get() = reason in setOf("no_captions_too_long", "no_captions", "no_transcript", "video_unavailable")

    /** Not a failure: the server is still writing the transcript and will save the note itself. */
    val isPending: Boolean get() = code == VideoErrors.PENDING

    fun message(text: (Int, Array<Any>) -> String): String =
        serverMessage ?: text(textRes, textArg?.let { arrayOf<Any>(it) } ?: emptyArray())
}

object VideoErrors {
    const val PENDING = "TRANSCRIPT_PENDING"

    /**
     * Sent as "1" with a video request: this app shows "still writing" itself. Without it the server holds the request
     * open until the transcript is done, which it does for older releases.
     */
    const val ACCEPTS_PENDING_HEADER = "x-accepts-pending"

    /**
     * Short enum for why a link did not become a note, for the measurement events. Codes are the server's (transcriptError.js,
     * freeTierLimits.js, costGuard.js) or this app's own (see [fromResponse] and [fromException]). Anything unknown is "other".
     */
    fun reasonOf(code: String, status: Int?): String = when (code) {
        "NO_CAPTIONS_TOO_LONG" -> "no_captions_too_long"
        "NO_CAPTIONS_UNAVAILABLE" -> "no_captions"
        "NO_TRANSCRIPT", "NO_SPEECH" -> "no_transcript"
        "VIDEO_UNAVAILABLE" -> "video_unavailable"
        "DAILY_LIMIT_REACHED" -> "daily_cap"
        "GENERATE_LIMIT_REACHED" -> "generate_cap"
        "MONTHLY_LIMIT_REACHED", "GLOBAL_DAILY_BUDGET_REACHED", "ADDRESS_LIMIT_REACHED" -> "other_cap"
        "TEMPORARILY_PAUSED", "BUDGET_UNAVAILABLE" -> "paused"
        PENDING -> "pending"
        "TRANSCRIPT_FAILED", "TRANSCRIPT_SERVICE_ERROR" -> "transcript_error"
        "bad_link" -> "bad_link"
        "unauthorized", "invalid_token" -> "session"
        "refused_in_app" -> "refused_in_app"
        "timeout" -> "timeout"
        "no_connection" -> "no_connection"
        "ssl" -> "ssl"
        "network" -> "network"
        "app_error" -> "app_error"
        else -> when {
            status == 429 -> "rate_limit"
            status != null && status >= 500 -> "server_error"
            else -> "other"
        }
    }

    /** The reasons that mean an allowance ran out (the person can only wait; the general rate limit, "rate_limit", is not one of these). */
    fun isCapReason(reason: String): Boolean = reason in setOf("daily_cap", "generate_cap", "other_cap")

    /** An unsuccessful answer from POST /api/uploads/video-url. */
    fun fromResponse(status: Int, body: String?): VideoFailure {
        val serverCode = try {
            JsonParser.parseString(body ?: "").asJsonObject.get("code")?.asString?.takeIf { it.isNotBlank() }
        } catch (e: Exception) {
            null
        }
        // Same rules as for limit messages: short, and never one that pushes an upgrade.
        val serverText = FreeTierErrors.dailyLimitMessage(body) { "" }.ifEmpty { null }
        val code = serverCode ?: "http_$status"
        val details = try {
            JsonParser.parseString(body ?: "").asJsonObject.getAsJsonObject("details")
        } catch (e: Exception) {
            null
        }
        val scope = details?.get("scope")?.takeIf { it.isJsonPrimitive }?.asString?.take(40)
        val limit = details?.get("limit")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt
        val retryAfter = details?.get("retryAfterSeconds")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt
        val failure = classify(status, serverCode, serverText, code)
        return if (scope == null && limit == null && retryAfter == null) failure
        else failure.copy(scope = scope, limit = limit, retryAfterSec = retryAfter)
    }

    private fun classify(status: Int, serverCode: String?, serverText: String?, code: String): VideoFailure {
        return when {
            status == 401 -> VideoFailure("unauthorized", status, textRes = R.string.error_session_expired)
            // A 400 without a code is the link check; its text ("Validation error") tells the user nothing.
            status == 400 && serverCode == null ->
                VideoFailure("bad_link", status, textRes = R.string.error_youtube_link)
            serverText != null -> VideoFailure(code, status, serverMessage = serverText)
            status == 429 -> VideoFailure(code, status, textRes = R.string.error_daily_limit)
            else -> VideoFailure(code, status, textRes = R.string.error_video_process_code, textArg = status)
        }
    }

    /** The request got no answer. */
    fun fromException(e: Throwable): VideoFailure = when (e) {
        is InterruptedIOException -> VideoFailure("timeout", textRes = R.string.error_network_timeout)
        is UnknownHostException, is ConnectException ->
            VideoFailure("no_connection", textRes = R.string.error_network_no_connection)
        is SSLException -> VideoFailure("ssl", textRes = R.string.error_network_ssl)
        is IOException -> VideoFailure("network", textRes = R.string.error_network_generic)
        else -> VideoFailure("app_error", textRes = R.string.error_video_process)
    }
}
