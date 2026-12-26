package com.kreativekoala.scribeai.ui.screens

import android.app.Application
import android.media.MediaRecorder
import android.os.Build
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.data.models.AIOptions
import com.kreativekoala.scribeai.data.repository.NoteRepository
import com.kreativekoala.scribeai.utils.AiLanguage
import com.kreativekoala.scribeai.utils.AppStrings
import com.kreativekoala.scribeai.utils.NotesReady
import com.kreativekoala.scribeai.utils.RecordingNoteWatch
import com.kreativekoala.scribeai.utils.AuthManager
import com.kreativekoala.scribeai.utils.RecordingStore
import com.kreativekoala.scribeai.utils.SubscriptionManager
import com.kreativekoala.scribeai.utils.UnsentRecording
import com.kreativekoala.scribeai.utils.sendRecording
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/** Plenty for speech. At this rate the server's limit, [MAX_UPLOAD_MB], is about 1 hour 45 minutes. */
internal const val SPEECH_BIT_RATE = 64_000

/** The server refuses larger audio (ai-notetaker-backend/src/routes/recordings.js). */
internal const val MAX_UPLOAD_MB = 50

/** The size to tell the person and the limit in MB, or null if the server takes audio of this size. */
internal fun tooLargeToSend(bytes: Long): Pair<String, Int>? =
    if (bytes > MAX_UPLOAD_MB * 1024L * 1024) formatFileSize(bytes) to MAX_UPLOAD_MB else null

/**
 * Seconds of nothing but zero samples before the screen says the microphone hears nothing. A real microphone in a quiet
 * room still gives small, non-zero levels; only zero means the phone gave the app no sound at all (another app holds the
 * microphone, or microphone access is turned off). Such recordings used to upload and then fail as "no speech".
 */
internal const val SILENT_MIC_SECONDS = 5

/** Fed [android.media.MediaRecorder.getMaxAmplitude] once a second while recording; says whether the microphone is silent. */
internal class SilentMicWatch(private val seconds: Int = SILENT_MIC_SECONDS) {
    private var zeros = 0

    /** True after [seconds] zero readings in a row; any sound clears it. */
    fun reading(maxAmplitude: Int): Boolean {
        zeros = if (maxAmplitude <= 0) zeros + 1 else 0
        return zeros >= seconds
    }
}

/** Holds the recorder and the recording, so a rotation touches neither. Leaving the screen stops the recorder and keeps the file. */
internal class RecordingViewModel(application: Application) : AndroidViewModel(application) {
    private val authManager = AuthManager.getInstance(application)
    private val store = RecordingStore.getInstance(application)

    var screenState by mutableStateOf<RecordingScreenState>(RecordingScreenState.Idle)
        private set
    var duration by mutableLongStateOf(0L)
        private set
    var audioFile by mutableStateOf<File?>(null)
        private set
    var title by mutableStateOf("")
    var unsent by mutableStateOf<List<UnsentRecording>>(emptyList())
        private set

    /** The recording on screen came from the list of unsent ones, so the person knows it is kept. */
    var reopened by mutableStateOf(false)
        private set

    /** The microphone has given only silence for the last [SILENT_MIC_SECONDS] seconds of recording. */
    var micSilent by mutableStateOf(false)
        private set

    private var recorder: MediaRecorder? = null
    private var clock: Job? = null

    init {
        showStart()
    }

    /** The start screen, with what has not been sent yet. */
    fun showStart() {
        audioFile = null
        duration = 0L
        title = ""
        reopened = false
        micSilent = false
        screenState = RecordingScreenState.Idle
        refreshUnsent()
    }

    private fun refreshUnsent() {
        val account = authManager.getCurrentUserId() ?: return
        viewModelScope.launch {
            unsent = withContext(Dispatchers.IO) { store.unsent(account) }
        }
    }

    fun start() {
        val account = authManager.getCurrentUserId() ?: run {
            screenState = RecordingScreenState.Error(AppStrings.get(R.string.error_not_authenticated))
            return
        }
        val file = store.start(account)
        val newRecorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            MediaRecorder(getApplication<Application>())
        } else {
            @Suppress("DEPRECATION")
            MediaRecorder()
        }
        try {
            newRecorder.apply {
                setAudioSource(MediaRecorder.AudioSource.MIC)
                setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                setAudioChannels(1)
                setAudioEncodingBitRate(SPEECH_BIT_RATE)
                setAudioSamplingRate(44100)
                setOutputFile(file.absolutePath)
                prepare()
                start()
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start recording", e)
            newRecorder.release()
            store.release(file)
            store.delete(file) // nothing was recorded
            screenState = RecordingScreenState.Error(AppStrings.get(R.string.error_start_recording, e.message.toString()))
            return
        }
        recorder = newRecorder
        audioFile = file
        duration = 0L
        micSilent = false
        screenState = RecordingScreenState.Recording
        val watch = SilentMicWatch()
        clock = viewModelScope.launch {
            while (true) {
                delay(1000)
                if (screenState == RecordingScreenState.Recording) {
                    duration += 1000
                    val level = try { recorder?.maxAmplitude } catch (e: IllegalStateException) { null }
                    if (level != null) micSilent = watch.reading(level)
                }
            }
        }
    }

    fun pause() {
        try {
            recorder?.pause()
            screenState = RecordingScreenState.Paused
        } catch (e: Exception) {
            Log.e(TAG, "Failed to pause recording", e)
        }
    }

    fun resume() {
        try {
            recorder?.resume()
            screenState = RecordingScreenState.Recording
        } catch (e: Exception) {
            Log.e(TAG, "Failed to resume recording", e)
        }
    }

    fun stop() {
        val failure = closeRecorder()
        screenState = if (failure == null) RecordingScreenState.ReviewingRecording
        else RecordingScreenState.Error(AppStrings.get(R.string.error_stop_recording, failure.message.toString()))
    }

    /** Closes the file, which makes it playable. Returns what went wrong; the file then stays, marked as not complete. */
    private fun closeRecorder(): Exception? {
        val running = recorder ?: return null
        val file = audioFile
        recorder = null
        clock?.cancel()
        return try {
            running.stop()
            audioFile = file?.let(store::finish)
            null
        } catch (e: Exception) {
            Log.e(TAG, "Failed to stop recording", e)
            file?.let(store::release)
            audioFile = null
            e
        } finally {
            running.release()
        }
    }

    /** Only after the person has confirmed. */
    fun delete(file: File) {
        if (file == audioFile) {
            closeRecorder()
            audioFile?.let(store::delete)
        }
        store.delete(file)
        unsent = unsent.filter { it.file != file }
        showStart()
    }

    fun reopen(recording: UnsentRecording) {
        audioFile = recording.file
        duration = recording.durationMs ?: return
        title = ""
        reopened = true
        micSilent = false
        screenState = RecordingScreenState.ReviewingRecording
    }

    fun retry() {
        val next = stateForRetry(stopped = recorder == null, bytes = audioFile?.length() ?: 0)
        if (next == RecordingScreenState.Idle) showStart() else screenState = next
    }

    fun send(subscriptionManager: SubscriptionManager) {
        val file = audioFile ?: return
        val token = authManager.getCurrentToken()
        if (token == null || !store.belongsTo(file, authManager.getCurrentUserId())) {
            screenState = RecordingScreenState.Error(AppStrings.get(R.string.error_not_authenticated))
            return
        }
        tooLargeToSend(file.length())?.let { (size, limitMb) ->
            screenState = RecordingScreenState.Error(AppStrings.get(R.string.pdf_error_file_too_large, size, limitMb), dailyLimit = true)
            return
        }
        if (!store.claim(file)) return
        val title = title
        screenState = RecordingScreenState.Processing(currentStep = RecordingStep.UPLOADING_AUDIO)

        // Not viewModelScope: sending goes on when the person leaves the screen, as the screen tells them.
        val app = getApplication<Application>()
        var recordingId: String? = null
        sending.launch {
            try {
                val outcome = sendRecording(
                    store, file, title,
                    upload = { uploadAudio(file, token, title) },
                    transcribe = { startTranscription(it, token) },
                    onUploaded = { id ->
                        // From here a background job can finish the notice even if Android freezes this process.
                        recordingId?.takeIf { it != id }?.let { RecordingNoteWatch.cancel(app, it) }
                        recordingId = id
                        RecordingNoteWatch.start(app, id, title)
                        screenState = RecordingScreenState.Processing(
                            currentStep = RecordingStep.TRANSCRIBING_AUDIO,
                            completedSteps = setOf(RecordingStep.UPLOADING_AUDIO),
                            uploadComplete = true
                        )
                    }
                )
                if (outcome == null) {
                    screenState = RecordingScreenState.Error(AppStrings.get(R.string.error_upload_failed))
                    return@launch
                }
                if (outcome.noteId == null) {
                    // A definite server answer ends the watch; a timeout or a frozen process (no answer) leaves it running.
                    if (outcome.limitMessage != null || outcome.unknownRecording) recordingId?.let { RecordingNoteWatch.cancel(app, it) }
                    // HTTP 429 = daily free-tier backstop: plain message from the server, not a generic failure.
                    screenState = RecordingScreenState.Error(
                        outcome.limitMessage ?: AppStrings.get(R.string.error_transcribe_failed),
                        dailyLimit = outcome.limitMessage != null
                    )
                    return@launch
                }

                // Increment lifetime notebooks counter
                subscriptionManager.incrementLifetimeNotebooks()

                // Animate through remaining steps
                val completedSteps = mutableSetOf(RecordingStep.UPLOADING_AUDIO)
                for (step in RecordingStep.entries.drop(1)) {
                    screenState = RecordingScreenState.Processing(
                        currentStep = step,
                        completedSteps = completedSteps.toSet(),
                        uploadComplete = true
                    )
                    delay(800) // Brief delay to show progress
                    completedSteps.add(step)
                }

                screenState = RecordingScreenState.Success(outcome.noteId)
                notifyIfAway(recordingId, outcome.noteId, title)
            } catch (e: Exception) {
                Log.e(TAG, "Processing failed", e)
                screenState = RecordingScreenState.Error(e.message ?: AppStrings.get(R.string.error_processing_failed))
            } finally {
                store.release(file)
            }
        }
    }

    /**
     * On screen: the person sees the note, so the background watch is cancelled. Off screen: the watch posts "Your notes are ready"
     * now (summary + notice, see NotesReady), from a WorkManager job that Android's freezer cannot stop halfway.
     */
    private fun notifyIfAway(recordingId: String?, noteId: String, typedTitle: String) {
        val app = getApplication<Application>()
        when {
            NotesReady.appInForeground() -> recordingId?.let { RecordingNoteWatch.cancel(app, it) }
            recordingId != null -> RecordingNoteWatch.startWithNote(app, recordingId, noteId, typedTitle)
        }
    }

    /** The person left, signed out, was signed out, or closed the app: end the recording properly and keep it. */
    override fun onCleared() {
        closeRecorder()
    }

    private companion object {
        const val TAG = "RecordingViewModel"
        val sending = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    }
}
