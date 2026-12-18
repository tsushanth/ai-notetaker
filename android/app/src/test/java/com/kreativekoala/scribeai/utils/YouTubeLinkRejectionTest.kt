package com.kreativekoala.scribeai.utils

import com.kreativekoala.scribeai.utils.YouTubeLink.Rejection
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The reason_class sent with `youtube_link_rejected`: what kind of input was refused. It never carries the input. */
class YouTubeLinkRejectionTest {

    private val id = "dQw4w9WgXcQ"

    private fun why(text: String?): Rejection {
        assertNull("this text holds a video link, so it is not a rejection", YouTubeLink.find(text))
        return YouTubeLink.classifyRejection(text)
    }

    @Test fun `nothing there`() {
        assertEquals(Rejection.EMPTY, why(null))
        assertEquals(Rejection.EMPTY, why(""))
        assertEquals(Rejection.EMPTY, why("  \n "))
    }

    @Test fun `text without an address`() {
        assertEquals(Rejection.NO_URL, why("just some text"))
        assertEquals(Rejection.NO_URL, why("remember to watch the lecture"))
        assertEquals(Rejection.NO_URL, why(id))
        assertEquals(Rejection.NO_URL, why("call me at 555-0100"))
    }

    @Test fun `an address that is not YouTube`() {
        assertEquals(Rejection.NOT_YOUTUBE, why("https://vimeo.com/123456789"))
        assertEquals(Rejection.NOT_YOUTUBE, why("see www.example.com/page now"))
        assertEquals(Rejection.NOT_YOUTUBE, why("https://notyoutube.com/watch?v=$id"))
        assertEquals(Rejection.NOT_YOUTUBE, why("https://youtube.com.evil.example/watch?v=$id"))
        assertEquals(Rejection.NOT_YOUTUBE, why("example.org/x"))
    }

    @Test fun `YouTube but not one video`() {
        assertEquals(Rejection.YOUTUBE_NOT_VIDEO, why("https://www.youtube.com/"))
        assertEquals(Rejection.YOUTUBE_NOT_VIDEO, why("https://www.youtube.com/@somechannel"))
        assertEquals(Rejection.YOUTUBE_NOT_VIDEO, why("https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv"))
        assertEquals(Rejection.YOUTUBE_NOT_VIDEO, why("https://www.youtube.com/playlist?list=PL1234567890ABCDEF"))
        assertEquals(Rejection.YOUTUBE_NOT_VIDEO, why("https://www.youtube.com/results?search_query=learn+fast"))
        assertEquals(Rejection.YOUTUBE_NOT_VIDEO, why("https://www.youtube.com/watch?list=PL1234567890ABCDEF"))
        assertEquals(Rejection.YOUTUBE_NOT_VIDEO, why("https://youtu.be/"))
    }

    @Test fun `a video address with a broken id`() {
        assertEquals(Rejection.YOUTUBE_BAD_ID, why("https://www.youtube.com/watch?v=dQw4w9W"))
        assertEquals(Rejection.YOUTUBE_BAD_ID, why("https://youtu.be/dQw4"))
        assertEquals(Rejection.YOUTUBE_BAD_ID, why("https://www.youtube.com/shorts/abc"))
        assertEquals(Rejection.YOUTUBE_BAD_ID, why("youtube.com/live/short"))
    }

    @Test fun `length steps never reveal the text`() {
        assertEquals("0", YouTubeLink.lengthBucket(null))
        assertEquals("0", YouTubeLink.lengthBucket(""))
        assertEquals("1-20", YouTubeLink.lengthBucket("x".repeat(20)))
        assertEquals("21-100", YouTubeLink.lengthBucket("x".repeat(21)))
        assertEquals("101-500", YouTubeLink.lengthBucket("x".repeat(500)))
        assertEquals("500+", YouTubeLink.lengthBucket("x".repeat(501)))
    }
}
