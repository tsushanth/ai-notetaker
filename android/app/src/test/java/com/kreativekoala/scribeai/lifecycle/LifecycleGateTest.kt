package com.kreativekoala.scribeai.lifecycle

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LifecycleGateTest {
    private val url = "https://x.supabase.co/functions/v1/lifecycle"
    private val v = LifecycleGate.WORDING_VERSION
    private fun gate(
        u: String = url, key: String = "k", state: ConsentState = ConsentState.GRANTED, version: Int = v,
        override: Boolean? = null, remote: Boolean? = null, build: Boolean = false,
    ) = LifecycleGate.active(u, key, state, version, override, remote, build)

    @Test fun `off by default - nothing set means off`() = assertFalse(gate())

    @Test fun `the default build (empty endpoint, empty key, flag false) can never turn on, whatever else is set`() {
        assertFalse(gate(u = "", key = "", build = false))
        assertFalse(gate(u = "", key = "", build = true, remote = true, override = true))
        assertFalse(LifecycleGate.featureOn("", "", true, true, true))
    }

    @Test fun `build default or remote switch turns it on when everything else holds`() {
        assertTrue(gate(build = true)); assertTrue(gate(remote = true))
    }

    @Test fun `remote beats the build default and a local override beats both`() {
        assertFalse(gate(build = true, remote = false)); assertTrue(gate(remote = false, override = true)); assertFalse(gate(build = true, remote = true, override = false))
    }

    @Test fun `no switch can bypass consent, the endpoint or the key`() {
        assertFalse(gate(override = true, state = ConsentState.UNSET))
        assertFalse(gate(override = true, state = ConsentState.DECLINED))
        assertFalse(gate(override = true, u = "")); assertFalse(gate(override = true, u = "http://insecure.example"))
        assertFalse(gate(override = true, key = "")); assertFalse(gate(override = true, key = "  "))
    }

    @Test fun `consent to older wording does not count`() {
        assertFalse(gate(build = true, version = v - 1))
        assertTrue(gate(build = true, version = v))
    }

    @Test fun `which consent screen is shown`() {
        // feature off: nobody is ever asked
        for (s in ConsentState.values()) assertEquals(ConsentPrompt.NONE, LifecycleGate.prompt(false, s, 0))
        // feature on: new people are asked, earlier yes-sayers to older wording are asked again, decliners are left alone
        assertEquals(ConsentPrompt.ASK, LifecycleGate.prompt(true, ConsentState.UNSET, 0))
        assertEquals(ConsentPrompt.REASK, LifecycleGate.prompt(true, ConsentState.GRANTED, v - 1))
        assertEquals(ConsentPrompt.NONE, LifecycleGate.prompt(true, ConsentState.GRANTED, v))
        assertEquals(ConsentPrompt.NONE, LifecycleGate.prompt(true, ConsentState.DECLINED, 0))
    }

    @Test fun `remote config parsing follows the same envelope as the other flags`() {
        assertEquals(true, LifecycleGate.parseRemote("""{"data":{"learn":true,"lifecycle":true}}"""))
        assertEquals(false, LifecycleGate.parseRemote("""{"data":{"lifecycle":false}}"""))
        assertNull(LifecycleGate.parseRemote("""{"data":{"learn":true}}"""))
        assertNull(LifecycleGate.parseRemote("""{"data":{"lifecycle":"yes"}}"""))
        assertNull(LifecycleGate.parseRemote("""{"data":{"lifecycle":1}}"""))
        assertNull(LifecycleGate.parseRemote("""{"lifecycle":true}"""))
        assertNull(LifecycleGate.parseRemote("not json")); assertNull(LifecycleGate.parseRemote(null)); assertNull(LifecycleGate.parseRemote(""))
    }
}
