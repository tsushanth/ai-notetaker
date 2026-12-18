package com.kreativekoala.scribeai.utils

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Failure diagnosis (2026-12-08): a realistic list of valid ways a YouTube video link reaches the app, and of inputs that must
 * be refused. A shape that the parser wrongly refuses is listed in the failure message, so one run shows every miss.
 * The video id used throughout is the public sample id dQw4w9WgXcQ.
 */
class YouTubeLinkShapesTest {

    private val id = "dQw4w9WgXcQ"

    /** What the YouTube app, a browser, a chat app or a notes app really puts on the clipboard or in a share. */
    private val validShapes: Map<String, String> = linkedMapOf(
        "watch plain" to "https://www.youtube.com/watch?v=$id",
        "watch no www" to "https://youtube.com/watch?v=$id",
        "watch http" to "http://www.youtube.com/watch?v=$id",
        "watch no scheme" to "youtube.com/watch?v=$id",
        "watch www no scheme" to "www.youtube.com/watch?v=$id",
        "watch mobile host" to "https://m.youtube.com/watch?v=$id",
        "watch music host" to "https://music.youtube.com/watch?v=$id&si=abc",
        "watch timestamp t=90" to "https://www.youtube.com/watch?v=$id&t=90",
        "watch timestamp 1m30s" to "https://www.youtube.com/watch?v=$id&t=1m30s",
        "watch timestamp fragment" to "https://www.youtube.com/watch?v=$id#t=1m",
        "watch with playlist and index" to "https://www.youtube.com/watch?v=$id&list=PL1234567890ABCDEF&index=3",
        "watch playlist first then v" to "https://www.youtube.com/watch?list=PL1234567890ABCDEF&v=$id",
        "watch feature=share first" to "https://youtube.com/watch?feature=share&v=$id",
        "watch app=desktop" to "https://m.youtube.com/watch?app=desktop&v=$id",
        "watch ab_channel and pp" to "https://www.youtube.com/watch?v=$id&ab_channel=Some_Channel&pp=ygUF",
        "watch html-escaped ampersand" to "https://www.youtube.com/watch?v=$id&amp;t=30",
        "watch uppercase host and scheme" to "HTTPS://WWW.YOUTUBE.COM/watch?v=$id",
        "youtu.be plain" to "https://youtu.be/$id",
        "youtu.be si tracking" to "https://youtu.be/$id?si=AbCdEf123_-x",
        "youtu.be timestamp" to "https://youtu.be/$id?t=90",
        "youtu.be si and timestamp" to "https://youtu.be/$id?si=abc&t=90",
        "youtu.be no scheme" to "youtu.be/$id",
        "youtu.be trailing slash" to "https://youtu.be/$id/",
        "youtu.be feature=shared" to "https://youtu.be/$id?feature=shared",
        "shorts" to "https://www.youtube.com/shorts/$id",
        "shorts feature=share" to "https://youtube.com/shorts/$id?feature=share",
        "shorts mobile host" to "https://m.youtube.com/shorts/$id",
        "shorts si tracking" to "https://www.youtube.com/shorts/$id?si=abc",
        "live" to "https://www.youtube.com/live/$id",
        "live si tracking" to "https://www.youtube.com/live/$id?si=abc&feature=share",
        "live mobile host" to "https://m.youtube.com/live/$id",
        "embed" to "https://www.youtube.com/embed/$id",
        "embed nocookie" to "https://www.youtube-nocookie.com/embed/$id",
        "v path" to "https://www.youtube.com/v/$id",
        "youtu.be with www" to "https://www.youtu.be/$id",
        "share text title newline link" to "How to learn fast\nhttps://youtu.be/$id?si=abc",
        "share text title space link" to "How to learn fast https://youtu.be/$id?si=abc",
        "share text title with dash and YouTube suffix" to "How to learn fast - YouTube\nhttps://youtu.be/$id",
        "share text link first then words" to "https://youtu.be/$id check this out",
        "share text CRLF" to "Title\r\nhttps://youtu.be/$id\r\n",
        "share text from a chat with a lead-in" to "Watch this: https://www.youtube.com/watch?v=$id",
        "share text no space after colon" to "Link:https://www.youtube.com/watch?v=$id",
        "leading and trailing spaces" to "   https://youtu.be/$id   ",
        "leading and trailing newlines" to "\n\nhttps://youtu.be/$id\n",
        "tab around" to "\thttps://youtu.be/$id\t",
        "angle brackets" to "<https://youtu.be/$id>",
        "markdown link" to "[my video](https://youtu.be/$id)",
        "in quotes" to "\"https://youtu.be/$id\"",
        "in parentheses with full stop" to "(see https://youtu.be/$id).",
        "trailing comma" to "https://youtu.be/$id,",
        "trailing ellipsis character" to "https://youtu.be/$id\u2026",
        "trailing Devanagari danda" to "https://youtu.be/$id\u0964",
        "trailing CJK full stop" to "https://youtu.be/$id\u3002",
        "Hindi lead-in" to "\u0926\u0947\u0916\u0947\u0902 https://youtu.be/$id",
        "Arabic lead-in" to "\u0634\u0627\u0647\u062F https://youtu.be/$id",
        "non-breaking space before text" to "https://youtu.be/$id\u00A0check this out",
        "non-breaking space around" to "\u00A0https://youtu.be/$id\u00A0",
        "zero-width space after link" to "https://youtu.be/$id\u200B",
        "two links, video second" to "https://example.com/page https://youtu.be/$id",
        "channel link then video link" to "https://www.youtube.com/@somechannel https://youtu.be/$id",
        "google redirect wrapper" to "https://www.google.com/url?q=https://www.youtube.com/watch?v=$id&sa=D",
    )

    /** Things that are not a single video and must be refused (with the class used for the rejection reason). */
    private val invalidShapes: Map<String, String> = linkedMapOf(
        "empty" to "",
        "spaces only" to "   ",
        "plain words" to "just some text",
        "home page" to "https://www.youtube.com/",
        "channel handle" to "https://www.youtube.com/@somechannel",
        "channel id" to "https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv",
        "playlist" to "https://www.youtube.com/playlist?list=PL1234567890ABCDEF",
        "watch with only list" to "https://www.youtube.com/watch?list=PL1234567890ABCDEF",
        "truncated id" to "https://www.youtube.com/watch?v=dQw4w9W",
        "other site" to "https://vimeo.com/123456789",
        "look-alike host" to "https://notyoutube.com/watch?v=$id",
        "subdomain trick" to "https://youtube.com.evil.example/watch?v=$id",
        "bare id" to id,
        "search results" to "https://www.youtube.com/results?search_query=learn+fast",
    )

    @Test fun `every realistic valid shape is accepted`() {
        val missed = validShapes.filter { (_, text) -> YouTubeLink.find(text) == null }.keys
        assertTrue("Valid shapes wrongly refused: $missed", missed.isEmpty())
    }

    @Test fun `every accepted shape returns only the link, with no words or odd characters`() {
        val dirty = validShapes.mapNotNull { (name, text) ->
            val url = YouTubeLink.find(text)?.url ?: return@mapNotNull null
            if (url.any { it.code <= 0x20 || it.code > 0x7e } || !url.startsWith("http", ignoreCase = true)) name else null
        }
        assertTrue("Links returned with extra characters: $dirty", dirty.isEmpty())
    }

    @Test fun `every accepted shape keeps the same video id`() {
        val wrong = validShapes.mapNotNull { (name, text) ->
            val url = YouTubeLink.find(text)?.url ?: return@mapNotNull null
            if (!url.contains(id)) name else null
        }
        assertTrue("Wrong id: $wrong", wrong.isEmpty())
    }

    @Test fun `every invalid shape is refused`() {
        val accepted = invalidShapes.filter { (_, text) -> YouTubeLink.find(text) != null }.keys
        assertTrue("Accepted but should be refused: $accepted", accepted.isEmpty())
    }

    @Test fun `the embed link on the privacy host is sent as the normal host the server accepts`() {
        assertEquals("https://www.youtube.com/embed/$id", YouTubeLink.find("https://www.youtube-nocookie.com/embed/$id")?.url)
        assertEquals("https://www.youtube.com/embed/$id", YouTubeLink.find("youtube-nocookie.com/embed/$id")?.url)
    }

    @Test fun `text after a link in another script is not sent with it`() {
        assertEquals("https://youtu.be/$id", YouTubeLink.find("https://youtu.be/$id\u0964")?.url)
        assertEquals("https://youtu.be/$id", YouTubeLink.find("https://youtu.be/$id\u00A0check this out")?.url)
        assertEquals("https://youtu.be/$id?si=abc", YouTubeLink.find("\u0926\u0947\u0916\u0947\u0902 https://youtu.be/$id?si=abc\u2026")?.url)
    }

    @Test fun `kinds are reported for the common shapes`() {
        assertEquals(YouTubeLink.Kind.SHORTS, YouTubeLink.find("https://m.youtube.com/shorts/$id")?.kind)
        assertEquals(YouTubeLink.Kind.LIVE, YouTubeLink.find("https://m.youtube.com/live/$id")?.kind)
        assertEquals(YouTubeLink.Kind.SHORT_LINK, YouTubeLink.find("youtu.be/$id?t=90")?.kind)
    }
}
