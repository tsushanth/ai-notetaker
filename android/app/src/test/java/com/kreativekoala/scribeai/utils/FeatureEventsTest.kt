package com.kreativekoala.scribeai.utils

import org.junit.Assert.assertEquals
import org.junit.Test

/** Feature events (2026-12-26): names the dashboard reads, and the document category that replaces any file detail. */
class FeatureEventsTest {

    @Test
    fun eventNamesAreStable() {
        assertEquals("recording_started", AnalyticsService.Event.RECORDING_STARTED.eventName)
        assertEquals("recording_finished", AnalyticsService.Event.RECORDING_FINISHED.eventName)
        assertEquals("pdf_uploaded", AnalyticsService.Event.PDF_UPLOADED.eventName)
        assertEquals("scan_captured", AnalyticsService.Event.SCAN_CAPTURED.eventName)
        assertEquals("meetings_opened", AnalyticsService.Event.MEETINGS_OPENED.eventName)
    }

    @Test
    fun documentKindIsAFixedCategory() {
        assertEquals("pdf", AnalyticsService.documentKind("application/pdf"))
        assertEquals("docx", AnalyticsService.documentKind("application/vnd.openxmlformats-officedocument.wordprocessingml.document"))
        assertEquals("pptx", AnalyticsService.documentKind("application/vnd.openxmlformats-officedocument.presentationml.presentation"))
        assertEquals("txt", AnalyticsService.documentKind("text/plain"))
        assertEquals("other", AnalyticsService.documentKind("image/png"))
        assertEquals("other", AnalyticsService.documentKind(null))
    }
}
