package com.kreativekoala.scribeai.utils

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ExportFileNameTest {
    private fun title(title: String) = exportFileName(title, "pdf").removeSuffix(" - Scribe AI.pdf")

    @Test
    fun `keeps letters of every script`() {
        for (name in listOf("मधुमक्खियाँ कैसे बात करती हैं", "كيف يتحدث النحل", "蜜蜂如何交流", "Über Bienen, Café & más (1)", "Bees \uD83D\uDC1D")) {
            assertEquals("$name - Scribe AI.docx", exportFileName(name, "docx"))
        }
    }

    @Test
    fun `removes what file systems refuse`() {
        assertEquals("a b c d e f g h i j", title("a\\b/c:d*e?f\"g<h>i|j"))
        assertEquals("a b c", title("a\n\tb\u0000\u2028c"))
        assertEquals("evil fdp.exe", title("\u202Eevil\u2066 \u200Ffdp.exe\u061C"))
        assertEquals("etc passwd", title("../etc/passwd.. "))
        assertEquals("a b", title("a\uD83Db")) // half of an emoji
    }

    @Test
    fun `a title with nothing left is called Note`() {
        for (empty in listOf("", "   ", "...", "/:*?", "\u202E")) assertEquals("Note", title(empty))
    }

    @Test
    fun `long titles are cut between characters`() {
        assertEquals("a".repeat(150), title("a".repeat(300)))
        assertEquals("\uD83D\uDC1D".repeat(37), title("\uD83D\uDC1D".repeat(100))) // 4 bytes each
        val hindi = title("की".repeat(100)) // 6 bytes: a letter and its vowel sign stay together
        assertEquals("की".repeat(25), hindi)
        assertTrue(exportFileName("की".repeat(100), "docx").toByteArray().size <= 255)
    }
}
