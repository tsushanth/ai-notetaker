package com.kreativekoala.scribeai.utils

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FreeTierErrorsTest {

    private companion object {
        val FALLBACK: () -> String = { "fallback text" }
        const val ALLOWANCE_TEXT = "You have used today's 5 free new sources. Upgrade to Pro for more, or come back in about 5 hours."
    }

    @Test
    fun usesServerMessageFromErrorField() {
        val body = """{"success":false,"error":"You have reached today's limit of 60 AI generations. It resets on a rolling 24-hour basis, so please try again later.","code":"DAILY_LIMIT_REACHED","details":{"upgradeRequired":false}}"""
        assertEquals(
            "You have reached today's limit of 60 AI generations. It resets on a rolling 24-hour basis, so please try again later.",
            FreeTierErrors.dailyLimitMessage(body, FALLBACK)
        )
    }

    @Test
    fun usesMessageFieldWhenNoErrorField() {
        assertEquals("Slow down", FreeTierErrors.dailyLimitMessage("""{"message":"Slow down"}""", FALLBACK))
    }

    @Test
    fun fallsBackToPlainDefaultForMissingOrBadBodies() {
        listOf(null, "", "not json", "[]", "{}", """{"error":""}""", """{"error":{"a":1}}""").forEach {
            assertEquals(FALLBACK(), FreeTierErrors.dailyLimitMessage(it, FALLBACK))
        }
    }

    @Test
    fun ignoresAbsurdlyLongServerMessages() {
        val body = """{"error":"${"x".repeat(400)}"}"""
        assertEquals(FALLBACK(), FreeTierErrors.dailyLimitMessage(body, FALLBACK))
    }

    @Test
    fun defaultMessageIsPlainAsciiAndNeverSaysUpgrade() {
        // The default text lives in string resources; read the English source straight from the XML.
        val xml = java.io.File("src/main/res/values/strings_sweep.xml").readText()
        val m = Regex("""<string name="error_daily_limit">(.*?)</string>""").find(xml)!!.groupValues[1].replace("\\'", "'")
        assertFalse(m.contains("upgrade", ignoreCase = true))
        assertTrue(m.all { it.code < 128 })
        assertEquals("You've reached today's daily limit. Please come back tomorrow.", m)
    }

    // ---- Upgrade wording is shown only when the server says upgradeRequired ----

    /** What the server sends a non-paying user at the free daily allowance (freeTierLimits.js limitResponse with `upgrade`). */
    private fun allowanceBody(
        message: String = ALLOWANCE_TEXT,
        details: String = """{"scope":"upload","limit":5,"used":5,"retryAfterSeconds":18000,"upgradeRequired":true,"feature":"upload","reason":"daily_allowance_reached","proLimit":40}"""
    ) = """{"success":false,"error":"$message","code":"DAILY_LIMIT_REACHED","details":$details}"""

    private fun offers(): Pair<MutableList<UpgradeOffer>, (UpgradeOffer) -> Unit> {
        val seen = mutableListOf<UpgradeOffer>()
        return seen to { o: UpgradeOffer -> seen.add(o); Unit }
    }

    @Test
    fun serverTextThatPushesAnUpgradeIsReplacedUnlessTheServerSaysUpgradeRequired() {
        val (seen, onUpgrade) = offers()
        // No details (an older server), upgradeRequired false (a paying user at their cap, an abuse cap), or not a boolean true.
        listOf(
            """{"error":"Daily limit reached. Upgrade to Pro for more."}""",
            """{"message":"Subscribe to continue"}""",
            """{"error":"This needs a premium plan"}""",
            """{"error":"Upgrade to Pro for more.","code":"DAILY_LIMIT_REACHED"}""",
            allowanceBody(details = """{"scope":"upload","limit":40,"used":40,"upgradeRequired":false}"""),
            allowanceBody(details = """{"upgradeRequired":"true"}"""),
            allowanceBody(details = """{"upgradeRequired":1}"""),
            allowanceBody(details = """{"upgradeRequired":null}"""),
            allowanceBody(details = """"upgradeRequired""""),
            allowanceBody(details = "[]"),
            // upgradeRequired on another code (the Pro-feature gate) is not a daily allowance.
            """{"error":"Podcasts requires a premium subscription","code":"SUBSCRIPTION_REQUIRED","details":{"feature":"podcast","upgradeRequired":true}}"""
        ).forEach {
            assertEquals(it, FALLBACK(), FreeTierErrors.limitMessageAndOffer(it, FALLBACK, onUpgrade))
        }
        assertTrue("no upgrade offer without upgradeRequired", seen.isEmpty())

        // The same wording with upgradeRequired true is shown as the server wrote it.
        assertEquals(ALLOWANCE_TEXT, FreeTierErrors.limitMessageAndOffer(allowanceBody(), FALLBACK, onUpgrade))
    }

    @Test
    fun parsesAResponseWithDetails() {
        val limit = FreeTierErrors.parse(allowanceBody())
        assertEquals(ALLOWANCE_TEXT, limit.message)
        assertTrue(limit.upgradeRequired)
        assertEquals("upload", limit.feature)
    }

    @Test
    fun parsesAResponseWithoutDetails() {
        val limit = FreeTierErrors.parse("""{"success":false,"error":"You have reached today's limit of 60 AI generations.","code":"DAILY_LIMIT_REACHED"}""")
        assertEquals("You have reached today's limit of 60 AI generations.", limit.message)
        assertFalse(limit.upgradeRequired)
        assertNull(limit.feature)
        listOf(null, "", "not json", "[]", "{}").forEach {
            assertEquals(FreeTierErrors.DailyLimit(null, false, null), FreeTierErrors.parse(it))
        }
    }

    @Test
    fun featureFallsBackToScopeWhenTheServerSendsNoFeature() {
        val limit = FreeTierErrors.parse(allowanceBody(details = """{"scope":"ai_generations","upgradeRequired":true}"""))
        assertTrue(limit.upgradeRequired)
        assertEquals("ai_generations", limit.feature)
    }

    @Test
    fun unknownExtraFieldsAreIgnored() {
        val body = """{"success":false,"error":"$ALLOWANCE_TEXT","code":"DAILY_LIMIT_REACHED","requestId":"abc","retryable":false,"extra":{"a":[1,2]},"details":{"upgradeRequired":true,"feature":"upload","reason":"daily_allowance_reached","proLimit":40,"somethingNew":{"x":1},"list":[true]}}"""
        assertEquals(FreeTierErrors.DailyLimit(ALLOWANCE_TEXT, true, "upload"), FreeTierErrors.parse(body))
        val plain = """{"error":"Slow down","code":"DAILY_LIMIT_REACHED","somethingNew":7,"details":{"upgradeRequired":false,"other":"y"}}"""
        assertEquals(FreeTierErrors.DailyLimit("Slow down", false, null), FreeTierErrors.parse(plain))
    }

    @Test
    fun upgradeRequiredTrueOpensThePaywallPath() {
        val (seen, onUpgrade) = offers()
        assertEquals(ALLOWANCE_TEXT, FreeTierErrors.limitMessageAndOffer(allowanceBody(), FALLBACK, onUpgrade))
        assertEquals(listOf(UpgradeOffer(ALLOWANCE_TEXT, "upload")), seen)
        // The Go Pro screen opened from this offer is recorded with a source naming the allowance and the feature.
        assertEquals("daily_allowance_upload", seen.single().paywallSource)

        // Callers that pass nothing reach the host that shows the dialog.
        UpgradePrompts.clear()
        val ai = allowanceBody(
            message = "You have used today's 10 free AI actions. Upgrade to Pro for more, or come back tomorrow.",
            details = """{"scope":"ai_generations","upgradeRequired":true,"feature":"ai_generations","reason":"daily_allowance_reached","proLimit":60}"""
        )
        FreeTierErrors.dailyLimitMessage(ai, FALLBACK)
        assertEquals("daily_allowance_ai_generations", UpgradePrompts.pending.value?.paywallSource)
        assertEquals("You have used today's 10 free AI actions. Upgrade to Pro for more, or come back tomorrow.", UpgradePrompts.pending.value?.message)
        UpgradePrompts.clear()
        assertNull(UpgradePrompts.pending.value)

        // A caller that builds its own text (scan) makes the same offer.
        FreeTierErrors.offerUpgradeIfRequired(allowanceBody(), onUpgrade)
        assertEquals(2, seen.size)
    }

    @Test
    fun upgradeRequiredFalseKeepsThePlainMessageAndOpensNothing() {
        val (seen, onUpgrade) = offers()
        UpgradePrompts.clear()
        val paidAtCap = """{"success":false,"error":"You have reached today's limit of 40 uploads. You can try again in about 5 hours.","code":"DAILY_LIMIT_REACHED","details":{"scope":"upload","limit":40,"used":40,"retryAfterSeconds":18000,"upgradeRequired":false}}"""
        assertEquals(
            "You have reached today's limit of 40 uploads. You can try again in about 5 hours.",
            FreeTierErrors.limitMessageAndOffer(paidAtCap, FALLBACK, onUpgrade)
        )
        FreeTierErrors.offerUpgradeIfRequired(paidAtCap, onUpgrade)
        // Default callers: nothing is queued for the dialog either.
        FreeTierErrors.dailyLimitMessage(paidAtCap, FALLBACK)
        FreeTierErrors.dailyLimitMessage("""{"error":"Slow down"}""", FALLBACK)
        FreeTierErrors.dailyLimitMessage(null, FALLBACK)
        assertTrue(seen.isEmpty())
        assertNull(UpgradePrompts.pending.value)
    }

    @Test
    fun anAllowanceResponseWithUnusableTextStillOffersTheUpgrade() {
        val (seen, onUpgrade) = offers()
        val long = allowanceBody(message = "x".repeat(400))
        assertEquals(FALLBACK(), FreeTierErrors.limitMessageAndOffer(long, FALLBACK, onUpgrade))
        assertEquals("upload", seen.single().feature)
    }

    @Test
    fun theFeatureIsCleanedForAnalytics() {
        assertEquals("upload", UpgradeOffer.cleanFeature("upload"))
        assertEquals("ai_generations", UpgradeOffer.cleanFeature(" AI generations! "))
        assertEquals("unknown", UpgradeOffer.cleanFeature(null))
        assertEquals("unknown", UpgradeOffer.cleanFeature("  "))
        assertEquals(40, UpgradeOffer.cleanFeature("a".repeat(100)).length)
    }

    @Test
    fun theFailureForALimitSaysWhetherTheGoProDialogWasQueued() {
        val (seen, onUpgrade) = offers()
        // Free daily allowance: the server's text, the offer is queued, and the failure knows the dialog shows it.
        val allowance = FreeTierErrors.dailyLimitException(allowanceBody(), FALLBACK, onUpgrade)
        assertEquals(ALLOWANCE_TEXT, allowance.message)
        assertTrue(allowance.upgradeOffered)
        assertEquals(1, seen.size)
        // The older plain limit, an unreadable body and no body: the plain message, nothing queued.
        val plain = FreeTierErrors.dailyLimitException(
            """{"error":"You have reached today's limit of 40 uploads.","code":"DAILY_LIMIT_REACHED"}""", FALLBACK, onUpgrade
        )
        assertEquals("You have reached today's limit of 40 uploads.", plain.message)
        assertFalse(plain.upgradeOffered)
        listOf("not json", null).forEach {
            val e = FreeTierErrors.dailyLimitException(it, FALLBACK, onUpgrade)
            assertEquals(FALLBACK(), e.message)
            assertFalse(e.upgradeOffered)
        }
        assertEquals(1, seen.size)
        assertFalse(FreeTierErrors.DailyLimitException("x").upgradeOffered)
    }
}
