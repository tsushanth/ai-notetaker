package com.kreativekoala.scribeai.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class YouTubeUrlValidationTest {

    @Test
    fun `links without a video id are rejected`() {
        assertFalse(isValidYouTubeUrl("youtube.com/watch"))
        assertFalse(isValidYouTubeUrl("great talk youtube.com/watch"))
        assertFalse(isValidYouTubeUrl("https://www.youtube.com/watch?v=short"))
        assertFalse(isValidYouTubeUrl("https://youtu.be/"))
        assertNull(normalizeYouTubeUrl("great talk youtube.com/watch"))
    }

    @Test
    fun `title before the link is accepted and only the https link is kept`() {
        val text = "Great talk youtu.be/dQw4w9WgXcQ."
        assertTrue(isValidYouTubeUrl(text))
        assertEquals("https://youtu.be/dQw4w9WgXcQ", normalizeYouTubeUrl(text))
    }

    @Test
    fun `common link shapes still pass`() {
        listOf(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://youtu.be/dQw4w9WgXcQ",
            "https://youtube.com/shorts/abcDEF12345",
            "https://www.youtube.com/live/abcDEF12345",
            "https://www.youtube.com/embed/abcDEF12345"
        ).forEach {
            assertTrue(it, isValidYouTubeUrl(it))
            assertEquals(it, normalizeYouTubeUrl(it))
        }
    }
}
