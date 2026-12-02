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
    private const val HOST = "(?:(?:www|m|music)\\.)?(?:youtube\\.com|youtube-nocookie\\.com)"

    // The URL runs to the next whitespace; punctuation that belongs to the sentence is trimmed afterwards.
    private val candidate = Regex(
        "(?<![A-Za-z0-9.@_-])(?:https?://)?(?:$HOST|youtu\\.be)/[^\\s<>\"']+",
        RegexOption.IGNORE_CASE
    )
    private val shortLink = Regex("^(?:https?://)?youtu\\.be/($ID)(?![A-Za-z0-9_-])", RegexOption.IGNORE_CASE)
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
            val url = if (raw.startsWith("http", ignoreCase = true)) raw else "https://$raw"
            return Match(url, kind)
        }
        return null
    }

    fun isVideoLink(text: CharSequence?): Boolean = find(text) != null

    private fun kindOf(raw: String): Kind? = when {
        shortLink.containsMatchIn(raw) -> Kind.SHORT_LINK
        watch.containsMatchIn(raw) -> Kind.WATCH
        else -> pathForms.entries.firstOrNull { it.value.containsMatchIn(raw) }?.key
    }
}
