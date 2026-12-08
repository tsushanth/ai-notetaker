package com.kreativekoala.scribeai.retention

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDateTime
import java.time.LocalTime

class NotificationBudgetRulesTest {
    private val noon = LocalDateTime.of(2026, 12, 9, 12, 0)
    private fun env(
        flagOn: Boolean = true, permission: Boolean = true, blocked: Boolean = false, now: LocalDateTime = noon
    ) = BudgetEnv(flagOn, permission, blocked, now)

    private fun deny(state: BudgetState, source: NotificationSource, e: BudgetEnv) =
        BudgetRules.acquire(state, source, e).first.reason

    @Test
    fun grantedWhenEverythingAllowsIt() {
        val (d, s) = BudgetRules.acquire(BudgetState(), NotificationSource.FOLLOW, env())
        assertTrue(d.granted)
        assertNull(d.reason)
        assertEquals(1, s.grantsToday)
        assertEquals(1, s.streak(NotificationSource.FOLLOW))
        assertEquals("2026-12-09", s.lastGrantDay)
    }

    @Test
    fun aFlagThatIsOffOrStaleDeniesFirst() {
        assertEquals(DenyReason.FLAG_OFF, deny(BudgetState(masterOn = false), NotificationSource.DIGEST, env(flagOn = false)))
    }

    @Test
    fun masterAndSourceSwitchesAreHonoured() {
        assertEquals(DenyReason.MASTER_OFF, deny(BudgetState(masterOn = false), NotificationSource.FOLLOW, env()))
        val s = BudgetState(sourceOn = mapOf("follow" to false))
        assertEquals(DenyReason.SOURCE_OFF, deny(s, NotificationSource.FOLLOW, env()))
        // the other source is not affected
        assertTrue(BudgetRules.acquire(s, NotificationSource.DIGEST, env()).first.granted)
    }

    @Test
    fun noNotificationPermissionOrABlockedChannelDenies() {
        assertEquals(DenyReason.NO_PERMISSION, deny(BudgetState(), NotificationSource.FOLLOW, env(permission = false)))
        assertEquals(DenyReason.CHANNEL_BLOCKED, deny(BudgetState(), NotificationSource.FOLLOW, env(blocked = true)))
    }

    @Test
    fun quietHoursAre2100To0800DeviceLocal() {
        assertTrue(BudgetRules.isQuiet(LocalTime.of(21, 0)))
        assertTrue(BudgetRules.isQuiet(LocalTime.of(23, 59)))
        assertTrue(BudgetRules.isQuiet(LocalTime.of(0, 0)))
        assertTrue(BudgetRules.isQuiet(LocalTime.of(7, 59)))
        assertFalse(BudgetRules.isQuiet(LocalTime.of(8, 0)))
        assertFalse(BudgetRules.isQuiet(LocalTime.of(12, 0)))
        assertFalse(BudgetRules.isQuiet(LocalTime.of(20, 59)))
        assertEquals(DenyReason.QUIET_HOURS, deny(BudgetState(), NotificationSource.FOLLOW, env(now = LocalDateTime.of(2026, 12, 9, 22, 30))))
        assertEquals(DenyReason.QUIET_HOURS, deny(BudgetState(), NotificationSource.FOLLOW, env(now = LocalDateTime.of(2026, 12, 9, 3, 0))))
        assertTrue(BudgetRules.acquire(BudgetState(), NotificationSource.FOLLOW, env(now = LocalDateTime.of(2026, 12, 9, 8, 0))).first.granted)
    }

    @Test
    fun oneNotificationADayAcrossAllSources() {
        val (d1, s1) = BudgetRules.acquire(BudgetState(), NotificationSource.FOLLOW, env())
        assertTrue(d1.granted)
        // same day, other source and same source: both denied
        assertEquals(DenyReason.DAILY_CAP, BudgetRules.acquire(s1, NotificationSource.DIGEST, env(now = noon.plusHours(3))).first.reason)
        assertEquals(DenyReason.DAILY_CAP, BudgetRules.acquire(s1, NotificationSource.FOLLOW, env(now = noon.plusHours(3))).first.reason)
        // next local day: allowed again
        assertTrue(BudgetRules.acquire(s1, NotificationSource.DIGEST, env(now = noon.plusDays(1))).first.granted)
    }

    @Test
    fun aDenialChangesNoState() {
        val s = BudgetState(grantsToday = 0)
        assertEquals(s, BudgetRules.acquire(s, NotificationSource.FOLLOW, env(permission = false)).second)
    }

    @Test
    fun threeUnopenedInARowBacksTheSourceOffUntilOneIsOpened() {
        var state = BudgetState()
        var day = noon
        repeat(3) {
            val (d, next) = BudgetRules.acquire(state, NotificationSource.FOLLOW, env(now = day))
            assertTrue("grant #${it + 1}", d.granted)
            state = next
            day = day.plusDays(1)
        }
        assertEquals(3, state.streak(NotificationSource.FOLLOW))
        assertEquals(DenyReason.BACKED_OFF, BudgetRules.acquire(state, NotificationSource.FOLLOW, env(now = day)).first.reason)
        // the other source keeps its own count
        assertTrue(BudgetRules.acquire(state, NotificationSource.DIGEST, env(now = day)).first.granted)
        // opening one from a notification lifts the back-off
        state = BudgetRules.opened(state, NotificationSource.FOLLOW)
        assertTrue(BudgetRules.acquire(state, NotificationSource.FOLLOW, env(now = day)).first.granted)
    }

    @Test
    fun releasingAGrantGivesBackTheSlotAndTheStreak() {
        val (_, s) = BudgetRules.acquire(BudgetState(), NotificationSource.FOLLOW, env())
        val back = BudgetRules.release(s, NotificationSource.FOLLOW, noon)
        assertEquals(0, back.grantsToday)
        assertEquals(0, back.streak(NotificationSource.FOLLOW))
        assertTrue(BudgetRules.acquire(back, NotificationSource.DIGEST, env()).first.granted)
        // releasing twice never goes negative
        assertEquals(0, BudgetRules.release(back, NotificationSource.FOLLOW, noon).grantsToday)
    }

    @Test
    fun withAllFlagsOffNothingIsEverGranted() {
        for (source in NotificationSource.values()) {
            val (d, s) = BudgetRules.acquire(BudgetState(), source, env(flagOn = false))
            assertFalse(d.granted)
            assertEquals(BudgetState(), s)
        }
        assertEquals(emptyList<NotificationSource>(), NotificationBudget.visibleSources())
    }

    @Test
    fun everySourceIsTiedToOneFlagAndHasItsOwnChannel() {
        assertEquals(setOf("rt_follow", "rt_digest"), NotificationSource.values().map { it.channelId }.toSet())
        assertEquals(RetentionFlag.CHANNEL_FOLLOW, NotificationSource.FOLLOW.flag)
        assertEquals(RetentionFlag.SAVE_QUEUE, NotificationSource.DIGEST.flag)
    }
}
