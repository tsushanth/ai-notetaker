package com.kreativekoala.scribeai.utils

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** A stored login stays until the person signs out or the server says it is gone. */
class LoginSessionTest {

    private val minute = 60_000L
    private val timeLeft = mutableMapOf("expired" to 0L, "nearly" to 2 * minute, "good" to 50 * minute, "new" to 60 * minute, "other" to 60 * minute)
    private val sent = Collections.synchronizedList(mutableListOf<String>())
    private var saved: Login? = null
    private var saves = 0
    private var server: (String) -> Pair<Int, String?> = { 200 to RENEWED }

    private lateinit var session: LoginSession

    private fun start(accessToken: String, refreshToken: String? = "r1") = runBlocking {
        session = LoginSession({ timeLeft.getValue(it) }, { sent += it; server(it) }, { saved = session.current; saves++ })
        saved = Login(accessToken, refreshToken, "ann")
        session.restore(saved)
    }

    private fun assertStillSignedIn() {
        assertEquals("expired", session.accessToken.value)
        assertEquals("ann", session.userId.value)
        assertEquals("r1", saved?.refreshToken)
    }

    private fun assertSignedOut() {
        assertNull(session.accessToken.value)
        assertNull(session.userId.value)
        assertNull(saved)
    }

    @Test fun anExpiredTokenIsSignedInBeforeAnyAnswerAndThenRenewed() = runBlocking {
        start("expired")
        assertTrue(session.loaded.value)
        assertStillSignedIn()
        assertEquals("new", session.freshToken())
        assertEquals(listOf("r1"), sent)
        assertEquals("new", session.accessToken.value)
        assertEquals("r2", saved?.refreshToken)
        assertEquals("ann", saved?.userId)
    }

    @Test fun aGoodTokenIsNotRenewedUnlessTheServerRefusedIt() = runBlocking {
        start("good")
        assertEquals("good", session.freshToken())
        assertTrue(sent.isEmpty())
        assertEquals("new", session.freshToken(refused = "good"))
    }

    @Test fun aFailedRefreshKeepsTheLoginAndTheNextTryWorks() = runBlocking {
        val failures = listOf<(String) -> Pair<Int, String?>>(
            { 500 to """{"msg":"Simulated server error"}""" },
            { 429 to """{"code":429,"error_code":"over_request_rate_limit","msg":"Request rate limit reached"}""" },
            { throw SocketTimeoutException("timeout") },
            { throw UnknownHostException("offline") },
            { throw IOException("dropped") },
            { 200 to "<html>Wi-Fi sign-in</html>" },
        )
        for (failure in failures) {
            start("expired")
            server = failure
            assertNull(session.freshToken())
            assertStillSignedIn()
            server = { 200 to RENEWED }
            assertEquals("new", session.freshToken())
        }
    }

    @Test fun aTokenRenewedEarlyStillWorksWhenTheRefreshFails() = runBlocking {
        start("nearly")
        server = { throw IOException("offline") }
        assertEquals("nearly", session.freshToken())
    }

    @Test fun aRejectedRefreshTokenSignsOut() = runBlocking {
        start("expired")
        server = { 400 to """{"code":400,"error_code":"refresh_token_not_found","msg":"Invalid Refresh Token: Refresh Token Not Found"}""" }
        assertNull(session.freshToken())
        assertSignedOut()
    }

    @Test fun withoutARefreshTokenAnExpiredLoginIsOver() = runBlocking {
        start("expired", refreshToken = "")
        assertSignedOut()
        start("good", refreshToken = null)
        assertEquals("good", session.freshToken())
        timeLeft["good"] = 0
        assertNull(session.freshToken())
        assertSignedOut()
        assertTrue(sent.isEmpty())
    }

    @Test fun onlyAnswersAboutTheLoginEndIt() {
        fun gone(status: Int, body: String?) = readRefreshAnswer(status, body) is RefreshAnswer.LoginGone
        for (code in listOf("refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired", "user_banned", "validation_failed")) {
            assertTrue(code, gone(400, """{"code":400,"error_code":"$code","msg":"x"}"""))
        }
        assertTrue(gone(400, """{"error":"invalid_grant","error_description":"Invalid Refresh Token"}"""))
        assertFalse(gone(400, """{"code":400,"error_code":"bad_json","msg":"x"}"""))
        assertFalse(gone(400, "Bad Request"))
        assertFalse(gone(400, null))
        // What production answers when the app's own key is refused: every person would have been signed out.
        assertFalse(gone(401, """{"message":"Invalid API key","hint":"Double check your Supabase `anon` or `service_role` API key."}"""))
        assertFalse(gone(409, """{"code":409,"error_code":"conflict","msg":"Too many concurrent token refresh requests"}"""))
    }

    @Test fun parallelCallersShareOneRefresh() = runBlocking {
        for (works in listOf(true, false)) {
            start("expired")
            sent.clear()
            // Held back until every caller is waiting.
            server = { Thread.sleep(300); if (works) 200 to RENEWED else 500 to null }
            val tokens = List(8) { async(Dispatchers.Default) { session.freshToken() } }.awaitAll()
            assertEquals(listOf("r1"), sent)
            assertEquals(List(8) { if (works) "new" else null }, tokens)
            assertNotEquals(null, session.accessToken.value)
        }
    }

    /** Runs [during] while the server holds its answer to a refresh. */
    private fun duringARefresh(answer: Pair<Int, String?>, during: suspend () -> Unit): String? = runBlocking {
        val asked = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        start("expired")
        server = { asked.complete(Unit); release.await(5, TimeUnit.SECONDS); answer }
        val refresh = async(Dispatchers.Default) { session.freshToken() }
        asked.await()
        during()
        release.countDown()
        refresh.await()
    }

    @Test fun signingOutDoesNotWaitForARefreshAndIsNotUndoneByIt() {
        assertNull(duringARefresh(200 to RENEWED) {
            session.set(null)
            assertSignedOut()
        })
        assertSignedOut()
    }

    @Test fun aLateAnswerDoesNotTouchTheNextPersonsLogin() {
        for (answer in listOf(200 to RENEWED, 400 to """{"error_code":"refresh_token_not_found"}""")) {
            duringARefresh(answer) {
                session.set(null)
                session.set(Login("other", "r9", "bob"))
            }
            assertEquals("other", session.accessToken.value)
            assertEquals("bob", saved?.userId)
            assertEquals("r9", saved?.refreshToken)
        }
    }

    @Test fun closingTheScreenDoesNotLoseTheNewRefreshToken() = runBlocking {
        val asked = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        start("expired")
        server = { asked.complete(Unit); release.await(5, TimeUnit.SECONDS); 200 to RENEWED }
        val screen = launch(Dispatchers.Default) { session.freshToken() }
        asked.await()
        screen.cancel()
        release.countDown()
        screen.join()
        assertEquals("r2", saved?.refreshToken)
    }

    @Test fun theServerIsNotAskedOnTheCallingThread() = runBlocking {
        start("expired")
        val caller = Thread.currentThread()
        var asking: Thread? = null
        server = { asking = Thread.currentThread(); 200 to RENEWED }
        session.freshToken()
        assertNotEquals(caller, asking)
    }

    @Test fun aCallBeforeTheStoredLoginIsReadWaitsForIt() = runBlocking {
        session = LoginSession({ timeLeft.getValue(it) }, { 200 to RENEWED }, {})
        val token = async(Dispatchers.Default) { session.freshToken() }
        delay(50)
        assertFalse(token.isCompleted)
        session.restore(Login("good", "r1", "ann"))
        assertEquals("good", token.await())
    }

    /** These classes need Android, so the source is checked: screens must never end a login, and there is one AuthManager. */
    @Test fun onlySignOutClearsTheLoginAndThereIsOneAuthManager() {
        val sources = File("src/main/java").walk().filter { it.extension == "kt" }.associate { it.name to it.readText() }
        assertEquals(setOf("AuthViewModel.kt"), sources.filterValues { it.contains("authManager.clearAuth()") }.keys)
        assertTrue(sources.getValue("AuthManager.kt").contains("class AuthManager private constructor("))
    }

    private companion object {
        const val RENEWED = """{"access_token":"new","refresh_token":"r2","token_type":"bearer","expires_in":3600}"""
    }
}
