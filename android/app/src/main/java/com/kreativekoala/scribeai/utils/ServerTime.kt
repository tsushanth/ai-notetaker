package com.kreativekoala.scribeai.utils

import java.text.SimpleDateFormat
import java.time.Instant
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeFormatterBuilder
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Server times are UTC ("2026-12-15T01:15:00.123+00:00", "...Z", or no zone at all). Everything shown to the user goes
 * through here so it appears in the phone's time zone.
 */
object ServerTime {
    private val FORMAT: DateTimeFormatter = DateTimeFormatterBuilder()
        .append(DateTimeFormatter.ISO_LOCAL_DATE_TIME)
        .optionalStart().appendOffset("+HH:mm", "Z").optionalEnd()
        .toFormatter(Locale.ROOT)

    /** The moment [text] names, or null if it is not a date and time. A time without a zone is UTC. */
    fun parse(text: String?): Instant? = try {
        when (val parsed = FORMAT.parseBest(text.orEmpty().trim().replace(' ', 'T'), OffsetDateTime::from, LocalDateTime::from)) {
            is OffsetDateTime -> parsed.toInstant()
            is LocalDateTime -> parsed.toInstant(ZoneOffset.UTC)
            else -> null
        }
    } catch (_: Exception) {
        null
    }

    /** [text] written with a SimpleDateFormat [pattern] in [zone]; [text] itself if it cannot be read. */
    fun format(text: String, pattern: String, zone: TimeZone = TimeZone.getDefault(), locale: Locale = Locale.getDefault()): String {
        val moment = parse(text) ?: return text
        return SimpleDateFormat(pattern, locale).apply { timeZone = zone }.format(Date.from(moment))
    }

    /** Whole calendar days between [text] and [now] in [zone] (0 = today, 1 = yesterday), or null if it cannot be read. */
    fun daysAgo(text: String, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): Long? {
        val moment = parse(text) ?: return null
        return now.atZone(zone).toLocalDate().toEpochDay() - moment.atZone(zone).toLocalDate().toEpochDay()
    }

    /** Turns a time written in the phone's own zone without saying so into UTC. A text that names its zone is unchanged. */
    fun localStampToUtc(text: String, zone: ZoneId = ZoneId.systemDefault()): String = try {
        LocalDateTime.parse(text).atZone(zone).toInstant().toString()
    } catch (_: Exception) {
        text
    }
}
