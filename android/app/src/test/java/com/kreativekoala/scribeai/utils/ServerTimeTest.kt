package com.kreativekoala.scribeai.utils

import com.kreativekoala.scribeai.ui.screens.formatDate
import com.kreativekoala.scribeai.ui.screens.formatNoteDate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import java.util.TimeZone

class ServerTimeTest {
    private val pacific = TimeZone.getTimeZone("America/Los_Angeles")
    private val india = TimeZone.getTimeZone("Asia/Kolkata")
    private val saved = Locale.getDefault()

    @Before fun english() = Locale.setDefault(Locale.US)
    @After fun restore() = Locale.setDefault(saved)

    @Test fun everyServerSpellingIsTheSameMoment() {
        val moment = Instant.parse("2026-12-15T01:15:00Z")
        for (text in listOf("2026-12-15T01:15:00Z", "2026-12-15T01:15:00", "2026-12-15T01:15:00+00:00", "2026-12-15 01:15:00+00",
            "2026-12-15T06:45:00+05:30")) assertEquals(text, moment, ServerTime.parse(text))
        assertEquals(moment.plusNanos(123_456_000), ServerTime.parse("2026-12-15T01:15:00.123456+00:00"))
        for (bad in listOf(null, "", "soon", "2026-12-15")) assertNull(ServerTime.parse(bad))
    }

    @Test fun aNoteMadeAt515PacificSaysSo() {
        val server = "2026-12-15T01:15:00.123456+00:00"
        assertEquals("Dec 14, 2026 at 5:15 PM", formatNoteDate(server, pacific).replace(' ', ' '))
        assertEquals("Dec 14", formatDate(server, pacific))
        assertEquals("Dec 15", formatDate(server, india))
        // Summer time is applied for the date of the note, not for today.
        assertEquals("Jul 1, 2026 at 6:15 PM", formatNoteDate("2026-07-02T01:15:00Z", pacific).replace(' ', ' '))
    }

    @Test fun aTextThatIsNotATimeIsShownAsItIs() {
        assertEquals("", formatDate("", pacific))
        assertEquals("soon", formatNoteDate("soon", pacific))
    }

    @Test fun todayAndYesterdayFollowTheLocalCalendar() {
        val zone = ZoneId.of("America/Los_Angeles")
        val now = Instant.parse("2027-01-01T18:00:00Z") // Jan 1, 10:00
        assertEquals(0L, ServerTime.daysAgo("2027-01-01T08:30:00Z", now, zone))
        assertEquals(1L, ServerTime.daysAgo("2027-01-01T07:30:00Z", now, zone)) // Dec 31, 23:30: across the year end too
        assertEquals(2L, ServerTime.daysAgo("2026-12-31T07:30:00Z", now, zone))
        assertNull(ServerTime.daysAgo("", now, zone))
    }

    @Test fun anOldWelcomeNoteStampIsReadInThePhonesZone() {
        val zone = ZoneId.of("America/Los_Angeles")
        assertEquals("2026-12-15T01:15:00Z", ServerTime.localStampToUtc("2026-12-14T17:15:00", zone))
        assertEquals("2026-12-15T01:15:00Z", ServerTime.localStampToUtc("2026-12-15T01:15:00Z", zone))
        assertEquals("", ServerTime.localStampToUtc("", zone))
    }
}
