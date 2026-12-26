package com.kreativekoala.scribeai.utils

import org.junit.Assert.assertEquals
import org.junit.Test

class VideoNoteWatchTest {
    @Test fun noteThereIsDone() = assertEquals(VideoNoteWatch.Next.DONE, VideoNoteWatch.next(201, pending = false, attempt = 3))
    @Test fun stillWritingRetries() = assertEquals(VideoNoteWatch.Next.RETRY, VideoNoteWatch.next(409, pending = true, attempt = 0))
    @Test fun stopsAfterMaxAttempts() =
        assertEquals(VideoNoteWatch.Next.STOP, VideoNoteWatch.next(409, pending = true, attempt = VideoNoteWatch.MAX_ATTEMPTS - 1))
    @Test fun serverErrorRetries() = assertEquals(VideoNoteWatch.Next.RETRY, VideoNoteWatch.next(503, pending = false, attempt = 2))
    @Test fun realFailureStops() = assertEquals(VideoNoteWatch.Next.STOP, VideoNoteWatch.next(422, pending = false, attempt = 0))

    @Test fun titleFromAnswer() =
        assertEquals("Lecture 1", VideoNoteWatch.titleFromVideoResponse("""{"success":true,"data":{"note":{"id":"n1","title":"Lecture 1"}}}"""))
    @Test fun noTitleIsEmpty() {
        assertEquals("", VideoNoteWatch.titleFromVideoResponse("""{"data":{"note":{"id":"n1","title":null}}}"""))
        assertEquals("", VideoNoteWatch.titleFromVideoResponse("not json"))
    }
}
