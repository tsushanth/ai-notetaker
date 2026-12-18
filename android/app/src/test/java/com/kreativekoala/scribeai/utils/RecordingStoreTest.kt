package com.kreativekoala.scribeai.utils

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class RecordingStoreTest {
    @get:Rule val tmp = TemporaryFolder()

    private val day = 24 * 60 * 60 * 1000L
    private var clock = 1_800_000_000_000L
    private val store by lazy { newStore() }

    /** A new one is what the app has after a restart. A file "opens" if it starts with ok. */
    private fun newStore() = RecordingStore(tmp.root, { clock }) { f ->
        if (f.exists() && f.inputStream().use { it.readNBytes(2) }.decodeToString() == "ok") 60_000L else null
    }

    private fun begin(account: String, bytes: Int = 100_000, closed: Boolean = true, at: RecordingStore = store): File {
        clock += 1000
        return at.start(account).apply {
            writeBytes((if (closed) "ok" else "xx").toByteArray() + ByteArray(bytes))
            setLastModified(clock)
        }
    }

    private fun recorded(account: String) = store.finish(begin(account))
    private fun offered(account: String, from: RecordingStore = store) = from.unsent(account).map { it.file }

    // Which file is offered

    @Test fun `a finished recording is offered again, also after a restart, newest first`() {
        val first = recorded("anna")
        val second = recorded("anna")
        assertEquals(listOf(second, first), offered("anna"))
        assertEquals(listOf(second, first), offered("anna", newStore()))
        assertTrue(first.name.endsWith(".m4a"))
        assertEquals(60_000L, store.unsent("anna").first().durationMs)
    }

    @Test fun `one being recorded or sent is not offered, and is once that has ended`() {
        val running = begin("anna")
        assertEquals(emptyList<File>(), offered("anna"))
        val file = store.finish(running)
        assertTrue(store.claim(file))
        assertFalse("sent twice at once", store.claim(file))
        assertEquals(emptyList<File>(), offered("anna"))
        store.release(file)
        assertEquals(listOf(file), offered("anna"))
    }

    @Test fun `after the app was killed while recording, the person is told, and the file stays`() {
        val file = begin("anna", closed = false)
        val item = newStore().unsent("anna").single()
        assertNull(item.durationMs)
        assertEquals(file, item.file)
        assertTrue(file.exists())
    }

    @Test fun `a file that was closed but not renamed before the app was killed is a normal recording`() {
        val item = begin("anna").let { newStore().unsent("anna").single() }
        assertNotNull(item.durationMs)
        assertTrue(item.file.exists() && item.file.name.endsWith(".m4a"))
    }

    @Test fun `a cut-off file with almost nothing in it is not mentioned`() {
        begin("anna", bytes = 3_000, closed = false)
        assertEquals(0, newStore().unsent("anna").size)
    }

    // For which account

    @Test fun `another account is never offered it, and the owner still is after signing in again`() {
        val file = recorded("anna")
        assertEquals(emptyList<File>(), offered("ben"))
        assertFalse(store.belongsTo(file, "ben"))
        assertFalse(store.belongsTo(file, null))
        assertTrue(store.belongsTo(file, "anna"))
        assertEquals(listOf(file), offered("anna"))
    }

    @Test fun `deleting an account removes its recordings only`() {
        val annas = recorded("anna")
        val bens = recorded("ben")
        store.deleteAll("anna")
        assertFalse(annas.exists())
        assertEquals(listOf(bens), offered("ben"))
    }

    // When it is deleted

    @Test fun `it is kept for 30 days from when it was first offered again`() {
        val file = recorded("anna")
        clock += 80 * day // the app was not opened
        assertEquals(listOf(file), offered("anna"))
        clock += 29 * day
        assertEquals(listOf(file), offered("anna"))
        clock += 2 * day
        assertEquals(emptyList<File>(), offered("anna"))
        assertEquals("nothing is left behind", 0, file.parentFile!!.list()!!.size)
    }

    @Test fun `one its account was never offered goes after 90 days`() {
        val file = recorded("anna")
        clock += 89 * day
        store.unsent("ben")
        assertTrue(file.exists())
        clock += 2 * day
        store.unsent("ben")
        assertFalse(file.exists())
    }

    @Test fun `one in use does not expire`() {
        val file = recorded("anna")
        store.claim(file)
        clock += 200 * day
        store.unsent("anna")
        assertTrue(file.exists())
    }

    // After which outcome

    private var uploads = 0
    private val transcribed = mutableListOf<String>()

    private fun send(file: File, upload: String?, title: String = "", answer: (String) -> TranscriptionOutcome) = runBlocking {
        sendRecording(store, file, title, upload = { uploads++; upload }, transcribe = { transcribed += it; answer(it) })
    }

    @Test fun `it goes once there is a note`() {
        val file = recorded("anna")
        assertEquals("n1", send(file, "r1") { TranscriptionOutcome("n1") }?.noteId)
        assertEquals(0, file.parentFile!!.list()!!.size)
    }

    @Test fun `it stays after a failed upload`() {
        val file = recorded("anna")
        for (answer in listOf(null, "")) assertNull(send(file, answer) { error("nothing to transcribe") })
        assertEquals(listOf(file), offered("anna"))
        assertNull(store.serverId(file, ""))
    }

    @Test fun `it stays after a daily limit, no speech or a server error, and is not uploaded again`() {
        val file = recorded("anna")
        send(file, "r1") { TranscriptionOutcome(null, limitMessage = "limit") }
        send(file, "r2") { TranscriptionOutcome(null) }
        assertEquals(listOf(file), offered("anna"))
        assertEquals("n1", send(file, "r3") { TranscriptionOutcome("n1") }?.noteId)
        assertEquals(1, uploads)
        assertEquals(listOf("r1", "r1", "r1"), transcribed)
        assertFalse(file.exists())
    }

    @Test fun `it is uploaded again if the server no longer has it, or with a new title`() {
        val file = recorded("anna")
        send(file, "r1", title = "Biology") { TranscriptionOutcome(null) }
        send(file, "r2", title = "Biology") { TranscriptionOutcome(null, unknownRecording = it == "r1") }
        assertEquals(listOf("r1", "r1", "r2"), transcribed)
        assertEquals("r2", store.serverId(file, "")) // reopened after a restart, title not typed again
        assertNull(store.serverId(file, "Chemistry"))
        assertTrue(file.exists())
    }
}
