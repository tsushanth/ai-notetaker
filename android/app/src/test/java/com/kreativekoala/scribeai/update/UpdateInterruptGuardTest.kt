package com.kreativekoala.scribeai.update

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdateInterruptGuardTest {
    @Test fun canInterruptByDefaultAndWhileNothingHoldsTheGuard() {
        assertTrue(UpdateInterruptGuard.canInterrupt())
        assertFalse(UpdateInterruptGuard.busy.value)
    }

    @Test fun busyUntilEveryHolderReleases() {
        UpdateInterruptGuard.acquire()
        UpdateInterruptGuard.acquire()
        assertFalse(UpdateInterruptGuard.canInterrupt())
        assertTrue(UpdateInterruptGuard.busy.value)
        UpdateInterruptGuard.release()
        assertFalse(UpdateInterruptGuard.canInterrupt())
        UpdateInterruptGuard.release()
        assertTrue(UpdateInterruptGuard.canInterrupt())
        assertFalse(UpdateInterruptGuard.busy.value)
    }

    @Test fun anExtraReleaseNeverGoesNegative() {
        UpdateInterruptGuard.release()
        UpdateInterruptGuard.release()
        UpdateInterruptGuard.acquire()
        assertFalse(UpdateInterruptGuard.canInterrupt())
        UpdateInterruptGuard.release()
        assertTrue(UpdateInterruptGuard.canInterrupt())
    }
}
