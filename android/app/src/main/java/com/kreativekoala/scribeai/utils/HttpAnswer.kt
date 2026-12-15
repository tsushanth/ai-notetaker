package com.kreativekoala.scribeai.utils

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/**
 * Sends [request], reads the answer's body (only if [readBody] says so) and closes it, all on Dispatchers.IO.
 * `execute()` returns before the body has arrived: over HTTP/1.1 reading it is network work, which Android refuses on the
 * main thread (NetworkOnMainThreadException). The returned response is closed: use only its status and headers.
 */
internal suspend fun OkHttpClient.executeAndRead(
    request: Request,
    readBody: (Response) -> Boolean = { true }
): Pair<Response, String?> = withContext(Dispatchers.IO) {
    newCall(request).execute().use { it to if (readBody(it)) it.body?.string() else null }
}
