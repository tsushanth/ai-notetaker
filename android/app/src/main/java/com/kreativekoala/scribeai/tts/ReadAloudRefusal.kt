package com.kreativekoala.scribeai.tts

import com.google.gson.JsonParser

/**
 * A Read Aloud request the server turned down on purpose (HTTP 422 with a `TTS_` code: the note has no text, is too
 * long, took too long, or the speech service is busy). Asking again at once cannot help, the server has already
 * counted it under its code, and its message says what happened, so the app shows that message instead of the
 * generic "please try again" and does not file a second, code-less report.
 */
object ReadAloudRefusal {
    private const val STATUS = 422
    private const val CODE_PREFIX = "TTS_"
    private const val MAX_MESSAGE_CHARS = 300

    /** The server's message for an explained refusal, or null when [status]/[errorBody] is anything else. Never throws. */
    fun messageFor(status: Int, errorBody: String?): String? {
        if (status != STATUS) return null
        val obj = try {
            JsonParser.parseString(errorBody ?: "").takeIf { it.isJsonObject }?.asJsonObject
        } catch (e: Exception) {
            null
        } ?: return null
        val code = obj.get("code")?.takeIf { it.isJsonPrimitive }?.asString ?: return null
        if (!code.startsWith(CODE_PREFIX)) return null
        return obj.get("error")?.takeIf { it.isJsonPrimitive }?.asString?.trim()
            ?.takeIf { it.isNotEmpty() && it.length <= MAX_MESSAGE_CHARS }
    }
}
