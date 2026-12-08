package com.kreativekoala.scribeai.retention

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RetentionFlagsTest {
    private val hour = 3_600_000L
    private val all = RetentionFlag.values().toSet()

    private fun body(vararg pairs: Pair<String, String>) =
        """{"success":true,"data":{${pairs.joinToString(",") { "\"${it.first}\":${it.second}" }}}}"""

    @Test
    fun serverKeysAreTheFourNamesTheBackendSends() {
        assertEquals(
            listOf("retention_channel_follow", "retention_library", "retention_save_queue", "retention_share_card"),
            RetentionFlag.values().map { it.serverKey }
        )
    }

    @Test
    fun everythingIsOffByDefault() {
        assertEquals(emptySet<RetentionFlag>(), RetentionFlags.parse(null))
        assertEquals(emptySet<RetentionFlag>(), RetentionFlags.fresh(RetentionFlagSnapshot(), 1_000L))
        assertEquals(emptySet<RetentionFlag>(), RetentionFlags.resolve(RetentionFlagSnapshot(), 1_000L, emptyMap(), allowOverrides = true))
    }

    @Test
    fun brokenOrMissingBodiesLeaveEverythingOff() {
        listOf(null, "", "not json", "{}", """{"success":true}""", """{"data":null}""", """{"data":"x"}""", """{"data":[1]}""")
            .forEach { assertEquals(it, emptySet<RetentionFlag>(), RetentionFlags.parse(it)) }
    }

    @Test
    fun anOlderServerThatKnowsNoRetentionKeysSwitchesEverythingOff() {
        assertEquals(emptySet<RetentionFlag>(), RetentionFlags.parse(body("phone_calls" to "true", "learn" to "true")))
    }

    @Test
    fun onlyALiteralTrueSwitchesAFlagOn() {
        val parsed = RetentionFlags.parse(
            body(
                "retention_channel_follow" to "true",
                "retention_library" to "\"true\"",
                "retention_save_queue" to "1",
                "retention_share_card" to "\"yes\""
            )
        )
        assertEquals(setOf(RetentionFlag.CHANNEL_FOLLOW), parsed)
        assertEquals(all, RetentionFlags.parse(body(*RetentionFlag.values().map { it.serverKey to "true" }.toTypedArray())))
    }

    @Test
    fun aFlagTurnedOffOnTheServerIsOffAfterTheNextAnswer() {
        val on = RetentionFlags.parse(body("retention_library" to "true"))
        val off = RetentionFlags.parse(body("retention_library" to "false"))
        assertEquals(setOf(RetentionFlag.LIBRARY), on)
        assertEquals(emptySet<RetentionFlag>(), off)
    }

    @Test
    fun anAnswerIsTrustedFor24HoursAndNotLonger() {
        val s = RetentionFlagSnapshot(all, fetchedAtMs = 1_000_000L)
        assertEquals(all, RetentionFlags.fresh(s, 1_000_000L))
        assertEquals(all, RetentionFlags.fresh(s, 1_000_000L + 24 * hour))
        assertEquals(emptySet<RetentionFlag>(), RetentionFlags.fresh(s, 1_000_000L + 24 * hour + 1))
    }

    @Test
    fun anAnswerFromTheFutureOrWithoutATimeCountsAsOff() {
        assertEquals(emptySet<RetentionFlag>(), RetentionFlags.fresh(RetentionFlagSnapshot(all, 5_000L), 4_000L))
        assertEquals(emptySet<RetentionFlag>(), RetentionFlags.fresh(RetentionFlagSnapshot(all, 0L), 4_000L))
    }

    @Test
    fun overridesWorkInDebugBuildsOnlyAndReleaseIgnoresThem() {
        val stale = RetentionFlagSnapshot(emptySet(), 0L)
        val force = mapOf(RetentionFlag.LIBRARY to true)
        assertEquals(setOf(RetentionFlag.LIBRARY), RetentionFlags.resolve(stale, 10L, force, allowOverrides = true))
        assertEquals(emptySet<RetentionFlag>(), RetentionFlags.resolve(stale, 10L, force, allowOverrides = false))
        // an override can also force a server-on flag off
        val fresh = RetentionFlagSnapshot(setOf(RetentionFlag.LIBRARY), 10L)
        assertEquals(emptySet<RetentionFlag>(), RetentionFlags.resolve(fresh, 10L, mapOf(RetentionFlag.LIBRARY to false), allowOverrides = true))
        assertTrue(RetentionFlags.resolve(fresh, 10L, mapOf(RetentionFlag.LIBRARY to false), allowOverrides = false).contains(RetentionFlag.LIBRARY))
    }

    @Test
    fun isEnabledFollowsTheClockSoAKillSwitchTimeoutNeedsNoNewAnswer() {
        val saved = RetentionFlags.clock
        try {
            var now = 10_000_000L
            RetentionFlags.clock = { now }
            RetentionFlags.setForTest(setOf(RetentionFlag.SAVE_QUEUE), fetchedAtMs = now)
            assertTrue(RetentionFlags.isEnabled(RetentionFlag.SAVE_QUEUE))
            assertFalse(RetentionFlags.isEnabled(RetentionFlag.LIBRARY))
            now += 25 * hour
            assertFalse(RetentionFlags.isEnabled(RetentionFlag.SAVE_QUEUE))
        } finally {
            RetentionFlags.clock = saved
            RetentionFlags.setForTest(emptySet(), 0L)
        }
    }
}
