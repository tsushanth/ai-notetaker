package com.kreativekoala.scribeai.ui.components

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** There is no UI test setup, so these read the source: the delete button must not end up below the visible part again. */
class DeleteAccountDialogTest {
    private val ui = File("src/main/java/com/kreativekoala/scribeai/ui")
    private val dialog = File(ui, "components/RetentionDialogs.kt").readText()
        .substringAfter("fun DeleteAccountRetentionDialog(").substringBefore("\n}\n")

    @Test fun theTextScrollsAndTheButtonsStayBelowIt() {
        val steps = dialog.split("Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())").drop(1)
        assertEquals("both steps scroll", 2, steps.size)
        val buttons = listOf(listOf("R.string.go_back", "R.string.delete_my_account"), listOf("R.string.keep_my_account", "R.string.delete_anyway"))
        for ((step, names) in steps.zip(buttons)) {
            val endOfScrolling = step.indexOf("\n                    }\n")
            assertTrue(endOfScrolling > 0)
            for (name in names) assertTrue("$name is in the scrolling part or gone", step.indexOf(name) > endOfScrolling)
        }
    }

    @Test fun transcriptsStayOutOfThePhonesLog() {
        val screen = File(ui, "screens/RecordingScreen.kt").readText()
        assertFalse(Regex("Log\\.\\w\\([^\\n]*responseBody").containsMatchIn(screen))
    }
}
