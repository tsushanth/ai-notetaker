package com.kreativekoala.scribeai.utils

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.SocketTimeoutException
import java.net.UnknownHostException

class ReportRulesTest {

    @Test
    fun wrongPasswordAndExistingAccountAreNotReported() {
        assertFalse(ReportRules.shouldReportAuth(400, """{"code":400,"error_code":"invalid_credentials","msg":"Invalid login credentials"}"""))
        assertFalse(ReportRules.shouldReportAuth(400, """{"error":"invalid_grant","error_description":"Invalid login credentials"}"""))
        assertFalse(ReportRules.shouldReportAuth(422, """{"error_code":"user_already_exists"}"""))
        assertFalse(ReportRules.shouldReportAuth(429, ""))
    }

    @Test
    fun brokenSignInIsReportedByCodeOnly() {
        val body = """{"error_code":"unexpected_failure","msg":"Database error saving new user someone@example.com"}"""
        assertTrue(ReportRules.shouldReportAuth(500, body))
        assertTrue(ReportRules.shouldReportAuth(400, """{"error_code":"bad_oauth_callback"}"""))
        assertEquals("unexpected_failure", ReportRules.authErrorCode(body))
        assertEquals("unknown", ReportRules.authErrorCode("<html>"))
    }

    @Test
    fun limitsPaywallsAndNoSignalAreNotFeatureFailures() {
        assertFalse(ReportRules.shouldReportException(FreeTierErrors.DailyLimitException("limit")))
        assertFalse(ReportRules.shouldReportException(ReportRules.ExpectedFailure("still generating")))
        assertFalse(ReportRules.shouldReportException(UnknownHostException()))
        assertTrue(ReportRules.shouldReportException(SocketTimeoutException()))
        assertFalse(ReportRules.shouldReportHttp(429))
        assertTrue(ReportRules.shouldReportHttp(404))
        assertTrue(ReportRules.shouldReportHttp(422))
        assertFalse(ReportRules.shouldReportHttp(502)) // the interceptor reports it
    }

    @Test
    fun billingCancelAndAlreadyOwnedAreNotReported() {
        for (code in listOf(0, 1, 7)) assertFalse(ReportRules.shouldReportBilling(code))
        for (code in listOf(-1, 2, 3, 4, 5, 6, 12)) assertTrue(ReportRules.shouldReportBilling(code))
    }

    private class GetCredentialCancellationException : Exception("activity is cancelled by the user")
    private class NoCredentialException : Exception("none")

    @Test
    fun closingTheGoogleSheetIsNotReported() {
        assertFalse(ReportRules.shouldReportCredential(GetCredentialCancellationException()))
        assertFalse(ReportRules.shouldReportCredential(NoCredentialException()))
        assertTrue(ReportRules.shouldReportCredential(IllegalStateException("provider configuration")))
    }

    // Same shape as androidx.compose.runtime.ForgottenCoroutineScopeException: a CancellationException subclass.
    private class ForgottenCoroutineScopeException :
        java.util.concurrent.CancellationException("The coroutine scope left the composition")

    @Test
    fun leavingTheSignInScreenMidSignInIsNotReported() {
        assertFalse(ReportRules.shouldReportCredential(ForgottenCoroutineScopeException()))
        assertFalse(ReportRules.shouldReportException(ForgottenCoroutineScopeException()))
        assertFalse(ReportRules.shouldReportException(kotlinx.coroutines.CancellationException("job cancelled")))
    }

    @Test
    fun leavingANoteWhileASummaryIsGeneratingIsNotReported() {
        // viewModelScope cancelled mid-request: kotlinx's JobCancellationException, message "Job was cancelled".
        assertTrue(ReportRules.isCancellation(kotlinx.coroutines.CancellationException("Job was cancelled")))
        val service = java.io.File("src/main/java/com/kreativekoala/scribeai/utils/ErrorReportingService.kt").readText()
        val reportError = service.substringAfter("fun reportError(flow: UserFlow, error: Throwable, additionalInfo: String? = null) {")
            .substringBefore("val errorMessage")
        assertTrue(reportError.contains("if (ReportRules.isCancellation(error)) return"))
    }

    @Test
    fun aWithTimeoutExpiryKeepsItsExistingTreatment() {
        // Unchanged by the summary fix: a timeout is a CancellationException and was never reported.
        // TimeoutCancellationException's constructor is internal: get a real one from withTimeout.
        val timeout = try {
            kotlinx.coroutines.runBlocking { kotlinx.coroutines.withTimeout(1) { kotlinx.coroutines.delay(1_000) } }
            null
        } catch (e: kotlinx.coroutines.TimeoutCancellationException) {
            e
        }
        requireNotNull(timeout)
        assertTrue(ReportRules.isCancellation(timeout))
        assertFalse(ReportRules.shouldReportException(timeout))
    }

    @Test
    fun passwordResetLinkKeepsTheRecoverySession() {
        assertEquals(
            "https://scribeai.online/reset-password#access_token=a&type=recovery",
            PasswordResetLink.webUrl("access_token=a&type=recovery", null),
        )
        assertEquals("https://scribeai.online/reset-password", PasswordResetLink.webUrl(null, null))
    }

    @Test
    fun aDailyLimitOfEitherKindIsNeverAFailedFlow() {
        val allowance = FreeTierErrors.dailyLimitException(
            """{"error":"You have used today's 10 free AI actions. Upgrade to Pro for more, or come back in about 5 hours.",""" +
                """"code":"DAILY_LIMIT_REACHED","details":{"upgradeRequired":true,"feature":"ai_generations"}}""",
            { "fallback" }, {}
        )
        val plain = FreeTierErrors.dailyLimitException(
            """{"error":"You have reached today's limit of 60 AI generations.","code":"DAILY_LIMIT_REACHED"}""", { "fallback" }, {}
        )
        for (limit in listOf(allowance, plain, FreeTierErrors.DailyLimitException("limit"))) {
            assertTrue(ReportRules.isDailyLimit(limit))
            assertTrue(ReportRules.isDailyLimit(RuntimeException("wrapped", limit)))
            assertFalse(ReportRules.shouldReportException(limit))
            assertFalse(ReportRules.shouldReportException(RuntimeException("wrapped", limit)))
        }
        assertFalse(ReportRules.isDailyLimit(null))
        assertFalse(ReportRules.isDailyLimit(Exception("You have used today's 10 free AI actions")))
        assertFalse(ReportRules.isDailyLimit(IllegalStateException("boom", Exception("inner"))))
        assertFalse(ReportRules.shouldReportHttp(429))
    }

    @Test
    fun bothReportersDropADailyLimitBeforeAnythingIsSent() {
        val root = java.io.File("src/main/java/com/kreativekoala/scribeai")
        // ErrorReportingService.reportError(flow, Throwable): the guard is the first statement.
        val service = java.io.File(root, "utils/ErrorReportingService.kt").readText()
        val reportError = service.substringAfter("fun reportError(flow: UserFlow, error: Throwable, additionalInfo: String? = null) {")
        assertTrue(reportError.trimStart().lines().first { !it.trim().startsWith("//") }.trim() == "if (ReportRules.isDailyLimit(error)) return")
        // FailureReporter.failure(flow, Throwable): the same guard before send().
        val reporter = java.io.File(root, "FailureReporter.kt").readText()
        val failure = reporter.substringAfter("fun failure(flow: String, t: Throwable? = null").substringBefore("fun backendError(")
        assertTrue(failure.indexOf("ReportRules.isDailyLimit(t)) return") in 0 until failure.indexOf("send("))
        // No screen builds a report from the text of a limit: a 429 body never reaches a string-message report.
        val callers = root.walkTopDown().filter { it.extension == "kt" }.map { it.readText() }.joinToString("\n")
        assertFalse(Regex("""report(Error|Http)\([^)]*dailyLimitMessage""").containsMatchIn(callers))
    }
}
