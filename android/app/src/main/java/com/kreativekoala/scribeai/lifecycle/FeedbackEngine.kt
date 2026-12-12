package com.kreativekoala.scribeai.lifecycle

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.io.File
import java.time.Instant
import java.time.ZoneOffset

/** The one question on screen. Exactly one of answer / dismiss / dontAskAgain / ignore takes effect; later calls do nothing. */
class PromptHandle internal constructor(val form: FormDef, private val engine: FeedbackEngine) {
    @Volatile private var done = false
    private fun once(block: () -> Unit) { synchronized(this) { if (done) return; done = true }; block() }

    /** [chipId] must be one of the form's option ids; the note is optional, trimmed and capped. Returns false if refused. */
    fun answer(chipId: String, note: String?): Boolean {
        if (form.options.none { it.id == chipId }) return false
        once { engine.recordAnswer(form, chipId, note) }
        return true
    }
    fun dismiss() = once { engine.recordDismiss(form, never = false) }
    fun dontAskAgain() = once { engine.recordDismiss(form, never = true) }
    /** The app went to the background with the question open: counted as shown, not as a refusal. */
    fun ignore() = once { engine.recordIgnored(form) }
}

/** What goes into the "answer" body besides the choice. All short ids or numbers; no free text except the optional [note]. */
data class AnswerContext(val sigId: String, val appVersion: String, val osSdk: Int, val locale: String, val daysSinceInstall: Long, val screen: String?, val error: String?)

object FeedbackWire {
    /** Keys the server's ingest function reads for an answer. A unit test pins this list. */
    val ANSWER_KEYS = setOf("type", "app", "form", "trigger", "answer", "days_bucket", "app_version", "os_sdk", "locale", "ctx", "note", "sig_id")
    val EVENT_KEYS = setOf("type", "app", "form", "trigger", "event", "day", "n")

    fun daysBucket(days: Long): String = when {
        days <= 0 -> "0"
        days == 1L -> "1"
        days <= 3 -> "2-3"
        days <= 7 -> "4-7"
        days <= 14 -> "8-14"
        days <= 30 -> "15-30"
        else -> "31+"
    }

    fun answer(form: FormDef, chipId: String, note: String?, c: AnswerContext): String = JsonObject().apply {
        addProperty("type", "answer"); addProperty("app", HeartbeatPayload.APP)
        addProperty("form", form.family.wire); addProperty("trigger", form.trigger)
        add("answer", JsonArray().apply { add(chipId) })
        addProperty("days_bucket", daysBucket(c.daysSinceInstall))
        addProperty("app_version", c.appVersion.take(32)); addProperty("os_sdk", c.osSdk); addProperty("locale", c.locale.take(8))
        val ctx = JsonObject()
        LifecycleIds.clean(c.screen)?.let { ctx.addProperty("screen", it) }
        LifecycleIds.clean(c.error)?.let { ctx.addProperty("error", it) }
        if (ctx.size() > 0) add("ctx", ctx)
        note?.trim()?.take(FeedbackLimits.NOTE_MAX_CHARS)?.takeIf { it.isNotEmpty() }?.let { addProperty("note", it) }
        addProperty("sig_id", c.sigId)
    }.toString()

    /** Aggregate counter bump: no id, no text. event is shown | answered | dismissed | ignored. */
    fun event(form: FormDef, event: String, nowMs: Long): String = JsonObject().apply {
        addProperty("type", "event"); addProperty("app", HeartbeatPayload.APP)
        addProperty("form", form.family.wire); addProperty("trigger", form.trigger)
        addProperty("event", event)
        addProperty("day", Instant.ofEpochMilli(nowMs).atZone(ZoneOffset.UTC).toLocalDate().toString())
        addProperty("n", 1)
    }.toString()
}

/**
 * Bodies waiting to be sent, kept in a small file so an answer given offline is not lost. At most [MAX_ITEMS], older than
 * [EXPIRY_DAYS] dropped. Flushed off the main thread; stops at the first "try later"; a refused (4xx) item is removed.
 */
class FeedbackOutbox(private val file: File?, private val send: (String) -> SendOutcome) {
    private class Item(val body: String, val at: Long)
    private val lock = Any()
    private var items: MutableList<Item> = load()

    val size: Int get() = synchronized(lock) { items.size }

    fun enqueue(body: String, nowMs: Long) = synchronized(lock) {
        items.add(Item(body, nowMs))
        while (items.size > MAX_ITEMS) items.removeAt(0)
        persist()
    }

    fun flush(nowMs: Long) {
        val batch = synchronized(lock) {
            items.removeAll { nowMs - it.at > EXPIRY_DAYS * MS_PER_DAY }
            persist(); items.toList()
        }
        for (item in batch) {
            val outcome = try { send(item.body) } catch (_: Throwable) { SendOutcome.RETRY_LATER }
            if (outcome == SendOutcome.RETRY_LATER) return
            synchronized(lock) { items.remove(item); persist() }
        }
    }

    fun clear() = synchronized(lock) { items.clear(); try { file?.delete() } catch (_: Exception) {} }

    private fun persist() {
        val f = file ?: return
        try {
            f.writeText(JsonArray().also { a -> items.forEach { i -> a.add(JsonObject().apply { addProperty("b", i.body); addProperty("t", i.at) }) } }.toString())
        } catch (_: Exception) {}
    }

    private fun load(): MutableList<Item> = try {
        val f = file
        if (f != null && f.exists()) JsonParser.parseString(f.readText()).asJsonArray.map { e -> e.asJsonObject.let { Item(it.get("b").asString, it.get("t").asLong) } }.toMutableList()
        else mutableListOf()
    } catch (e: Exception) {
        mutableListOf()
    }

    companion object {
        const val MAX_ITEMS = 20
        const val EXPIRY_DAYS = 14L
    }
}

/**
 * Decides, records and queues. Pure apart from its injected store, outbox and clock, so the JVM tests drive all of it.
 * Nothing here knows about Android; [FeedbackPrompts] connects it to the UI.
 */
class FeedbackEngine(
    private val store: FeedbackStore,
    private val outbox: FeedbackOutbox,
    private val context: () -> AnswerContext,
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val forms: List<FormDef> = ScribeAISignals.forms,
) {
    private val lock = Any()
    private var session = SessionState(startedAt = clock())

    fun onSessionStart() = synchronized(lock) { session = SessionState(startedAt = clock()) }

    /** Null = nothing to show (denied by the policy). A granted handle counts as one show. */
    fun request(trigger: String, busy: Boolean): PromptHandle? = synchronized(lock) {
        val now = clock()
        val form = forms.firstOrNull { it.trigger == trigger }
        val state = store.load()
        if (FeedbackPolicy.decide(now, form, state, session, busy) != Decision.Allow || form == null) return null
        store.save(state.copy(lastPromptAt = now).with(form.trigger, state.form(form.trigger).let { it.copy(shows = it.shows + 1) }))
        session = session.copy(promptsShown = session.promptsShown + 1, promptActive = true)
        outbox.enqueue(FeedbackWire.event(form, "shown", now), now)
        PromptHandle(form, this)
    }

    internal fun recordAnswer(form: FormDef, chipId: String, note: String?) = synchronized(lock) {
        val now = clock()
        store.save(store.load().let { it.with(form.trigger, it.form(form.trigger).copy(answered = true)) })
        session = session.copy(promptActive = false)
        outbox.enqueue(FeedbackWire.answer(form, chipId, note, context()), now)
        outbox.enqueue(FeedbackWire.event(form, "answered", now), now)
    }

    internal fun recordDismiss(form: FormDef, never: Boolean) = synchronized(lock) {
        val now = clock()
        store.save(store.load().let {
            val f = it.form(form.trigger)
            it.copy(dontAskAgain = it.dontAskAgain || never)
                .with(form.trigger, f.copy(dismissals = f.dismissals + 1, snoozedUntil = now + FeedbackLimits.SNOOZE_DAYS * MS_PER_DAY))
        })
        session = session.copy(promptActive = false)
        outbox.enqueue(FeedbackWire.event(form, "dismissed", now), now)
    }

    internal fun recordIgnored(form: FormDef) = synchronized(lock) {
        session = session.copy(promptActive = false)
        outbox.enqueue(FeedbackWire.event(form, "ignored", clock()), clock())
    }

    /** Off the main thread. */
    fun flush() = outbox.flush(clock())

    /** Consent withdrawn: forget prompt history and anything still waiting to be sent. */
    fun wipe() = synchronized(lock) { store.clear(); outbox.clear() }
}
