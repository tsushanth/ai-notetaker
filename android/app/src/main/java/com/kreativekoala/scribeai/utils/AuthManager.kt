package com.kreativekoala.scribeai.utils

import android.content.Context
import android.util.Base64
import android.util.Log
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

private val Context.dataStore: DataStore<Preferences> by preferencesDataStore(name = "auth_prefs")

/** One per process, so there is one refresh at a time and every screen sees the same sign-in. A rotated or second activity shares it. */
class AuthManager private constructor(private val context: Context) {

    companion object {
        private val AUTH_TOKEN_KEY = stringPreferencesKey(Constants.PREF_AUTH_TOKEN)
        private val REFRESH_TOKEN_KEY = stringPreferencesKey("refresh_token")  // NEW
        private val USER_ID_KEY = stringPreferencesKey(Constants.PREF_USER_ID)
        private const val TAG = "AuthManager"

        // Supabase config - should match AuthViewModel
        private const val SUPABASE_URL = "https://shufmkocfnjnlwshqrue.supabase.co"
        private const val SUPABASE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNodWZta29jZm5qbmx3c2hxcnVlIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjIyNzkzMTksImV4cCI6MjA3Nzg1NTMxOX0.WPmgPldx4bt82JCr7K-20-z-53q8926qtDV5rLMSAnw"

        @Volatile private var instance: AuthManager? = null

        fun getInstance(context: Context): AuthManager =
            instance ?: synchronized(this) { instance ?: AuthManager(context.applicationContext).also { instance = it } }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    // HTTP client for token refresh
    private val client = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    private val session = LoginSession(
        timeLeftMs = { getTimeUntilExpiration(it) ?: 0 },
        askServer = ::requestNewToken,
        save = ::saveToDisk
    )

    /** Null means signed out. While signed in this is the last token received, which may have expired: see [getFreshToken]. */
    val authToken: StateFlow<String?> = session.accessToken
    val userId: StateFlow<String?> = session.userId

    /** False until the stored sign-in has been read, a moment after the app starts. */
    val loaded: StateFlow<Boolean> = session.loaded

    init {
        scope.launch { session.restore(loadFromDisk()) }
    }

    private suspend fun loadFromDisk(): Login? = try {
        val preferences = context.dataStore.data.first()
        preferences[AUTH_TOKEN_KEY]?.let { token ->
            Login(token, preferences[REFRESH_TOKEN_KEY], preferences[USER_ID_KEY] ?: UserIdHelper.extractUserIdFromToken(token))
        }
    } catch (e: Exception) {
        Log.e(TAG, "Error loading cached auth", e)
        null
    }

    /** Writes what is in memory when the write runs, so a late write cannot bring back a login that has ended. */
    private suspend fun saveToDisk() {
        try {
            context.dataStore.edit { preferences ->
                fun put(key: Preferences.Key<String>, value: String?) {
                    if (value == null) preferences.remove(key) else preferences[key] = value
                }
                val login = session.current
                put(AUTH_TOKEN_KEY, login?.accessToken)
                put(REFRESH_TOKEN_KEY, login?.refreshToken)
                put(USER_ID_KEY, login?.userId)
            }
        } catch (e: Exception) {
            Log.e(TAG, "Error saving auth", e)
        }
    }

    /**
     * Get current auth token - returns cached token without blocking, even if expired.
     * For operations that need a fresh token, use getFreshToken() in a coroutine.
     */
    fun getCurrentToken(): String? = authToken.value

    /** Status and body of Supabase's answer. The body holds tokens: never log it. */
    private fun requestNewToken(refreshToken: String): Pair<Int, String?> {
        val json = JSONObject().apply {
            put("refresh_token", refreshToken)
        }

        val request = Request.Builder()
            .url("$SUPABASE_URL/auth/v1/token?grant_type=refresh_token")
            .post(json.toString().toRequestBody("application/json".toMediaType()))
            .addHeader("apikey", SUPABASE_KEY)
            .addHeader("Content-Type", "application/json")
            .build()

        return client.newCall(request).execute().use { response ->
            val body = response.body?.string()
            if (!response.isSuccessful) Log.w(TAG, "Token refresh refused: ${response.code} ${ReportRules.authErrorCode(body)}")
            response.code to body
        }
    }

    /**
     * A token the server should accept, renewed first if needed. Null if there is none right now: the person is signed
     * out if [authToken] is null too, otherwise there was no usable answer (no network, server error) and a later call
     * can work. [refused] is a token the server has just refused, so it is renewed whatever its expiry time says.
     */
    suspend fun getFreshToken(refused: String? = null): String? = session.freshToken(refused)

    /** The token to send for a request made with [sent]: itself, or a renewed one if it has expired. Never another person's. */
    suspend fun tokenToSend(sent: String): String? =
        if (!isTokenExpired(sent) || UserIdHelper.extractUserIdFromToken(sent) != userId.value) sent else getFreshToken()

    /**
     * Get current user ID synchronously
     */
    fun getCurrentUserId(): String? {
        return userId.value
    }

    /**
     * Save auth after login - NOW INCLUDES REFRESH TOKEN
     */
    suspend fun saveAuth(accessToken: String, refreshToken: String, userId: String) {
        session.set(Login(accessToken, refreshToken, userId))
    }

    /**
     * Sign out on this phone. Only for a real sign-out or a deleted account, never because an access token expired.
     */
    suspend fun clearAuth() {
        Log.d(TAG, "Clearing auth")
        session.set(null)
    }

    /**
     * Get auth header for API calls
     */
    fun getAuthHeader(token: String? = null): String {
        return token ?: authToken.value ?: ""
    }

    /**
     * Check if a JWT token is expired
     */
    fun isTokenExpired(token: String): Boolean {
        try {
            val parts = token.split(".")
            if (parts.size != 3) {
                Log.e(TAG, "Invalid token format")
                return true
            }

            // Decode the payload (second part)
            val payload = String(
                Base64.decode(
                    parts[1],
                    Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP
                )
            )
            val json = JSONObject(payload)

            // Get expiration time (exp is in seconds)
            val exp = json.optLong("exp", 0)
            if (exp == 0L) {
                Log.e(TAG, "Token has no expiration")
                return true
            }

            // Current time in seconds
            val currentTime = System.currentTimeMillis() / 1000

            // Token is expired if current time is past expiration
            val isExpired = currentTime >= exp

            if (isExpired) {
                Log.w(TAG, "Token expired at: $exp, current: $currentTime")
            }

            return isExpired
        } catch (e: Exception) {
            Log.e(TAG, "Error checking token expiration", e)
            return true // Treat as expired if we can't parse it
        }
    }

    /**
     * Get token expiration time in milliseconds
     */
    fun getTokenExpirationTime(token: String): Long? {
        try {
            val parts = token.split(".")
            if (parts.size != 3) return null

            val payload = String(
                Base64.decode(
                    parts[1],
                    Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP
                )
            )
            val json = JSONObject(payload)

            val exp = json.optLong("exp", 0)
            if (exp == 0L) return null

            return exp * 1000 // Convert to milliseconds
        } catch (e: Exception) {
            Log.e(TAG, "Error getting token expiration", e)
            return null
        }
    }

    /**
     * Get time until token expires in milliseconds
     */
    fun getTimeUntilExpiration(token: String): Long? {
        val expirationTime = getTokenExpirationTime(token) ?: return null
        val currentTime = System.currentTimeMillis()
        val timeRemaining = expirationTime - currentTime
        return if (timeRemaining > 0) timeRemaining else 0
    }
}
