package com.kreativekoala.scribeai.utils

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File

class WinbackOfferTest {
    private fun phase(micros: Long, period: String, price: String = "") = WinbackOffer.Phase(micros, period, price)
    private val base = WinbackOffer.Candidate(null, "tok-base", emptyList(), listOf(phase(9_990_000, "P1M", "$9.99")))
    private val trial = WinbackOffer.Candidate("free-trial-3d", "tok-trial", emptyList(), listOf(phase(0, "P7D"), phase(9_990_000, "P1M", "$9.99")))
    private val winback = WinbackOffer.Candidate("winback14", "tok-wb", listOf("winback14"), listOf(phase(0, "P14D"), phase(9_990_000, "P1M", "$9.99")))

    @Test fun `picked by tag wherever Google Play puts it`() {
        val want = WinbackOffer.Terms(14, "$9.99", "tok-wb")
        assertEquals(want, WinbackOffer.pick(listOf(winback, trial, base)))
        assertEquals(want, WinbackOffer.pick(listOf(base, trial, winback)))
    }

    @Test fun `the normal Go Pro screen never gets the win-back offer`() {
        assertEquals(listOf(trial, base), WinbackOffer.standard(listOf(winback, trial, base)))
        assertEquals("tok-trial", WinbackOffer.standard(listOf(winback, trial, base)).first().offerToken)
    }

    @Test fun `no offer when Google Play did not return it or its phases are not free then monthly`() {
        assertNull(WinbackOffer.pick(listOf(trial, base)))
        assertNull(WinbackOffer.pick(listOf(winback.copy(phases = listOf(phase(1, "P14D"), phase(9_990_000, "P1M"))))))
        assertNull(WinbackOffer.pick(listOf(winback.copy(phases = listOf(phase(0, "P14D"), phase(49_990_000, "P1Y"))))))
        assertNull(WinbackOffer.pick(listOf(winback.copy(phases = listOf(phase(0, "P14D"))))))
        assertNull(WinbackOffer.pick(listOf(trial.copy(tags = listOf("retention")))))
    }

    @Test fun `periods`() {
        assertEquals(14, WinbackOffer.periodToDays("P14D"))
        assertEquals(14, WinbackOffer.periodToDays("P2W"))
        assertNull(WinbackOffer.periodToDays("P"))
        assertNull(WinbackOffer.periodToDays("14D"))
    }

    /** The purchase, its price helpers and the Go Pro screen must never take Google Play's first offer blindly. */
    @Test fun `no firstOrNull offer selection left`() {
        val root = listOf(File("src/main/java"), File("app/src/main/java")).first { it.exists() }
        val offenders = root.walkTopDown().filter { it.extension == "kt" }
            .filter { f -> f.readLines().any { it.contains("subscriptionOfferDetails?.firstOrNull()") } }
            .map { it.name }.toList()
        assertEquals(emptyList<String>(), offenders)
    }
}
