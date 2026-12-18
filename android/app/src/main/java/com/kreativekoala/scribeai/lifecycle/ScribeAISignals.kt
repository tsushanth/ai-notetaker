package com.kreativekoala.scribeai.lifecycle

import androidx.annotation.StringRes
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.utils.ErrorReportingService

/** Wire value of the `form` field; the server accepts exactly these families (plus pulse, intent, exit, uninstall_page, unused here). */
enum class FormFamily(val wire: String) { FRICTION("friction"), RETURN("return") }

class OptionDef(val id: String, @StringRes val label: Int)

/** One question with single-choice answers and an optional note. [trigger] is the id the server stores. */
class FormDef(
    val trigger: String,
    val family: FormFamily,
    @StringRes val question: Int,
    val options: List<OptionDef>,
    /** Total times this question may be shown on one phone, answered or not. */
    val maxShows: Int,
)

/**
 * ScribeAI's feedback questions. Asked only where the app has really failed the person (a YouTube link that gave no note,
 * a file or recording that did not upload, an AI result that did not come back) and on the first open after a long absence.
 * Option ids are the allow-list the server stores; the text shown is in strings.xml (every shipped language).
 */
object ScribeAISignals {
    const val TRIGGER_YOUTUBE = "youtube_failed"
    const val TRIGGER_UPLOAD = "upload_failed"
    const val TRIGGER_GENERATION = "generation_failed"
    const val TRIGGER_RETURN = "return_after_inactivity"

    /** Days away before the "welcome back" question may appear on the next open. */
    const val RETURN_AFTER_DAYS = 14L

    private val noResult = OptionDef("no_result", R.string.fb_opt_no_result)
    private val errorMessage = OptionDef("error_message", R.string.fb_opt_error_message)
    private val tooSlow = OptionDef("too_slow", R.string.fb_opt_too_slow)
    private val unsupported = OptionDef("unsupported", R.string.fb_opt_unsupported)
    private val other = OptionDef("other", R.string.fb_opt_other)

    val forms: List<FormDef> = listOf(
        FormDef(TRIGGER_YOUTUBE, FormFamily.FRICTION, R.string.fb_q_youtube, listOf(noResult, errorMessage, tooSlow, unsupported, other), maxShows = 2),
        FormDef(TRIGGER_UPLOAD, FormFamily.FRICTION, R.string.fb_q_upload, listOf(errorMessage, tooSlow, unsupported, other), maxShows = 2),
        FormDef(TRIGGER_GENERATION, FormFamily.FRICTION, R.string.fb_q_generation, listOf(noResult, errorMessage, tooSlow, other), maxShows = 2),
        FormDef(
            TRIGGER_RETURN, FormFamily.RETURN, R.string.fb_q_return,
            listOf(
                OptionDef("was_broken", R.string.fb_opt_was_broken), OptionDef("forgot", R.string.fb_opt_forgot),
                OptionDef("other_app", R.string.fb_opt_other_app), OptionDef("busy", R.string.fb_opt_busy),
            ),
            maxShows = 1,
        ),
    )

    fun form(trigger: String): FormDef? = forms.firstOrNull { it.trigger == trigger }

    // ---- which real failures may ask a question --------------------------------------------------------------------------

    /**
     * YouTube link failures worth a question: the product failed to give a note (no transcript, transcript error, server error,
     * app error, unknown). Not: the person's own mistakes (bad or refused link), usage allowances (the paywall flow owns those),
     * an expired session, "still writing", or no signal. A video with no captions at all counts: that is an empty result.
     */
    private val YOUTUBE_PROMPT_REASONS = setOf(
        "no_captions", "no_captions_too_long", "no_transcript", "video_unavailable", "transcript_error", "server_error", "app_error", "other",
    )

    fun youtubeReasonAsksQuestion(reason: String?): Boolean = reason != null && reason in YOUTUBE_PROMPT_REASONS

    /** The fixed vocabulary for `last_error` after a YouTube result: "yt_" + a reason from `VideoErrors.reasonOf`, or "yt_other". */
    fun youtubeErrorCode(reason: String): String = "yt_" + (reason.takeIf { it in YOUTUBE_REASONS } ?: "other")

    private val YOUTUBE_REASONS = setOf(
        "no_captions_too_long", "no_captions", "no_transcript", "video_unavailable", "daily_cap", "generate_cap", "other_cap", "paused", "pending",
        "transcript_error", "bad_link", "session", "refused_in_app", "timeout", "no_connection", "ssl", "network", "app_error", "rate_limit",
        "server_error", "other",
    )

    /** `last_error` for a handled failure in [flow]: the flow's enum name, lowercase (a fixed list of words), never a message. */
    fun errorCode(flow: ErrorReportingService.UserFlow): String = flow.name.lowercase()

    /** The question (if any) a handled failure in [flow] may raise. Sign-in, billing, sign-out and list-loading failures never ask. */
    fun triggerFor(flow: ErrorReportingService.UserFlow): String? = when (flow) {
        ErrorReportingService.UserFlow.RECORD_AUDIO, ErrorReportingService.UserFlow.UPLOAD_PDF, ErrorReportingService.UserFlow.SCAN_DOCUMENT,
        ErrorReportingService.UserFlow.UPLOAD_SLIDESHOW, ErrorReportingService.UserFlow.TRANSCRIPTION -> TRIGGER_UPLOAD
        ErrorReportingService.UserFlow.GENERATE_SUMMARY, ErrorReportingService.UserFlow.GENERATE_QUIZ, ErrorReportingService.UserFlow.GENERATE_FLASHCARDS,
        ErrorReportingService.UserFlow.GENERATE_PODCAST, ErrorReportingService.UserFlow.GENERATE_DIAGRAM, ErrorReportingService.UserFlow.GENERATE_INFOGRAPHIC,
        ErrorReportingService.UserFlow.GENERATE_MINDMAP, ErrorReportingService.UserFlow.READ_ALOUD, ErrorReportingService.UserFlow.CHAT_WITH_NOTE -> TRIGGER_GENERATION
        // YouTube failures ask from the one place that sees every result (AnalyticsService.trackYoutubeResult), with the reason.
        ErrorReportingService.UserFlow.YOUTUBE_LINK -> null
        else -> null
    }
}
