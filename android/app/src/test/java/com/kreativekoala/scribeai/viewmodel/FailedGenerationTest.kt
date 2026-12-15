package com.kreativekoala.scribeai.viewmodel

import com.kreativekoala.scribeai.utils.FreeTierErrors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * A generate or regenerate that is refused must not take away the result the user already has, and a daily limit is
 * never presented as an error.
 */
class FailedGenerationTest {
    private val earlier = AIContentState.Success("the summary the user already has")
    private val allowance = FreeTierErrors.DailyLimitException(
        "You have used today's 10 free AI actions. Upgrade to Pro for more, or come back in about 5 hours.", upgradeOffered = true
    )
    private val plainLimit = FreeTierErrors.DailyLimitException("You've reached today's daily limit. Please come back tomorrow.")

    @Test fun aBlockedRegenerateKeepsTheEarlierResult() {
        for (limit in listOf(allowance, plainLimit)) {
            val failed = afterFailedGeneration(earlier, limit, "fallback")
            assertSame(earlier, failed.state)
            assertEquals(limit.message, failed.notice!!.message)
            assertTrue(failed.notice!!.dailyLimit)
            assertEquals(limit.upgradeOffered, failed.notice!!.upgradeOffered)
        }
    }

    @Test fun anyOtherFailedRegenerateAlsoKeepsTheEarlierResult() {
        val failed = afterFailedGeneration(earlier, Exception("Server error. Please try again."), "fallback")
        assertSame(earlier, failed.state)
        assertEquals(GenerationNotice("Server error. Please try again.", dailyLimit = false, upgradeOffered = false), failed.notice)
        assertEquals("fallback", afterFailedGeneration(earlier, Exception(), "fallback").notice!!.message)
    }

    @Test fun withNoEarlierResultTheTabShowsTheFailureAndALimitIsMarked() {
        for (before in listOf(AIContentState.Idle, AIContentState.Loading, AIContentState.Error("old"))) {
            val limited = afterFailedGeneration(before, plainLimit, "fallback")
            assertEquals(AIContentState.Error(plainLimit.message!!, dailyLimit = true), limited.state)
            assertNull(limited.notice)

            val broken = afterFailedGeneration(before, Exception("boom"), "fallback")
            assertEquals(AIContentState.Error("boom", dailyLimit = false), broken.state)
            assertNull(broken.notice)
            assertEquals(AIContentState.Error("fallback"), afterFailedGeneration(before, Exception(" "), "fallback").state)
        }
    }

    @Test fun theNoteScreenDoesNotRepeatWhatTheGoProDialogSays() {
        val offered = GenerationNotice("m", dailyLimit = true, upgradeOffered = true)
        val plain = GenerationNotice("m", dailyLimit = true, upgradeOffered = false)
        assertFalse(showsGenerationNotice(null, hasProAccess = false))
        assertFalse(showsGenerationNotice(offered, hasProAccess = false))
        // A user the app knows as Pro never gets the Go Pro dialog, so the message is shown here.
        assertTrue(showsGenerationNotice(offered, hasProAccess = true))
        assertTrue(showsGenerationNotice(plain, hasProAccess = false))
        assertTrue(showsGenerationNotice(plain, hasProAccess = true))
    }

    @Test fun aRegenerateButtonDoesNotEmptyTheTabBeforeAsking() {
        // Found on a phone: the buttons called resetState first, so the "earlier state" was Idle and a refused
        // regenerate replaced the quiz, the flashcards or the mind map with the limit message.
        val detail = main("ui/screens/NoteDetailScreen.kt")
        for (type in listOf("summary", "quiz", "flashcards", "mindmap")) {
            val resets = Regex("""resetState\("$type"\)\s*\n\s*if \(authToken != null\) \{\s*\n\s*aiViewModel\.generate""")
            assertFalse("$type is reset before its regenerate request", resets.containsMatchIn(detail))
        }
        // The same sequence in the view model: with the reset the result is lost, without it the result stays.
        assertTrue(afterFailedGeneration(AIContentState.Idle, allowance, "fallback").state is AIContentState.Error)
        assertSame(earlier, afterFailedGeneration(earlier, allowance, "fallback").state)
    }

    @Test fun aQuizInProgressStartsAgainOnlyForANewQuiz() {
        val quiz = Any()
        val shown = AIContentState.Success(quiz)
        // First time the tab shows it, and a really new quiz: start at question 1.
        assertSame(quiz, newResult(null, shown))
        val next = Any()
        assertSame(next, newResult(quiz, AIContentState.Success(next)))
        // While the request runs, and when a refused regenerate puts the same quiz back: the answers so far stay.
        assertNull(newResult(quiz, AIContentState.Loading))
        assertNull(newResult(quiz, afterFailedGeneration(shown, allowance, "fallback").state))
        assertNull(newResult(quiz, afterFailedGeneration(shown, plainLimit, "fallback").state))
        assertNull(newResult(quiz, AIContentState.Idle))
        assertNull(newResult(quiz, AIContentState.Error("m", dailyLimit = true)))
        val tab = main("ui/screens/NoteDetailScreen.kt").substringAfter("fun QuizTab(").substringBefore("when (val state = quizState)")
        assertTrue(tab.contains("newResult(shownQuiz, quizState)?.let { quiz ->"))
        assertFalse(tab.contains("if (quizState is AIContentState.Success<*>) {"))
    }

    private fun main(path: String) = File("src/main/java/com/kreativekoala/scribeai/$path").readText()

    @Test fun summaryQuizFlashcardsAndMindMapAllGoThroughIt() {
        val vm = main("viewmodel/AIViewModel.kt")
        for ((function, state) in listOf(
            "generateSummary" to "_summaryState", "generateQuiz" to "_quizState",
            "generateFlashcards" to "_flashcardsState", "generateMindMap" to "_mindMapState"
        )) {
            val body = vm.substringAfter("fun $function(").substringBefore("\n    fun ")
            assertTrue("$function remembers the earlier state", body.contains("val previous = $state.value\n            $state.value = AIContentState.Loading"))
            assertTrue("$function keeps it on failure", body.contains("failGeneration($state, previous, "))
            assertFalse("$function sets Error itself", body.contains("$state.value = AIContentState.Error("))
        }
    }

    @Test fun theRepositoryMarksA429AsADailyLimitForThoseRequests() {
        val repo = main("data/repository/NoteRepository.kt")
        assertTrue(repo.contains("if (status == 429) FreeTierErrors.dailyLimitException(errorBody) else other()"))
        for (function in listOf(
            "uploadRecording", "transcribeRecording", "uploadPDF", "generateAIContent", "generateInfographic",
            "startPodcastGeneration", "generateMindMap", "chatWithNote"
        )) {
            val body = repo.substringAfter("suspend fun $function(").substringBefore("\n    suspend fun ")
            assertTrue(function, body.contains("Result.failure(generationFailure(response.code(), "))
        }
    }

    @Test fun aDailyLimitIsShownWithoutTheErrorIconTheHeadingOrRetry() {
        // The shared plain notice has no error icon, no "Something went wrong" and no retry wording.
        val notice = main("ui/components/DailyLimitNotice.kt").substringAfter("fun DailyLimitNotice(").substringBefore("fun GenerationNoticeDialog(")
        for (banned in listOf("Icons.Default.Error", "AccentRed", "something_went_wrong", "R.string.retry", "try_again_button")) {
            assertFalse(banned, notice.contains(banned))
        }
        // Note tabs (summary, quiz, flashcards): a limit state goes to the plain notice before anything red is drawn.
        val detail = main("ui/screens/NoteDetailScreen.kt")
        val errorContent = detail.substringAfter("fun ErrorContent(").substringBefore("Icons.Default.Error")
        assertTrue(errorContent.contains("if (dailyLimit) {") && errorContent.contains("DailyLimitNotice(") && errorContent.contains("return"))
        for (type in listOf("summary", "quiz", "flashcards")) {
            assertTrue(type, detail.contains("""ErrorContent(state.message, dailyLimit = state.dailyLimit, onDismiss = { aiViewModel.resetState("$type") })"""))
        }
        assertTrue(detail.contains("errorIsDailyLimit = state.dailyLimit"))
        // YouTube, recording and PDF screens.
        val processing = main("ui/components/ProcessingSteps.kt").substringAfter("fun ProcessingErrorView(").substringBefore("Icons.Default.Error")
        assertTrue(processing.contains("if (dailyLimit) {") && processing.contains("DailyLimitNotice(") && processing.contains("return"))
        assertTrue(main("ui/screens/YouTubeInputScreen.kt").contains("dailyLimit = failed?.isCap == true"))
        assertTrue(main("ui/screens/RecordingScreen.kt").contains("if (state.dailyLimit) {"))
        assertTrue(main("ui/screens/RecordingViewModel.kt").contains("dailyLimit = outcome.limitMessage != null"))
        assertTrue(main("ui/screens/PDFUploadScreen.kt").contains("if (state.dailyLimit) {"))
    }

    @Test fun theGoProScreenListsHigherDailyLimits() {
        val paywall = main("ui/screens/PaywallScreen.kt")
        val list = paywall.substringAfter("R.string.pro_intro").substringBefore("products.forEach")
        for (key in listOf("pro_feature_podcast", "pro_feature_infographic", "pro_feature_meeting", "pro_feature_limits")) {
            assertTrue(key, list.contains("title = stringResource(R.string.$key)"))
            assertTrue(key, list.contains("subtitle = stringResource(R.string.${key}_desc)"))
        }
        // No numbers in the wording: the limits are server settings and can change without an app release.
        val strings = File("src/main/res/values/strings.xml").readText()
        for (key in listOf("pro_intro", "pro_feature_limits", "pro_feature_limits_desc")) {
            val text = strings.substringAfter("<string name=\"$key\">").substringBefore("</string>")
            assertTrue(key, text.isNotBlank() && text.none { it.isDigit() })
        }
        assertTrue(strings.substringAfter("<string name=\"pro_intro\">").substringBefore("</string>").contains("daily limits"))
    }
}
