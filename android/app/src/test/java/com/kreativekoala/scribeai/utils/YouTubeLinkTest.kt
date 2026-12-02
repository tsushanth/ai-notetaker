package com.kreativekoala.scribeai.utils

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class YouTubeLinkTest {

    private fun kind(text: String) = YouTubeLink.find(text)?.kind

    @Test fun `youtu_be link from the YouTube share sheet with title and tracking id`() {
        val m = YouTubeLink.find("How to learn fast https://youtu.be/dQw4w9WgXcQ?si=AbCdEf123")
        assertNotNull(m)
        assertEquals("https://youtu.be/dQw4w9WgXcQ?si=AbCdEf123", m!!.url)
        assertEquals(YouTubeLink.Kind.SHORT_LINK, m.kind)
    }

    @Test fun `watch links on www, m and music hosts`() {
        assertEquals(YouTubeLink.Kind.WATCH, kind("https://www.youtube.com/watch?v=dQw4w9WgXcQ"))
        assertEquals(YouTubeLink.Kind.WATCH, kind("https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=30s"))
        assertEquals(YouTubeLink.Kind.WATCH, kind("https://music.youtube.com/watch?v=dQw4w9WgXcQ"))
        assertEquals(YouTubeLink.Kind.WATCH, kind("https://youtube.com/watch?feature=share&v=dQw4w9WgXcQ"))
    }

    @Test fun `shorts live and embed links`() {
        assertEquals(YouTubeLink.Kind.SHORTS, kind("https://youtube.com/shorts/abcDEF12345?feature=share"))
        assertEquals(YouTubeLink.Kind.SHORTS, kind("https://www.youtube.com/shorts/abcDEF12345"))
        assertEquals(YouTubeLink.Kind.LIVE, kind("https://www.youtube.com/live/abcDEF12345"))
        assertEquals(YouTubeLink.Kind.EMBED, kind("https://www.youtube.com/embed/abcDEF12345"))
    }

    @Test fun `scheme is added when the person pasted a bare link`() {
        assertEquals("https://youtu.be/dQw4w9WgXcQ", YouTubeLink.find("youtu.be/dQw4w9WgXcQ")!!.url)
        assertEquals("https://www.youtube.com/watch?v=dQw4w9WgXcQ", YouTubeLink.find("www.youtube.com/watch?v=dQw4w9WgXcQ")!!.url)
    }

    @Test fun `trailing sentence punctuation is not part of the link`() {
        assertEquals("https://youtu.be/dQw4w9WgXcQ", YouTubeLink.find("(see https://youtu.be/dQw4w9WgXcQ).")!!.url)
        assertEquals("https://youtu.be/dQw4w9WgXcQ", YouTubeLink.find("Look: https://youtu.be/dQw4w9WgXcQ!")!!.url)
    }

    @Test fun `first video link wins when there are several`() {
        val m = YouTubeLink.find("https://example.com/x https://youtu.be/aaaaaaaaaaa https://youtu.be/bbbbbbbbbbb")
        assertEquals("https://youtu.be/aaaaaaaaaaa", m!!.url)
    }

    @Test fun `case in host does not matter`() {
        assertTrue(YouTubeLink.isVideoLink("HTTPS://WWW.YOUTUBE.COM/watch?v=dQw4w9WgXcQ"))
    }

    @Test fun `things that are not a video are rejected`() {
        assertNull(YouTubeLink.find(null))
        assertNull(YouTubeLink.find(""))
        assertNull(YouTubeLink.find("   "))
        assertNull(YouTubeLink.find("just some text"))
        assertNull(YouTubeLink.find("https://www.youtube.com/"))
        assertNull(YouTubeLink.find("https://www.youtube.com/@somechannel"))
        assertNull(YouTubeLink.find("https://www.youtube.com/playlist?list=PL1234567890A"))
        assertNull(YouTubeLink.find("https://www.youtube.com/watch?list=PL1234567890A"))
        assertNull(YouTubeLink.find("https://www.youtube.com/watch?v=short"))
        assertNull(YouTubeLink.find("https://notyoutube.com/watch?v=dQw4w9WgXcQ"))
        assertNull(YouTubeLink.find("https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ"))
        assertFalse(YouTubeLink.isVideoLink("https://vimeo.com/123456789"))
    }
}
