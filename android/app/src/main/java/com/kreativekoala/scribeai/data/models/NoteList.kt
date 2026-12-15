package com.kreativekoala.scribeai.data.models

import com.kreativekoala.scribeai.utils.ServerTime
import com.kreativekoala.scribeai.utils.TutorialContent
import java.time.Instant

/** The welcome note (the copy on the phone, or the server's copy of it), as opposed to a note the user made. */
val Note.isWelcomeNote: Boolean get() = id == TutorialContent.TUTORIAL_ID || sourceType == "tutorial"

/**
 * The notes to list, newest first. The server keeps its own copy of the welcome note under another id so chat works on it;
 * that copy is left out, because the one on the phone is the one shown.
 */
fun notesForDisplay(notes: List<Note>): List<Note> = notes
    .filter { !it.isWelcomeNote || it.id == TutorialContent.TUTORIAL_ID }
    .distinctBy { it.id }
    .sortedByDescending { ServerTime.parse(it.createdAt) ?: Instant.EPOCH }

/**
 * The two numbers of "20 of 45 notes" above the list: how many are loaded and how many there are. Null when the line says
 * nothing: every note is already listed, or the server's count is not larger than the list. The server's count can be
 * the smaller one, because the welcome note on the phone may not be on the server (that gave "2 of 1 notes").
 */
fun notesCountLine(listed: Int, total: Int, hasMore: Boolean): Pair<Int, Int>? =
    if (hasMore && total > listed) listed to total else null
