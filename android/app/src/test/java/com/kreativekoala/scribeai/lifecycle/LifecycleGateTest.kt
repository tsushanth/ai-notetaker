package com.kreativekoala.scribeai.lifecycle

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LifecycleGateTest {
    private val url = "https://x.supabase.co/functions/v1/lifecycle"
    private val v = LifecycleGate.WORDING_VERSION
    private val none = ConsentState.UNSET

    /** [region] = the device is in the opt-in region (EEA, UK, CH or unknown). [noticeV] = notice version shown; [acceptedV] = version Allowed. */
    private fun gate(
        u: String = url, key: String = "k", region: Boolean = false, state: ConsentState = none, acceptedV: Int = 0, noticeV: Int = v,
        override: Boolean? = null, remote: Boolean? = null, build: Boolean = true,
    ) = LifecycleGate.active(u, key, region, state, acceptedV, noticeV, override, remote, build)

    // ---- the flag and the compiled-in endpoint (inert by default) -----------------------------------------------------

    @Test fun `off by default - the flag alone, with nothing else, is off`() = assertFalse(gate(build = false))

    @Test fun `the default build (empty endpoint, empty key, flag false) can never turn on, whatever else is set`() {
        assertFalse(gate(u = "", key = "", build = false))
        assertFalse(gate(u = "", key = "", build = true, remote = true, override = true, state = ConsentState.GRANTED, acceptedV = v))
        assertFalse(LifecycleGate.featureOn("", "", true, true, true))
        assertFalse(LifecycleGate.prompt(featureOn = false, optInRegion = false, state = none, acceptedVersion = 0, noticeVersion = 0).let { it != ConsentPrompt.NONE })
    }

    @Test fun `build default or remote switch turns it on when everything else holds, remote beats the build default, override beats both`() {
        assertTrue(gate(build = true)); assertTrue(gate(build = false, remote = true))
        assertFalse(gate(build = true, remote = false)); assertTrue(gate(remote = false, override = true)); assertFalse(gate(build = true, remote = true, override = false))
    }

    @Test fun `no switch can bypass the endpoint or the key`() {
        assertFalse(gate(override = true, u = "")); assertFalse(gate(override = true, u = "http://insecure.example"))
        assertFalse(gate(override = true, key = "")); assertFalse(gate(override = true, key = "  "))
    }

    // ---- outside the opt-in regions: notice-only, ON by default once the notice has been shown ----------------------

    @Test fun `outside the opt-in regions it is on by default once the notice was shown, not before`() {
        assertTrue(gate(region = false, state = none, noticeV = v))
        assertFalse("the notice has not been shown yet", gate(region = false, state = none, noticeV = 0))
        assertFalse("an older notice does not count", gate(region = false, state = none, noticeV = v - 1))
    }

    @Test fun `turning it off, or Not now, stops it everywhere`() {
        for (region in listOf(false, true)) assertFalse(gate(region = region, state = ConsentState.DECLINED, acceptedV = v, noticeV = v))
    }

    @Test fun `switching it on in the menu works in every region and needs the current wording`() {
        for (region in listOf(false, true)) assertTrue(gate(region = region, state = ConsentState.GRANTED, acceptedV = v, noticeV = v))
        assertFalse(gate(region = true, state = ConsentState.GRANTED, acceptedV = v - 1))
    }

    // ---- inside the opt-in regions: nothing until Allow ----------------------------------------------------------------

    @Test fun `in the opt-in regions nothing is sent until the person taps Allow, even with the notice shown`() {
        assertFalse(gate(region = true, state = none, noticeV = v))
        assertFalse(gate(region = true, state = none, noticeV = 0))
        assertTrue(gate(region = true, state = ConsentState.GRANTED, acceptedV = v))
    }

    // ---- which notice is shown -------------------------------------------------------------------------------------------

    @Test fun `which notice is due`() {
        fun p(on: Boolean = true, region: Boolean, s: ConsentState = none, a: Int = 0, n: Int = 0) = LifecycleGate.prompt(on, region, s, a, n)
        // feature off: nobody is ever shown anything
        for (r in listOf(false, true)) for (s in ConsentState.values()) assertEquals(ConsentPrompt.NONE, p(on = false, region = r, s = s))
        // outside the regions: one information notice, once
        assertEquals(ConsentPrompt.NOTICE, p(region = false))
        assertEquals(ConsentPrompt.NONE, p(region = false, n = v))
        // inside: asked until they choose, asked again for changed wording
        assertEquals(ConsentPrompt.ASK, p(region = true)); assertEquals(ConsentPrompt.ASK, p(region = true, n = v))
        assertEquals(ConsentPrompt.REASK, p(region = true, s = ConsentState.GRANTED, a = v - 1))
        assertEquals(ConsentPrompt.NONE, p(region = true, s = ConsentState.GRANTED, a = v))
        // someone who turned it off / said Not now is left alone
        for (r in listOf(false, true)) assertEquals(ConsentPrompt.NONE, p(region = r, s = ConsentState.DECLINED))
    }

    @Test fun `the heartbeat basis tells the two paths apart`() {
        assertEquals("opt_in", LifecycleGate.basis(ConsentState.GRANTED))
        assertEquals("notice_only", LifecycleGate.basis(ConsentState.UNSET))
    }

    // ---- the region gate -----------------------------------------------------------------------------------------------

    @Test fun `EEA, UK and Switzerland need an Allow`() {
        for (c in listOf("DE", "FR", "IE", "ES", "IT", "NL", "SE", "PL", "RO", "IS", "NO", "LI", "GB", "CH", "gb", " de "))
            assertTrue(c, OptInRegion.required(listOf(c, null, null)))
        assertEquals(27 + 3 + 2 + 3 + 5, OptInRegion.COUNTRIES.size)   // EU 27, IS/LI/NO, GB/CH, Crown Dependencies, outermost regions
    }

    @Test fun `countries outside the list do not`() {
        for (c in listOf("US", "CA", "AU", "NZ", "IN", "JP", "BR", "MX", "ZA", "SG")) assertFalse(c, OptInRegion.required(listOf(c, null, null)))
        assertFalse(OptInRegion.required(listOf("US", "US", "CA")))
    }

    @Test fun `unknown fails closed - no valid country at all is treated as inside the region`() {
        assertTrue(OptInRegion.required(emptyList()))
        assertTrue(OptInRegion.required(listOf(null, null, null)))
        assertTrue(OptInRegion.required(listOf("", " ", "")))
        assertTrue(OptInRegion.required(listOf("USA", "1", "u!")))
    }

    @Test fun `any signal in the region wins - a US phone with a French SIM, or roaming in Germany, is inside`() {
        assertTrue(OptInRegion.required(listOf("US", "fr", null)))
        assertTrue(OptInRegion.required(listOf("US", "US", "de")))
        // a phone with no SIM but a known locale country is judged by the locale
        assertFalse(OptInRegion.required(listOf("US", "", "")))
        // a phone with only a bad locale but a good SIM is judged by the SIM
        assertFalse(OptInRegion.required(listOf("", "us", null)))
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
