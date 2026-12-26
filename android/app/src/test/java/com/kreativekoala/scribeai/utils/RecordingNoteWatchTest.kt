package com.kreativekoala.scribeai.utils

import org.junit.Assert.assertEquals
import org.junit.Test

class RecordingNoteWatchTest {
    private fun next(code: Int, status: String?, note: String?, attempt: Int = 0) = RecordingNoteWatch.next(code, status, note, attempt)

    @Test fun completedWithNoteNotifies() = assertEquals(RecordingNoteWatch.Next.NOTIFY, next(200, "completed", "n1", 4))
    @Test fun processingRetries() = assertEquals(RecordingNoteWatch.Next.RETRY, next(200, "processing", null))
    @Test fun uploadedRetries() = assertEquals(RecordingNoteWatch.Next.RETRY, next(200, "uploaded", null))
    @Test fun completedWithoutNoteRetries() = assertEquals(RecordingNoteWatch.Next.RETRY, next(200, "completed", null))
    @Test fun failedStops() = assertEquals(RecordingNoteWatch.Next.STOP, next(200, "failed", null))
    @Test fun serverErrorRetries() = assertEquals(RecordingNoteWatch.Next.RETRY, next(503, null, null, 2))
    @Test fun notFoundStops() = assertEquals(RecordingNoteWatch.Next.STOP, next(404, null, null))
    @Test fun signedOutStops() = assertEquals(RecordingNoteWatch.Next.STOP, next(401, null, null))
    @Test fun stopsAfterMaxAttempts() =
        assertEquals(RecordingNoteWatch.Next.STOP, next(200, "processing", null, RecordingNoteWatch.MAX_ATTEMPTS - 1))

    @Test fun parsesStatusAndNote() {
        assertEquals("completed" to "n1", RecordingNoteWatch.parse("""{"success":true,"data":{"id":"r1","status":"completed","note_id":"n1"}}"""))
        assertEquals("processing" to null, RecordingNoteWatch.parse("""{"data":{"status":"processing","note_id":null}}"""))
        assertEquals(null to null, RecordingNoteWatch.parse("not json"))
    }
}
