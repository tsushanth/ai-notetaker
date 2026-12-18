package com.kreativekoala.scribeai.utils

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Google Play's In-App Review guidelines: "Your app shouldn't ask the user any questions before or while presenting the
 * rating button or card, including questions about their opinion (such as "Do you like the app?") or predictive questions
 * (such as "Would you rate this app 5 stars")." https://developer.android.com/guide/playcore/in-app-review
 *
 * 58.43 and earlier asked "Enjoying Scribe AI?" and opened Google's card only for "Yes, I love it!". These checks keep
 * that from coming back. Reads the sources (Gradle runs unit tests from the module directory).
 */
class NoReviewSentimentGateTest {
    private val main = File("src/main")
    private val kotlin = main.resolve("java").walkTopDown().filter { it.extension == "kt" }.toList()

    @Test fun theReviewApiIsCalledOnlyFromTheHelper() {
        val callers = kotlin.filter { it.readText().contains("ReviewManagerFactory") }.map { it.name }
        assertEquals(listOf("InAppReviewHelper.kt"), callers)
    }

    @Test fun theHelperHasNoAnswerOfTheUserAsInput() {
        val helper = kotlin.single { it.name == "InAppReviewHelper.kt" }.readText()
        for (gone in listOf("userRespondedPositive", "userRespondedNegative", "showSoftPrompt", "KEY_USER_DECLINED, true")) {
            assertTrue("InAppReviewHelper must not have $gone", !helper.contains(gone))
        }
        val policy = kotlin.single { it.name == "ReviewPromptPolicy.kt" }.readText()
        assertTrue("ReviewFacts must not carry a user's answer", !Regex("""val (declined|liked|positive|happy|sentiment|stars)\b""").containsMatchIn(policy))
    }

    @Test fun noSentimentQuestionInAnyLanguage() {
        val banned = Regex("""name="(enjoying_[a-z_]*|yes_love_it|review_subtitle|rate_5_stars)"""")
        val hits = main.resolve("res").walkTopDown()
            .filter { it.extension == "xml" && it.parentFile.name.startsWith("values") }
            .filter { banned.containsMatchIn(it.readText()) }
            .map { "${it.parentFile.name}/${it.name}" }.toList()
        assertEquals(emptyList<String>(), hits)
        val inCode = kotlin.filter { Regex("""(?i)"(enjoying|do you (like|love))""").containsMatchIn(it.readText()) }.map { it.name }
        assertEquals(emptyList<String>(), inCode)
    }

    @Test fun theLauncherOpensTheCardWithoutAClick() {
        val launcher = kotlin.single { it.name == "InAppReviewLauncher.kt" }.readText()
        assertTrue(launcher.contains("LaunchedEffect") && launcher.contains("launchPendingReview"))
        assertTrue("no button or dialog in front of the card", !Regex("""\b(Button|AlertDialog|Dialog|Card)\(""").containsMatchIn(launcher))
    }
}
