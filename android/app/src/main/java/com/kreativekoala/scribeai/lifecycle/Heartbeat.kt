package com.kreativekoala.scribeai.lifecycle

import com.google.gson.JsonObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.time.Instant
import java.time.ZoneOffset

/** Device facts attached to the heartbeat. Country is the phone's locale region, not a location. */
data class DeviceFacts(
    val appVersion: String,
    val versionCode: Int,
    val osSdk: Int,
    val model: String,
    val country: String?,
    val lang: String?,
    /** UTC epoch day of PackageInfo.firstInstallTime, or null. Day precision only. */
    val installedDay: Long?,
)

object HeartbeatPayload {
    const val APP = "scribeai"

    /** How the person came to send: told by a one-time notice (outside the EEA, UK and Switzerland) or tapped Allow. The server keeps it to tell cohorts apart. */
    const val BASIS_NOTICE = "notice_only"
    const val BASIS_OPT_IN = "opt_in"

    /** The exact set of keys that may be sent. A unit test pins it; the privacy text and Play Data safety answers list the same fields. */
    val KEYS = setOf("app", "iid", "ver", "vc", "os", "model", "sessions", "basis", "country", "lang", "installed_day", "last_screen", "last_error")

    /** The body of POST {base}/v1/heartbeat. Short keys, fixed vocabulary, under 400 bytes. */
    fun build(state: LifecycleState, facts: DeviceFacts, basis: String = BASIS_NOTICE): String {
        val o = JsonObject()
        o.addProperty("app", APP); o.addProperty("iid", state.installId)
        o.addProperty("ver", facts.appVersion); o.addProperty("vc", facts.versionCode); o.addProperty("os", facts.osSdk)
        o.addProperty("model", facts.model.take(48)); o.addProperty("sessions", state.sessions); o.addProperty("basis", basis)
        facts.country?.takeIf { it.length == 2 }?.let { o.addProperty("country", it.uppercase()) }
        facts.lang?.takeIf { it.length in 2..3 }?.let { o.addProperty("lang", it.lowercase()) }
        facts.installedDay?.let { o.addProperty("installed_day", Instant.ofEpochSecond(it * 86_400L).atZone(ZoneOffset.UTC).toLocalDate().toString()) }
        state.lastScreen?.let { o.addProperty("last_screen", it) }
        state.lastError?.let { o.addProperty("last_error", it) }
        return o.toString()
    }
}

data class HttpResponse(val code: Int)

/** One HTTP POST. Implementations throw [IOException] on network failure. */
fun interface HttpClient {
    @Throws(IOException::class)
    fun post(url: String, headers: Map<String, String>, body: ByteArray, connectTimeoutMs: Int, readTimeoutMs: Int): HttpResponse
}

/** Plain `HttpURLConnection`, no redirects, no cache: the same approach as [com.kreativekoala.scribeai.FailureReporter]. */
object UrlConnectionHttpClient : HttpClient {
    override fun post(url: String, headers: Map<String, String>, body: ByteArray, connectTimeoutMs: Int, readTimeoutMs: Int): HttpResponse {
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = connectTimeoutMs
            conn.readTimeout = readTimeoutMs
            conn.instanceFollowRedirects = false
            conn.useCaches = false
            conn.doOutput = true
            conn.setFixedLengthStreamingMode(body.size)
            for ((k, v) in headers) conn.setRequestProperty(k, v)
            conn.outputStream.use { it.write(body) }
            val code = conn.responseCode
            try {
                (if (code >= 400) conn.errorStream else conn.inputStream)?.use { s -> val buf = ByteArray(1024); while (s.read(buf) >= 0) { /* drain */ } }
            } catch (_: IOException) {
            }
            return HttpResponse(code)
        } finally {
            conn.disconnect()
        }
    }
}

/** DELETED: HTTP 410, the server says this install id was deleted; the caller switches capture off on the device. */
enum class SendOutcome { SENT, RETRY_LATER, DROP, DELETED }

/**
 * POSTs one JSON body to {baseUrl}/v1/<path> with X-Report-Key. Never throws. 2xx = sent. Network errors, 408, 429 and 5xx =
 * try again later (after the caller's back-off, so a down server never becomes a request loop). Anything else (other 4xx,
 * for example a rejected key or an app that is not registered yet) = DROP for feedback items; heartbeats treat DROP like a retry.
 */
class LifecycleSender(
    baseUrl: String,
    private val appKey: String,
    private val path: String,
    private val client: HttpClient = UrlConnectionHttpClient,
) {
    private val url: String? = validUrl(baseUrl, path)

    val configured: Boolean get() = url != null && appKey.isNotBlank()

    fun send(body: String): SendOutcome {
        val u = url ?: return SendOutcome.RETRY_LATER
        if (appKey.isBlank()) return SendOutcome.RETRY_LATER
        val bytes = (if (path == "delete") body else withExtras(body)).toByteArray(Charsets.UTF_8)
        if (bytes.size > MAX_BODY_BYTES) return SendOutcome.DROP
        return try {
            val r = client.post(u, mapOf("Content-Type" to "application/json; charset=utf-8", "X-Report-Key" to appKey), bytes, 8_000, 8_000)
            when (r.code) {
                in 200..299 -> SendOutcome.SENT
                408, 429, in 500..599 -> SendOutcome.RETRY_LATER
                410 -> SendOutcome.DELETED
                else -> SendOutcome.DROP
            }
        } catch (e: IOException) {
            SendOutcome.RETRY_LATER
        } catch (e: RuntimeException) {
            SendOutcome.RETRY_LATER
        }
    }

    companion object {
        const val MAX_BODY_BYTES = 4096

        /**
         * Top-level keys added to every heartbeat and signal body: RatingKit DeviceTags (device_model, sdk_int, installer,
         * is_test_lab, app_version_code, prtest, robot_suspect, robot_reason), so robots and test phones can be left out
         * (owner 2026-12-25). Set once in Application.onCreate; runs on the sending thread; never overrides a body key.
         */
        @Volatile var extras: (() -> Map<String, Any?>)? = null

        fun withExtras(body: String): String {
            val e = try { extras?.invoke() } catch (_: Throwable) { null }
            if (e.isNullOrEmpty()) return body
            return try {
                val o = org.json.JSONObject(body)
                for ((k, v) in e) if (!o.has(k)) o.put(k, v ?: org.json.JSONObject.NULL)
                o.toString()
            } catch (_: Throwable) { body }
        }

        /** https only (http for localhost tests). */
        fun validUrl(base: String, path: String): String? {
            val b = base.trim().trimEnd('/')
            if (b.isEmpty()) return null
            val uri = try { URI(b) } catch (e: Exception) { return null }
            val host = uri.host ?: return null
            val local = host == "localhost" || host == "127.0.0.1"
            if (uri.scheme != "https" && !(uri.scheme == "http" && local)) return null
            return "$b/v1/$path"
        }
    }
}
