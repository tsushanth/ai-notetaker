package com.kreativekoala.scribeai.utils

import android.content.Context
import android.media.MediaMetadataRetriever
import java.io.File
import java.security.MessageDigest

/** [durationMs] is null when the app was killed while recording: Android writes an m4a's index only when it is stopped. */
internal class UnsentRecording(val file: File, val startedAt: Long, val durationMs: Long?)

/**
 * Recordings on this phone that have not become a note yet. One folder per account, so one person is never offered
 * another's audio. Plain files, so RecordingStoreTest runs it on the JVM:
 * - `recording_<start>.m4a.part` is being recorded, or was when the app was killed; `recording_<start>.m4a` is complete.
 * - `<name>.sent` holds the id the server gave the audio, and the title sent with it.
 * - `<name>.offered` is empty; its date is when the recording was first shown again as unsent.
 */
internal class RecordingStore(
    private val root: File,
    private val now: () -> Long = System::currentTimeMillis,
    /** Null if the file cannot be opened. */
    private val durationMs: (File) -> Long?,
) {
    /** Being recorded or sent right now: not offered, not expired. */
    private val inUse = HashSet<File>()

    private fun folder(account: String) = File(
        root, MessageDigest.getInstance("SHA-256").digest(account.toByteArray()).joinToString("") { "%02x".format(it) }
    )

    fun belongsTo(file: File, account: String?) = account != null && file.parentFile == folder(account)

    @Synchronized
    fun start(account: String): File {
        val folder = folder(account).apply { mkdirs() }
        return File(folder, "recording_${now()}$COMPLETE$PART").also { inUse += it }
    }

    /** The recorder has closed the file properly. */
    @Synchronized
    fun finish(file: File): File {
        inUse -= file
        return complete(file)
    }

    /** False if it is already being sent. */
    @Synchronized
    fun claim(file: File): Boolean = inUse.add(file)

    @Synchronized
    fun release(file: File) {
        inUse -= file
    }

    /** What to offer [account], newest first. Also removes what has expired, for every account. */
    @Synchronized
    fun unsent(account: String): List<UnsentRecording> {
        val found = recordings(folder(account)).filter { it !in inUse }.mapNotNull { file ->
            val duration = durationMs(file)
            val usable = if (duration != null) complete(file) else file
            val offered = File("$usable$OFFERED")
            if (!offered.exists() && offered.createNewFile()) offered.setLastModified(now())
            // Under about 4 seconds of sound: Stop was tapped at once, nothing worth telling the person about.
            if (duration == null && file.length() < WORTH_MENTIONING_BYTES) null
            else UnsentRecording(usable, startedAt(usable), duration)
        }
        root.listFiles().orEmpty().flatMap(::recordings).filter { it !in inUse && now() > keepUntil(it) }.forEach(::delete)
        return found.filter { it.file.exists() }.sortedByDescending { it.startedAt }
    }

    /** 30 days from when the person was first shown it again. Longer if they never were, for example after signing out. */
    private fun keepUntil(file: File): Long {
        val offered = File("$file$OFFERED")
        return if (offered.exists()) offered.lastModified() + KEEP_MS else file.lastModified() + KEEP_NEVER_OFFERED_MS
    }

    /** The server's id for audio it already has. None if the person has since typed another title, which goes with the audio. */
    fun serverId(file: File, title: String): String? {
        val sent = File("$file$SENT").takeIf { it.exists() }?.readText()?.split('\n', limit = 2) ?: return null
        return sent[0].takeIf { title.isBlank() || title == sent.getOrNull(1) }
    }

    fun saveServerId(file: File, id: String, title: String) {
        runCatching { File("$file$SENT").writeText("$id\n$title") } // at worst the audio is sent twice
    }

    @Synchronized
    fun delete(file: File) {
        for (suffix in listOf("", SENT, OFFERED)) File("$file$suffix").delete()
    }

    @Synchronized
    fun deleteAll(account: String) {
        folder(account).deleteRecursively()
    }

    private fun recordings(folder: File): List<File> =
        folder.listFiles().orEmpty().filter { it.name.endsWith(COMPLETE) || it.name.endsWith(COMPLETE + PART) }

    private fun complete(file: File): File {
        if (!file.name.endsWith(PART)) return file
        val complete = File(file.path.removeSuffix(PART))
        if (!file.renameTo(complete)) return file
        File("$file$OFFERED").renameTo(File("$complete$OFFERED"))
        return complete
    }

    companion object {
        const val KEEP_MS = 30L * 24 * 60 * 60 * 1000 // also in the string recording_unsent_info
        const val KEEP_NEVER_OFFERED_MS = 3 * KEEP_MS
        const val WORTH_MENTIONING_BYTES = 32 * 1024L
        private const val COMPLETE = ".m4a"
        private const val PART = ".part"
        private const val SENT = ".sent"
        private const val OFFERED = ".offered"

        fun startedAt(file: File): Long =
            file.name.removePrefix("recording_").substringBefore('.').toLongOrNull() ?: file.lastModified()

        @Volatile private var instance: RecordingStore? = null

        /** Not the cache, which Android may empty, and not a folder that is backed up: hours of audio would exceed the quota. */
        fun getInstance(context: Context): RecordingStore = instance ?: synchronized(this) {
            instance ?: RecordingStore(File(context.applicationContext.noBackupFilesDir, "recordings"), durationMs = ::readDuration)
                .also { instance = it }
        }

        private fun readDuration(file: File): Long? {
            val reader = MediaMetadataRetriever()
            return try {
                reader.setDataSource(file.path)
                reader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()?.takeIf { it > 0 }
            } catch (_: Exception) {
                null
            } finally {
                runCatching { reader.release() }
            }
        }
    }
}

/** [noteId] is null if there is no note. [unknownRecording]: the server does not have this audio (any more). */
internal class TranscriptionOutcome(val noteId: String?, val limitMessage: String? = null, val unknownRecording: Boolean = false)

/**
 * Uploads and transcribes. The file goes only once there is a note; after any failure it stays and can be sent again.
 * Audio the server already has is not uploaded twice, so a note made while the app was closed is found, not duplicated.
 * Null if the upload failed.
 */
internal suspend fun sendRecording(
    store: RecordingStore,
    file: File,
    title: String,
    upload: suspend () -> String?,
    transcribe: suspend (id: String) -> TranscriptionOutcome,
    onUploaded: (id: String) -> Unit = {},
): TranscriptionOutcome? {
    suspend fun uploadNow() = upload()?.takeIf { it.isNotBlank() }?.also { store.saveServerId(file, it, title) }

    val known = store.serverId(file, title)
    val id = known ?: uploadNow() ?: return null
    onUploaded(id)
    var outcome = transcribe(id)
    if (known != null && outcome.unknownRecording) outcome = transcribe((uploadNow() ?: return null).also(onUploaded))
    if (outcome.noteId != null) store.delete(file)
    return outcome
}
