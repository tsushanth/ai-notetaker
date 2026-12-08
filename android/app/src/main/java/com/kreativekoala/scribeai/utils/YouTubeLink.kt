package com.kreativekoala.scribeai.utils

/**
 * Finds a YouTube video link inside free text. The YouTube app's Share sheet sends text such as
 * "Video title https://youtu.be/dQw4w9WgXcQ?si=abc", the clipboard holds a bare URL, and people paste links
 * with a trailing full stop or bracket, so this looks for a link anywhere in the text instead of expecting
 * the whole string to be one.
 *
 * Accepted: watch?v=, youtu.be/, shorts/, live/, embed/ and v/ links on youtube.com (www, m, music) and
 * youtube-nocookie.com. Channel, playlist-only and home-page links are not videos and do not match.
 */
object YouTubeLink {

    /** How the link was written. Used only to count which shapes people share (never the link itself). */
    enum class Kind(val analyticsName: String) {
        WATCH("watch"),
        SHORT_LINK("youtu_be"),
        SHORTS("shorts"),
        LIVE("live"),
        EMBED("embed")
    }

    data class Match(val url: String, val kind: Kind)

    private const val ID = "[A-Za-z0-9_-]{11}"
    private const val SHORT_HOST = "(?:www\\.)?youtu\\.be"
    private const val HOST = "(?:(?:www|m|music)\\.)?(?:youtube\\.com|youtube-nocookie\\.com)"

    // The URL runs to the next whitespace; punctuation that belongs to the sentence is trimmed afterwards.
    // Only plain ASCII belongs to a link: a full stop, ellipsis or space from another script (Devanagari "।", CJK "。", "…",
    // a no-break or zero-width space) ends it. Otherwise it would be sent to the server, which refuses it as "not a valid URL".
    private val candidate = Regex(
        "(?<![A-Za-z0-9.@_-])(?:https?://)?(?:$HOST|$SHORT_HOST)/[\\x21-\\x7E&&[^<>\"']]+",
        RegexOption.IGNORE_CASE
    )
    private val noCookieHost = Regex("^(https?://)(?:www\\.)?youtube-nocookie\\.com", RegexOption.IGNORE_CASE)
    private val shortLink = Regex("^(?:https?://)?$SHORT_HOST/($ID)(?![A-Za-z0-9_-])", RegexOption.IGNORE_CASE)
    private val watch = Regex("^(?:https?://)?$HOST/watch\\?(?:[^#\\s]*&)?v=($ID)(?![A-Za-z0-9_-])", RegexOption.IGNORE_CASE)
    private val pathForms = mapOf(
        Kind.SHORTS to Regex("^(?:https?://)?$HOST/shorts/($ID)(?![A-Za-z0-9_-])", RegexOption.IGNORE_CASE),
        Kind.LIVE to Regex("^(?:https?://)?$HOST/live/($ID)(?![A-Za-z0-9_-])", RegexOption.IGNORE_CASE),
        Kind.EMBED to Regex("^(?:https?://)?$HOST/(?:embed|v)/($ID)(?![A-Za-z0-9_-])", RegexOption.IGNORE_CASE)
    )

    /** The first YouTube video link in [text], or null. The returned URL always starts with https://. */
    fun find(text: CharSequence?): Match? {
        if (text.isNullOrBlank()) return null
        for (m in candidate.findAll(text)) {
            val raw = m.value.trimEnd('.', ',', ';', ':', '!', '?', ')', ']', '}', '>')
            val kind = kindOf(raw) ?: continue
            val url = (if (raw.startsWith("http", ignoreCase = true)) raw else "https://$raw")
                // The server accepts only youtube.com, youtu.be and m.youtube.com hosts: the privacy-friendly embed host is the same video.
                .replace(noCookieHost, "$1www.youtube.com")
            return Match(url, kind)
        }
        return null
    }

    fun isVideoLink(text: CharSequence?): Boolean = find(text) != null

    /**
     * Why text that holds no video link was refused. A short code for measurement only: it says what KIND of input it was and
     * never carries any of the text. [analyticsName] is the value of `reason_class` on the `youtube_link_rejected` event.
     */
    enum class Rejection(val analyticsName: String) {
        /** Nothing there: empty clipboard, blank box. */
        EMPTY("empty"),
        /** Text with no web address in it (a sentence, a note, a bare video id). */
        NO_URL("no_url"),
        /** A web address, but not a YouTube one. */
        NOT_YOUTUBE("not_youtube"),
        /** A YouTube address that is not one video: home, channel, playlist, search results, a clip, a feed. */
        YOUTUBE_NOT_VIDEO("youtube_not_video"),
        /** A YouTube video address whose video id is missing, cut short or has the wrong characters. */
        YOUTUBE_BAD_ID("youtube_bad_id"),
    }

    // Any YouTube-looking address, loosely (any subdomain, any path), to tell "YouTube but not a video" from "not YouTube".
    private val anyYoutube = Regex(
        "(?<![A-Za-z0-9.@_-])(?:https?://)?(?:[a-z0-9-]+\\.)*(?:youtube\\.com|youtube-nocookie\\.com|youtu\\.be)(?:/[^\\s<>\"']*)?(?![A-Za-z0-9-]|\\.[A-Za-z0-9])",
        RegexOption.IGNORE_CASE
    )
    private val anyAddress = Regex("(?:https?://|www\\.)\\S+|\\b[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.[a-z]{2,}/\\S*", RegexOption.IGNORE_CASE)
    private val videoPathHints = Regex("/watch/?\\?(?:[^#\\s]*&)?v=|/(?:shorts|live|embed|v)/[^\\s/?#]|youtu\\.be/[^\\s/?#]", RegexOption.IGNORE_CASE)

    /** Classifies text for which [find] returned null. Call it only then; for a text that holds a video link it returns [Rejection.YOUTUBE_NOT_VIDEO]. */
    fun classifyRejection(text: CharSequence?): Rejection {
        if (text.isNullOrBlank()) return Rejection.EMPTY
        val yt = anyYoutube.find(text)
        if (yt != null) {
            val raw = yt.value.trimEnd('.', ',', ';', ':', '!', '?', ')', ']', '}', '>')
            return if (videoPathHints.containsMatchIn(raw)) Rejection.YOUTUBE_BAD_ID else Rejection.YOUTUBE_NOT_VIDEO
        }
        return if (anyAddress.containsMatchIn(text)) Rejection.NOT_YOUTUBE else Rejection.NO_URL
    }

    /** How long the refused text was, in coarse steps (never the text). */
    fun lengthBucket(text: CharSequence?): String = when (val n = text?.length ?: 0) {
        0 -> "0"
        in 1..20 -> "1-20"
        in 21..100 -> "21-100"
        in 101..500 -> "101-500"
        else -> if (n > 0) "500+" else "0"
    }

    private fun kindOf(raw: String): Kind? = when {
        shortLink.containsMatchIn(raw) -> Kind.SHORT_LINK
        watch.containsMatchIn(raw) -> Kind.WATCH
        else -> pathForms.entries.firstOrNull { it.value.containsMatchIn(raw) }?.key
    }
}
