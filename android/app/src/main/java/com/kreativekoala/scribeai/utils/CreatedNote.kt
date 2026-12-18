package com.kreativekoala.scribeai.utils

import com.google.gson.JsonParser

/** Reads the id of the note the server just made, so "View Note" can open that note. */
object CreatedNote {
    /** A usable id, or null. org.json's optString gives "" for a missing value and "null" for a JSON null. */
    fun usableId(raw: String?): String? = raw?.trim()?.takeIf { it.isNotEmpty() && it != "null" }

    /** The id in a POST /api/uploads/video-url answer: {"data": {"note": {"id": ...}}}. Null when it is not there. */
    fun idFromVideoResponse(body: String?): String? = try {
        usableId(
            JsonParser.parseString(body.orEmpty()).asJsonObject
                .getAsJsonObject("data").getAsJsonObject("note").get("id").asString
        )
    } catch (_: Exception) {
        null
    }
}
