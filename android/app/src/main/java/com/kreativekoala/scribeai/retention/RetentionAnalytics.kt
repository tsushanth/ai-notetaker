package com.kreativekoala.scribeai.retention

import com.kreativekoala.scribeai.utils.AnalyticsService

/**
 * One way for every retention feature to report what happened, through the existing analytics path
 * (AnalyticsService -> POST /api/analytics/batch -> analytics_events table -> /admin).
 *
 * Naming: the event is `rt_<feature>_<step>`, all lowercase letters, digits and underscores.
 *   feature: follow, library, queue, share, digest, notification ...   step: added, opened, saved, sent, clicked ...
 *   e.g. rt_follow_added, rt_digest_sent, rt_library_opened, rt_queue_saved, rt_share_clicked.
 *
 * Properties on every event: `feature`, `step`, and, for steps that can succeed or fail, `ok` (true/false).
 * A failed step also carries `error`: a short machine code (a-z, 0-9, _ . : -, max 64 chars). Never put a URL, a title,
 * an email, a note text or any other user content in `error` or `extra`.
 *
 * Which steps carry `ok`: the ones that do work that can fail (a follow request, a save, a share, a send). Pure
 * "it happened" steps (opened, clicked, shown) leave `ok` out. The admin success rate and the failure alert count only events
 * that carry `ok`, so a click is never a failure.
 *
 * Start / success / failure the same way for every feature:
 *   trackFeature("follow", "add_started")                       // informational, no ok
 *   trackFeature("follow", "added", ok = true)                  // success
 *   trackFeature("follow", "added", ok = false, error = "http_500")   // failure, same event name, ok=false
 */
fun trackFeature(
    feature: String,
    step: String,
    ok: Boolean? = null,
    error: String? = null,
    extra: Map<String, Any>? = null,
) = RetentionAnalytics.track(feature, step, ok, error, extra)

object RetentionAnalytics {
    const val PREFIX = "rt_"
    private const val MAX_CODE = 64

    /** Where events go. Replaced in unit tests; the default is the app's analytics service. */
    internal var sink: (String, Map<String, Any>) -> Unit = { name, props -> AnalyticsService.trackEvent(name, props) }

    /** Pure: `rt_<feature>_<step>`. */
    fun eventName(feature: String, step: String): String = "$PREFIX${ident(feature)}_${ident(step)}"

    /** Pure: the properties sent with the event. */
    fun properties(feature: String, step: String, ok: Boolean?, error: String?, extra: Map<String, Any>?): Map<String, Any> =
        buildMap {
            // extra first so it can never overwrite the fixed keys
            extra?.forEach { (k, v) -> if (k !in FIXED) put(k, v) }
            put("feature", ident(feature))
            put("step", ident(step))
            if (ok != null) {
                put("ok", ok)
                if (!ok) put("error", code(error ?: "unknown").ifEmpty { "unknown" })
            }
        }

    /** A short, safe code for an exception: its class name, lower case. Never its message. */
    fun reason(t: Throwable): String = code(t.javaClass.simpleName.ifEmpty { "exception" })

    internal fun track(feature: String, step: String, ok: Boolean?, error: String?, extra: Map<String, Any>?) {
        try {
            sink(eventName(feature, step), properties(feature, step, ok, error, extra))
        } catch (e: Exception) {
            // measuring must never break a feature
        }
    }

    private val FIXED = setOf("feature", "step", "ok", "error")

    /** Feature and step names: lower-case letters, digits and underscores only. */
    internal fun ident(s: String): String =
        s.trim().lowercase().map { c -> if (c in 'a'..'z' || c in '0'..'9' || c == '_') c else '_' }.joinToString("").take(MAX_CODE)

    internal fun code(s: String): String =
        s.trim().lowercase().map { c -> if (c in 'a'..'z' || c in '0'..'9' || c == '_' || c == '.' || c == ':' || c == '-') c else '_' }
            .joinToString("").take(MAX_CODE)
}
