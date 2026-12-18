package com.kreativekoala.scribeai.utils

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The server decides Pro from Google's answer; the phone follows what it says about a purchase it presented. */
class PlayPurchaseSyncTest {

    @Test
    fun `server answers map to outcomes`() {
        assertEquals(SyncOutcome.OK, syncOutcomeFor(200, null))
        assertEquals(
            SyncOutcome.LINKED_TO_OTHER_ACCOUNT,
            syncOutcomeFor(409, """{"success":false,"code":"PURCHASE_LINKED_TO_OTHER_ACCOUNT","error":"x"}""")
        )
        assertEquals(SyncOutcome.FAILED, syncOutcomeFor(409, """{"code":"SOMETHING_ELSE"}"""))
        assertEquals(SyncOutcome.NOT_VERIFIED, syncOutcomeFor(403, """{"code":"PURCHASE_NOT_VERIFIED"}"""))
        assertEquals(SyncOutcome.FAILED, syncOutcomeFor(500, null))
    }

    @Test
    fun `the purchase carries the account id only when Play accepts it`() {
        val id = "00000000-0000-4000-8000-000000000001"
        assertEquals(id, obfuscatedAccountIdFor(id))
        assertNull(obfuscatedAccountIdFor(null))
        assertNull(obfuscatedAccountIdFor(""))
        assertNull(obfuscatedAccountIdFor("x".repeat(65)))
    }
}
