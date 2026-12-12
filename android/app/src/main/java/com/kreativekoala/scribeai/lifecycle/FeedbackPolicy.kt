package com.kreativekoala.scribeai.lifecycle

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.io.File

/** Hard limits. Same numbers as the ReadAloud build's UserSignalKit defaults; tests pin them. */
object FeedbackLimits {
    const val PROMPTS_PER_SESSION = 1
    const val MIN_DAYS_BETWEEN_PROMPTS = 3L
    /** After "Not now" the same question waits this long. */
    const val SNOOZE_DAYS = 14L
    /** Dismissals after which a question is never shown again. */
    const val MAX_DISMISSALS = 2
    /** No automatic prompt in the first seconds of a session. */
    const val QUIET_AFTER_SESSION_START_MS = 10_000L
    const val NOTE_MAX_CHARS = 500
}

data class FormState(val shows: Int = 0, val dismissals: Int = 0, val answered: Boolean = false, val snoozedUntil: Long = 0)

/** What the phone remembers about prompts. No answers are kept here (they go to the outbox and then away). */
data class FeedbackState(val lastPromptAt: Long = 0, val dontAskAgain: Boolean = false, val forms: Map<String, FormState> = emptyMap()) {
    fun form(trigger: String): FormState = forms[trigger] ?: FormState()
    fun with(trigger: String, f: FormState) = copy(forms = forms + (trigger to f))

    fun toJson(): String = JsonObject().apply {
        addProperty("last", lastPromptAt); addProperty("never", dontAskAgain)
        add("forms", JsonObject().also { fo ->
            forms.forEach { (k, v) ->
                fo.add(k, JsonObject().apply { addProperty("s", v.shows); addProperty("d", v.dismissals); addProperty("a", v.answered); addProperty("u", v.snoozedUntil) })
            }
        })
    }.toString()

    companion object {
        fun fromJson(s: String): FeedbackState? = try {
            val o = JsonParser.parseString(s).asJsonObject
            val forms = HashMap<String, FormState>()
            o.getAsJsonObject("forms")?.entrySet()?.forEach { (k, v) ->
                val f = v.asJsonObject
                forms[k] = FormState(f.get("s")?.asInt ?: 0, f.get("d")?.asInt ?: 0, f.get("a")?.asBoolean ?: false, f.get("u")?.asLong ?: 0)
            }
            FeedbackState(o.get("last")?.asLong ?: 0, o.get("never")?.asBoolean ?: false, forms)
        } catch (e: Exception) {
            null
        }
    }
}

/** In-memory facts about the current app session. */
data class SessionState(val startedAt: Long, val promptsShown: Int = 0, val promptActive: Boolean = false)

enum class DenyReason { UNKNOWN_FORM, DONT_ASK_AGAIN, ANSWERED, NEVER_AGAIN, MAX_SHOWS, SNOOZED, PROMPT_ACTIVE, SESSION_LIMIT, GLOBAL_SPACING, SESSION_QUIET, BUSY }

sealed class Decision {
    object Allow : Decision()
    data class Deny(val reason: DenyReason) : Decision()
}

/** The decision: may this question be shown now? Pure and deterministic; the first failing rule wins. */
object FeedbackPolicy {
    fun decide(now: Long, form: FormDef?, state: FeedbackState, session: SessionState, busy: Boolean): Decision {
        if (form == null) return Decision.Deny(DenyReason.UNKNOWN_FORM)
        if (state.dontAskAgain) return Decision.Deny(DenyReason.DONT_ASK_AGAIN)
        val fs = state.form(form.trigger)
        if (fs.answered) return Decision.Deny(DenyReason.ANSWERED)
        if (fs.dismissals >= FeedbackLimits.MAX_DISMISSALS) return Decision.Deny(DenyReason.NEVER_AGAIN)
        if (fs.shows >= form.maxShows) return Decision.Deny(DenyReason.MAX_SHOWS)
        if (now < fs.snoozedUntil) return Decision.Deny(DenyReason.SNOOZED)
        if (session.promptActive) return Decision.Deny(DenyReason.PROMPT_ACTIVE)
        if (session.promptsShown >= FeedbackLimits.PROMPTS_PER_SESSION) return Decision.Deny(DenyReason.SESSION_LIMIT)
        // A timestamp in the future (clock set back) counts as "just now": the safe direction.
        if (state.lastPromptAt > 0 && elapsed(now, state.lastPromptAt) < FeedbackLimits.MIN_DAYS_BETWEEN_PROMPTS * MS_PER_DAY) return Decision.Deny(DenyReason.GLOBAL_SPACING)
        if (elapsed(now, session.startedAt) < FeedbackLimits.QUIET_AFTER_SESSION_START_MS) return Decision.Deny(DenyReason.SESSION_QUIET)
        if (busy) return Decision.Deny(DenyReason.BUSY)
        return Decision.Allow
    }

    private fun elapsed(now: Long, t: Long) = if (t > now) 0L else now - t
}

interface FeedbackStore {
    fun load(): FeedbackState
    fun save(state: FeedbackState)
    fun clear()
}

class InMemoryFeedbackStore(var state: FeedbackState = FeedbackState()) : FeedbackStore {
    override fun load() = state
    override fun save(state: FeedbackState) { this.state = state }
    override fun clear() { state = FeedbackState() }
}

class FileFeedbackStore(private val file: File) : FeedbackStore {
    override fun load(): FeedbackState = try {
        if (file.exists()) FeedbackState.fromJson(file.readText()) ?: FeedbackState() else FeedbackState()
    } catch (e: Exception) {
        FeedbackState()
    }

    override fun save(state: FeedbackState) {
        try { file.writeText(state.toJson()) } catch (_: Exception) {}
    }

    override fun clear() {
        try { file.delete() } catch (_: Exception) {}
    }
}
