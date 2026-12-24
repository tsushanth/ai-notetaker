package com.kreativekoala.scribeai.viewmodel

import org.junit.Assert.assertEquals
import org.junit.Test

/** The hashed nonce sent to Google must stay lowercase hex SHA-256 after moving out of LogInScreen. */
class GoogleNonceTest {
    @Test
    fun sha256IsLowercaseHex() {
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", sha256("abc"))
        assertEquals(64, sha256("").length)
    }
}
