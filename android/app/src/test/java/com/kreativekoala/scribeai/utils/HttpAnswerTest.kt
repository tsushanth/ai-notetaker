package com.kreativekoala.scribeai.utils

import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.ForwardingSource
import okio.buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors

/** An answer whose body arrives late (HTTP/1.1) must be read and closed away from the main thread. */
class HttpAnswerTest {

    private val bodyThreads = mutableListOf<String>()
    private var reads = 0
    private var closed = false

    /** Calls from a single "main" thread, against a fake server whose body records the threads that touch it. */
    private fun call(status: Int, body: String, failRead: Boolean = false, readBody: (Response) -> Boolean = { true }): Pair<Response, String?> {
        val source = object : ForwardingSource(Buffer().writeUtf8(body)) {
            override fun read(sink: Buffer, byteCount: Long): Long {
                bodyThreads += Thread.currentThread().name
                reads++
                if (failRead) throw IOException("connection lost")
                return super.read(sink, byteCount)
            }
            override fun close() {
                bodyThreads += Thread.currentThread().name
                closed = true
                super.close()
            }
        }.buffer()
        val server = Interceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(status).message("m")
                .body(object : ResponseBody() {
                    override fun contentType(): MediaType? = null
                    override fun contentLength(): Long = -1
                    override fun source(): BufferedSource = source
                }).build()
        }
        val client = OkHttpClient.Builder().addInterceptor(server).build()
        return Executors.newSingleThreadExecutor { Thread(it, MAIN) }.asCoroutineDispatcher().use { main ->
            runBlocking { withContext(main) { client.executeAndRead(Request.Builder().url("https://example.test/").build(), readBody) } }
        }
    }

    @Test
    fun theBodyIsReadAndClosedOffTheCallingThread() {
        val (response, body) = call(200, """{"data":{}}""")
        assertEquals(200, response.code)
        assertEquals("""{"data":{}}""", body)
        assertTrue(closed)
        assertTrue("$bodyThreads", bodyThreads.isNotEmpty() && bodyThreads.none { it.startsWith(MAIN) })
    }

    @Test
    fun aBodyNobodyNeedsIsClosedWithoutBeingRead() {
        val (response, body) = call(202, "x", failRead = true) { it.code == 429 }
        assertTrue(response.isSuccessful)
        assertNull(body)
        assertEquals(0, reads)
        assertTrue(closed)
        assertTrue("$bodyThreads", bodyThreads.none { it.startsWith(MAIN) })
    }

    @Test(expected = IOException::class)
    fun aConnectionLostWhileReadingStillReachesTheCaller() {
        call(200, "x", failRead = true)
    }

    /** The two places that did network work on the main thread. Neither can run on the JVM (Context, DataStore), so the source is checked. */
    @Test
    fun documentUploadAndTokenRefreshLeaveTheMainThread() {
        val upload = source("ui/screens/PDFUploadScreen.kt")
        assertFalse(upload.contains(".execute()"))
        assertFalse(upload.contains(".body?."))
        assertTrue(source("utils/AuthManager.kt").contains("suspend fun refreshToken(): String? = withContext(Dispatchers.IO + NonCancellable)"))
    }

    private fun source(name: String) = File("src/main/java/com/kreativekoala/scribeai/$name").readText()

    private companion object { const val MAIN = "fake-main" }
}
