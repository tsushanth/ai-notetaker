package com.kreativekoala.scribeai.data.api

import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.ScribeAIApplication
import com.kreativekoala.scribeai.utils.AppStrings
import com.kreativekoala.scribeai.utils.AuthManager
import kotlinx.coroutines.runBlocking
import okhttp3.Interceptor
import okhttp3.Response
import java.net.ConnectException

/** Without a token: the connection is missing, or the server has just ended the login and the sign-in screen is opening. */
internal fun noTokenMessage(signedIn: Boolean): Int = if (signedIn) R.string.error_network else R.string.error_session_expired

/**
 * Screens send the token they have, which may have expired. This sends a renewed one instead. If it cannot be renewed now
 * the request fails like any other without a connection, so the screen shows its normal connection error.
 */
class FreshTokenInterceptor(
    private val noConnection: () -> String = {
        AppStrings.get(noTokenMessage(signedIn = AuthManager.getInstance(ScribeAIApplication.appContext).authToken.value != null))
    },
    private val tokenToSend: suspend (sent: String) -> String? = {
        AuthManager.getInstance(ScribeAIApplication.appContext).tokenToSend(it)
    },
) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val sent = request.header("Authorization")?.removePrefix("Bearer ") ?: return chain.proceed(request)
        val token = runBlocking { tokenToSend(sent) } ?: throw ConnectException(noConnection())
        return chain.proceed(if (token == sent) request else request.newBuilder().header("Authorization", "Bearer $token").build())
    }
}
