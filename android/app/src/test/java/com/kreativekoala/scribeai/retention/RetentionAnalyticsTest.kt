package com.kreativekoala.scribeai.retention

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.ZoneId
import java.time.ZoneOffset

class RetentionAnalyticsTest {
    private val sent = mutableListOf<Pair<String, Map<String, Any>>>()
    private val original = RetentionAnalytics.sink

    @Before fun capture() { RetentionAnalytics.sink = { n, p -> sent += n to p } }
    @After fun restore() { RetentionAnalytics.sink = original }

    @Test
    fun eventNamesFollowTheRtConvention() {
        assertEquals("rt_follow_added", RetentionAnalytics.eventName("follow", "added"))
        assertEquals("rt_digest_sent", RetentionAnalytics.eventName("digest", "sent"))
        assertEquals("rt_library_opened", RetentionAnalytics.eventName("library", "opened"))
        assertEquals("rt_queue_saved", RetentionAnalytics.eventName("queue", "saved"))
        assertEquals("rt_share_clicked", RetentionAnalytics.eventName("share", "clicked"))
        // anything unusual is squashed to lower case letters, digits and underscores
        assertEquals("rt_my_feature_step_1", RetentionAnalytics.eventName(" My-Feature ", "Step 1"))
    }

    @Test
    fun aSuccessCarriesOkTrueAndNoError() {
        trackFeature("follow", "added", ok = true, error = "ignored")
        val (name, props) = sent.single()
        assertEquals("rt_follow_added", name)
        assertEquals(mapOf("feature" to "follow", "step" to "added", "ok" to true), props)
    }

    @Test
    fun aFailureCarriesOkFalseAndAShortSafeCode() {
        trackFeature("queue", "saved", ok = false, error = "HTTP 500: https://x.example/?token=abc")
        val props = sent.single().second
        assertEquals(false, props["ok"])
        val err = props["error"] as String
        assertTrue(err, err.matches(Regex("[a-z0-9_.:-]{1,64}")))
        assertFalse(err.contains("/"))
        assertFalse(err.contains(" "))
    }

    @Test
    fun aFailureWithoutAReasonSaysUnknown() {
        trackFeature("share", "clicked", ok = false)
        assertEquals("unknown", sent.single().second["error"])
    }

    @Test
    fun informationalStepsHaveNoOk() {
        trackFeature("library", "opened")
        assertFalse(sent.single().second.containsKey("ok"))
        assertFalse(sent.single().second.containsKey("error"))
    }

    @Test
    fun extraCannotOverwriteTheFixedKeys() {
        trackFeature("digest", "sent", ok = true, extra = mapOf("source" to "digest", "ok" to false, "feature" to "evil"))
        val props = sent.single().second
        assertEquals(true, props["ok"])
        assertEquals("digest", props["feature"])
        assertEquals("digest", props["source"])
    }

    @Test
    fun aBrokenSinkNeverBreaksTheFeature() {
        RetentionAnalytics.sink = { _, _ -> throw IllegalStateException("boom") }
        trackFeature("follow", "added", ok = true) // must not throw
    }

    @Test
    fun reasonUsesTheClassNameNeverTheMessage() {
        assertEquals("illegalstateexception", RetentionAnalytics.reason(IllegalStateException("secret@example.com")))
    }

    // ---- core events

    @Test
    fun appOpenCountsCalendarDaysOnThePhonesClock() {
        val utc: ZoneId = ZoneOffset.UTC
        val day = 86_400_000L
        val install = 10 * day + 23 * 3_600_000L          // day 10, 23:00
        val lastOpen = install + 2 * 3_600_000L           // day 11, 01:00
        val now = lastOpen + 1 * day + 3_600_000L         // day 12, 02:00
        val p = CoreEvents.appOpenProps(sessionNumber = 4, installMs = install, lastOpenMs = lastOpen, nowMs = now, zone = utc)
        assertEquals(2, p["days_since_install"])
        assertEquals(1, p["days_since_last_open"])
        assertEquals(4, p["session_number"])
    }

    @Test
    fun firstOpenEverHasMinusOneDaysSinceLastOpen() {
        val p = CoreEvents.appOpenProps(1, installMs = 5_000L, lastOpenMs = 0L, nowMs = 5_000L, zone = ZoneOffset.UTC)
        assertEquals(-1, p["days_since_last_open"])
        assertEquals(0, p["days_since_install"])
    }

    @Test
    fun clockGoingBackNeverGivesNegativeDays() {
        assertEquals(0, CoreEvents.calendarDays(10 * 86_400_000L, 2 * 86_400_000L, ZoneOffset.UTC))
    }

    @Test
    fun summaryEventShapes() {
        assertEquals(mapOf("source_type" to "youtube", "entry_source" to "share"), CoreEvents.summaryStartedProps("youtube", "share"))
        assertEquals(mapOf("source_type" to "youtube", "entry_source" to "share"), CoreEvents.summaryCompletedProps("youtube", "share"))
        val failed = CoreEvents.summaryFailedProps("youtube", "paste", "NO_CAPTIONS", 422)
        assertEquals("no_captions", failed["reason"])
        assertEquals(422, failed["status"])
        assertFalse(CoreEvents.summaryFailedProps("youtube", "paste", "timeout", null).containsKey("status"))
        assertEquals(listOf("app_open", "summary_started", "summary_completed", "summary_failed", "summary_pending"),
            listOf(CoreEvents.APP_OPEN, CoreEvents.SUMMARY_STARTED, CoreEvents.SUMMARY_COMPLETED, CoreEvents.SUMMARY_FAILED, CoreEvents.SUMMARY_PENDING))
    }
}
