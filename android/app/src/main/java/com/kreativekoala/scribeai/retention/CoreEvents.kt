package com.kreativekoala.scribeai.retention

import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/**
 * Names and properties of the core events the retention measurement relies on. Pure functions, so the exact shape is
 * unit tested; AnalyticsService sends them.
 *
 *  app_open          every time the app comes to the front (same moments as `session_start`).
 *                    days_since_install, days_since_last_open: whole calendar days on the phone's clock. days_since_last_open is -1 on
 *                    the first open ever. session_number.
 *  summary_started   a summary was requested (the tap). source_type, entry_source.
 *  summary_completed that request produced a note.
 *  summary_failed    that request failed. reason = a short code (the server's code, or no_connection, timeout, network ...), status = HTTP status when known.
 *  summary_pending   the server accepted the video and will finish it later (not a failure, not yet a success).
 * Every summary_started is followed by exactly one of summary_completed, summary_failed or summary_pending. A link the app
 * refuses on the phone before sending (refused_in_app) never started, so it has no summary_started and no end event.
 */
object CoreEvents {
    const val APP_OPEN = "app_open"
    const val SUMMARY_STARTED = "summary_started"
    const val SUMMARY_COMPLETED = "summary_completed"
    const val SUMMARY_FAILED = "summary_failed"
    const val SUMMARY_PENDING = "summary_pending"

    /** Whole calendar days from [fromMs] to [toMs] on the clock of [zone]. 0 = the same day. Never negative. */
    fun calendarDays(fromMs: Long, toMs: Long, zone: ZoneId = ZoneId.systemDefault()): Int {
        val a = Instant.ofEpochMilli(fromMs).atZone(zone).toLocalDate()
        val b = Instant.ofEpochMilli(toMs).atZone(zone).toLocalDate()
        return maxOf(0L, ChronoUnit.DAYS.between(a, b)).toInt()
    }

    fun appOpenProps(sessionNumber: Int, installMs: Long, lastOpenMs: Long, nowMs: Long, zone: ZoneId = ZoneId.systemDefault()): Map<String, Any> = mapOf(
        "days_since_install" to if (installMs > 0L) calendarDays(installMs, nowMs, zone) else 0,
        "days_since_last_open" to if (lastOpenMs > 0L) calendarDays(lastOpenMs, nowMs, zone) else -1,
        "session_number" to sessionNumber,
    )

    fun summaryStartedProps(sourceType: String, entry: String): Map<String, Any> =
        mapOf("source_type" to sourceType, "entry_source" to entry)

    fun summaryCompletedProps(sourceType: String, entry: String): Map<String, Any> =
        mapOf("source_type" to sourceType, "entry_source" to entry)

    fun summaryFailedProps(sourceType: String, entry: String, reason: String, status: Int?): Map<String, Any> = buildMap {
        put("source_type", sourceType)
        put("entry_source", entry)
        put("reason", RetentionAnalytics.code(reason).ifEmpty { "unknown" })
        status?.let { put("status", it) }
    }
}
