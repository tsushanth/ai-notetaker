package com.kreativekoala.scribeai.utils

import com.google.gson.JsonParser
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal class Login(val accessToken: String, refreshToken: String?, val userId: String) {
    val refreshToken: String? = refreshToken?.ifEmpty { null }
}

internal sealed class RefreshAnswer {
    class Renewed(val accessToken: String, val refreshToken: String?) : RefreshAnswer()

    /** The server says this login no longer exists. */
    object LoginGone : RefreshAnswer()

    /** Anything else: says nothing about the login. */
    object TryLater : RefreshAnswer()
}

// Supabase Auth, refresh_token grant (github.com/supabase/auth: internal/tokens/service.go, internal/api/token_refresh.go).
// validation_failed there means the token itself is malformed. invalid_grant is the older spelling.
private val LOGIN_GONE_CODES = setOf(
    "refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired", "user_banned",
    "validation_failed", "invalid_grant",
)

/** 400 alone is not enough (it is also sent for an unreadable request), and 401 means the app's own key was refused. */
internal fun readRefreshAnswer(status: Int, body: String?): RefreshAnswer = when {
    status == 400 && ReportRules.authErrorCode(body) in LOGIN_GONE_CODES -> RefreshAnswer.LoginGone
    status in 200..299 -> try {
        val json = JsonParser.parseString(body.orEmpty()).asJsonObject
        fun text(key: String) = json.get(key)?.takeIf { it.isJsonPrimitive }?.asString?.ifEmpty { null }
        text("access_token")?.let { RefreshAnswer.Renewed(it, text("refresh_token")) } ?: RefreshAnswer.TryLater
    } catch (_: Exception) {
        RefreshAnswer.TryLater // not Supabase: for example the sign-in page of a public Wi-Fi
    }
    else -> RefreshAnswer.TryLater
}

/**
 * Who is signed in, and the only place that renews or ends that. A login ends when the person signs out or the server says
 * it is gone, never because a refresh failed. Free of Android classes, so LoginSessionTest runs it on the JVM.
 */
internal class LoginSession(
    private val timeLeftMs: (accessToken: String) -> Long,
    private val askServer: (refreshToken: String) -> Pair<Int, String?>,
    /** Stores [current] as it is when the write happens. */
    private val save: suspend () -> Unit,
) {
    @Volatile var current: Login? = null
        private set

    private val _accessToken = MutableStateFlow<String?>(null)
    val accessToken: StateFlow<String?> = _accessToken
    private val _userId = MutableStateFlow<String?>(null)
    val userId: StateFlow<String?> = _userId
    private val _loaded = MutableStateFlow(false)
    val loaded: StateFlow<Boolean> = _loaded

    private val refreshLock = Mutex()
    @Volatile private var attempts = 0
    @Volatile private var lastAttemptWorked = false

    /** The login stored on the phone. One that has expired and cannot be renewed is no login. */
    suspend fun restore(stored: Login?) {
        val usable = stored?.takeIf { it.refreshToken != null || timeLeftMs(it.accessToken) > 0 }
        put(usable)
        _loaded.value = true
        if (usable == null && stored != null) save()
    }

    /** Signs in, or out with null. Does not wait for a running refresh, whose answer is then dropped. */
    suspend fun set(login: Login?) {
        put(login)
        withContext(NonCancellable) { save() }
    }

    /** See [AuthManager.getFreshToken]. */
    suspend fun freshToken(refused: String? = null): String? {
        loaded.first { it }
        usableToken(refused)?.let { return it }
        val attemptsBefore = attempts
        // Once sent, a refresh is not cancelled: the old refresh token is used up, so the new one must be saved even if the
        // screen has closed. Screens call this from the main thread, where Android refuses network work.
        return withContext(Dispatchers.IO + NonCancellable) {
            refreshLock.withLock {
                usableToken(refused)?.let { return@withLock it }
                // Another caller asked while this one waited: share that answer instead of asking again.
                if (attempts != attemptsBefore) return@withLock if (lastAttemptWorked) current?.accessToken else null
                refresh()
            }
        }
    }

    private fun usableToken(refused: String?): String? =
        current?.accessToken?.takeIf { it != refused && timeLeftMs(it) >= RENEW_BEFORE_MS }

    private suspend fun refresh(): String? {
        val login = current ?: return null
        val refreshToken = login.refreshToken
        if (refreshToken == null) { // cannot be renewed: good until it expires
            if (timeLeftMs(login.accessToken) > 0) return login.accessToken
            if (replace(login, null)) save()
            return null
        }
        val answer = try {
            val (status, body) = askServer(refreshToken)
            readRefreshAnswer(status, body)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            RefreshAnswer.TryLater
        }
        lastAttemptWorked = answer is RefreshAnswer.Renewed
        attempts++
        return when (answer) {
            is RefreshAnswer.Renewed -> {
                val renewed = Login(answer.accessToken, answer.refreshToken ?: refreshToken, login.userId)
                if (!replace(login, renewed)) return null
                save()
                renewed.accessToken
            }
            RefreshAnswer.LoginGone -> {
                if (replace(login, null)) save()
                null
            }
            // Asked early, so the old token may still have a few minutes.
            RefreshAnswer.TryLater -> login.accessToken.takeIf { timeLeftMs(it) > 0 }
        }
    }

    @Synchronized
    private fun put(login: Login?) {
        current = login
        _userId.value = login?.userId
        _accessToken.value = login?.accessToken
    }

    /** False if the person signed out or in again since [old] was read: the answer is not theirs any more. */
    @Synchronized
    private fun replace(old: Login, new: Login?): Boolean {
        if (current !== old) return false
        put(new)
        return true
    }

    private companion object {
        const val RENEW_BEFORE_MS = 5 * 60 * 1000L
    }
}
