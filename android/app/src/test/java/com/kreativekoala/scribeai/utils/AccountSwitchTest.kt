package com.kreativekoala.scribeai.utils

import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.data.api.noTokenMessage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AccountSwitchTest {
    @Test
    fun `what the server said about Pro is dropped on sign-out and for another account`() {
        assertTrue(isOtherAccount("anna", null))
        assertTrue(isOtherAccount("anna", "ben"))
    }

    @Test
    fun `it is kept at start-up and for the same account`() {
        assertFalse(isOtherAccount(null, null))
        assertFalse(isOtherAccount(null, "anna"))
        assertFalse(isOtherAccount("anna", "anna"))
    }

    @Test
    fun `an ended login is not called a network error`() {
        assertEquals(R.string.error_network, noTokenMessage(signedIn = true))
        assertEquals(R.string.error_session_expired, noTokenMessage(signedIn = false))
    }
}
