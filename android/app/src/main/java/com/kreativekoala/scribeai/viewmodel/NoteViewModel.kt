package com.kreativekoala.scribeai.viewmodel

import android.content.ContentValues.TAG
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.scribeai.data.local.NoteCacheRepository as LocalNoteRepository
import com.kreativekoala.scribeai.data.local.toNote
import com.kreativekoala.scribeai.data.models.*
import com.kreativekoala.scribeai.data.repository.NoteRepository
import com.kreativekoala.scribeai.data.repository.NotesNotFoundException
import com.kreativekoala.scribeai.utils.AnalyticsService
import com.kreativekoala.scribeai.utils.CreatedNote
import com.kreativekoala.scribeai.utils.ErrorReportingService
import com.kreativekoala.scribeai.utils.FreeTierErrors
import com.kreativekoala.scribeai.utils.SubscriptionManager
import com.kreativekoala.scribeai.utils.TutorialContent
import com.kreativekoala.scribeai.utils.UserIdHelper
import com.kreativekoala.scribeai.utils.VideoErrors
import com.kreativekoala.scribeai.utils.VideoFailure
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.File
import java.util.concurrent.TimeUnit
import com.kreativekoala.scribeai.utils.AppStrings
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.FailureReporterInterceptor
import com.kreativekoala.scribeai.ScribeAIApplication
import com.kreativekoala.scribeai.utils.NotesReady
import com.kreativekoala.scribeai.utils.VideoNoteWatch
import com.kreativekoala.scribeai.data.api.FreshTokenInterceptor

sealed class NoteUiState {
    object Loading : NoteUiState()
    data class Success(
        val notes: List<Note>,
        val hasMoreNotes: Boolean = false,
        val totalNotes: Int = 0
    ) : NoteUiState()
    data class Error(val message: String) : NoteUiState()
}

sealed class NoteDetailState {
    object Loading : NoteDetailState()
    data class Success(val note: Note) : NoteDetailState()
    data class Error(val message: String) : NoteDetailState()
}

sealed class UploadState {
    object Idle : UploadState()
    object Loading : UploadState()
    object Success : UploadState()
    data class Error(val message: String) : UploadState()
}

class NoteViewModel(
    private val localRepository: LocalNoteRepository,
    private val subscriptionManager: SubscriptionManager
) : ViewModel() {

    private val repository = NoteRepository()

    private val _uiState = MutableStateFlow<NoteUiState>(NoteUiState.Loading)
    val uiState: StateFlow<NoteUiState> = _uiState.asStateFlow()

    private val _noteDetailState = MutableStateFlow<NoteDetailState>(NoteDetailState.Loading)
    val noteDetailState: StateFlow<NoteDetailState> = _noteDetailState.asStateFlow()

    private val _isRefreshing = MutableStateFlow(false)
    val isRefreshing: StateFlow<Boolean> = _isRefreshing.asStateFlow()

    private val _isLoadingMore = MutableStateFlow(false)
    val isLoadingMore: StateFlow<Boolean> = _isLoadingMore.asStateFlow()

    private val _uploadState = MutableStateFlow<UploadState>(UploadState.Idle)
    val uploadState: StateFlow<UploadState> = _uploadState.asStateFlow()

    // Pagination state
    private var currentPage = 1
    private val pageSize = 20
    private var hasMoreNotes = true
    private var totalNotes = 0


    private val client = OkHttpClient.Builder()
        .addInterceptor(FailureReporterInterceptor())
        .addInterceptor(FreshTokenInterceptor())
        .connectTimeout(60, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()

    private val baseUrl = "https://ai-notetaker-backend.fly.dev"

    private val _currentNote = MutableStateFlow<Note?>(null)
    val currentNote: StateFlow<Note?> = _currentNote.asStateFlow()

    private var currentUserId: String? = null

    /** The list on screen is not the server's latest: Home asks again when the person comes back to the app. */
    var lastLoadFailed = false
        private set

    /**
     * Load notes from cache first, then fetch from server if needed
     */
    fun loadNotes(token: String, page: Int = 1, forceRefresh: Boolean = false) {
        Log.d(TAG, "🔴 loadNotes() CALLED - forceRefresh: $forceRefresh")
        Log.d(TAG, "🔴 Call stack: ${Thread.currentThread().stackTrace.take(10).joinToString("\n")}")

        viewModelScope.launch {
            try {
                val userId = extractUserId(token)
                currentUserId = userId

                if (!forceRefresh) {
                    // Load from cache first for instant display
                    try {
                        val cachedNotes = localRepository.getAllNotes(userId).firstOrNull() ?: emptyList()
                        // The welcome note alone would look as if the person's own notes were gone.
                        if (cachedNotes.any { it.id != TutorialContent.TUTORIAL_ID }) {
                            _uiState.value = NoteUiState.Success(
                                notesForDisplay(cachedNotes.map { it.toNote() }),
                                totalNotes = cachedNotes.size
                            )
                            Log.d(TAG, "📦 Loaded ${cachedNotes.size} notes from cache")
                        }
                    } catch (e: Exception) {
                        Log.e(TAG, "Error loading from cache", e)
                    }
                }

                // Then fetch from server in background
                fetchNotesFromServer(token, userId, page)

            } catch (e: Exception) {
                Log.e(TAG, "Error loading notes", e)
                _uiState.value = NoteUiState.Error(e.message ?: AppStrings.get(R.string.error_notes_load))
            }
        }
    }

    /**
     * Fetch notes from server and update cache
     */
    private suspend fun fetchNotesFromServer(token: String, userId: String, page: Int) {
        try {
            _isRefreshing.value = true

            repository.getNotes(token, page, pageSize).fold(
                onSuccess = { response ->
                    lastLoadFailed = false
                    val serverNotes = response.data ?: emptyList()

                    // Update pagination state
                    hasMoreNotes = response.pagination?.hasMore ?: false
                    totalNotes = response.pagination?.total ?: serverNotes.size
                    currentPage = response.pagination?.page ?: 1

                    // Get existing local-only notes (tutorial) BEFORE caching
                    val cachedNotes = localRepository.getAllNotes(userId).firstOrNull() ?: emptyList()
                    val tutorialNotes = cachedNotes.filter { it.id == TutorialContent.TUTORIAL_ID }

                    // Update cache with server notes only
                    localRepository.cacheNotes(userId, serverNotes)

                    // Merge tutorial notes with server notes for display
                    val allNotes = notesForDisplay(tutorialNotes.map { it.toNote() } + serverNotes)

                    // Update UI with merged list and pagination info
                    _uiState.value = NoteUiState.Success(
                        notes = allNotes,
                        hasMoreNotes = hasMoreNotes,
                        totalNotes = totalNotes
                    )

                    Log.d(TAG, "✅ Fetched ${serverNotes.size} server notes + ${tutorialNotes.size} tutorial notes (total: $totalNotes, hasMore: $hasMoreNotes)")
                },
                onFailure = { exception ->
                    Log.e(TAG, "Error fetching from server", exception)

                    lastLoadFailed = true
                    val errorMessage = exception.message?.lowercase() ?: ""
                    val isEmptyStateError = exception is NotesNotFoundException ||
                            errorMessage.contains("no notes") ||
                            errorMessage.contains("not found") ||
                            errorMessage.contains("empty") ||
                            errorMessage.contains("404")

                    val isNetworkError = errorMessage.contains("unable to resolve host") ||
                            errorMessage.contains("failed to connect") ||
                            errorMessage.contains("timeout") ||
                            errorMessage.contains("network error") ||
                            errorMessage == AppStrings.get(R.string.error_network_generic).lowercase() ||
                            errorMessage.contains("connection failed")

                    when {
                        isEmptyStateError -> {
                            lastLoadFailed = false
                            hasMoreNotes = false
                            totalNotes = 0
                            _uiState.value = NoteUiState.Success(emptyList(), hasMoreNotes = false, totalNotes = 0)
                            Log.d(TAG, "✅ User has no notes yet (showing empty state)")
                        }
                        isNetworkError && _uiState.value is NoteUiState.Success -> {
                            Log.w(TAG, "⚠️ Network error but keeping cached data visible")
                        }
                        _uiState.value is NoteUiState.Loading -> {
                            _uiState.value = NoteUiState.Error(exception.message ?: AppStrings.get(R.string.error_notes_fetch))
                        }
                        else -> {
                            Log.w(TAG, "⚠️ Error occurred but keeping current state")
                        }
                    }
                }
            )
        } finally {
            _isRefreshing.value = false
        }
    }

    /**
     * Load more notes (pagination)
     */
    fun loadMoreNotes(token: String) {
        if (!hasMoreNotes || _isLoadingMore.value || _isRefreshing.value) {
            Log.d(TAG, "⏭️ Skipping loadMoreNotes - hasMore: $hasMoreNotes, isLoadingMore: ${_isLoadingMore.value}")
            return
        }

        viewModelScope.launch {
            try {
                _isLoadingMore.value = true
                val nextPage = currentPage + 1

                Log.d(TAG, "📄 Loading more notes - page: $nextPage")

                repository.getNotes(token, nextPage, pageSize).fold(
                    onSuccess = { response ->
                        val newNotes = response.data ?: emptyList()

                        // Update pagination state
                        hasMoreNotes = response.pagination?.hasMore ?: false
                        totalNotes = response.pagination?.total ?: totalNotes
                        currentPage = nextPage

                        // Get current notes and append new ones (avoiding duplicates)
                        val currentState = _uiState.value
                        if (currentState is NoteUiState.Success) {
                            val allNotes = notesForDisplay(currentState.notes + newNotes)

                            _uiState.value = NoteUiState.Success(
                                notes = allNotes,
                                hasMoreNotes = hasMoreNotes,
                                totalNotes = totalNotes
                            )

                            Log.d(TAG, "✅ Loaded ${newNotes.size} more notes (page $nextPage, total: ${allNotes.size})")
                        }
                    },
                    onFailure = { exception ->
                        Log.e(TAG, "❌ Failed to load more notes", exception)
                        // Don't change UI state, just log the error
                    }
                )
            } finally {
                _isLoadingMore.value = false
            }
        }
    }

    /**
     * Load single note by ID (with cache)
     */
    fun loadNoteById(token: String, noteId: String) {
        // Set loading immediately (before launching coroutine) to prevent stale data flash
        _noteDetailState.value = NoteDetailState.Loading

        viewModelScope.launch {
            try {
                Log.d(TAG, "Loading note: $noteId")

                // Try cache first - only for THIS note ID
                val cachedNote = localRepository.getNoteById(noteId)
                if (cachedNote != null) {
                    _currentNote.value = cachedNote
                    _noteDetailState.value = NoteDetailState.Success(cachedNote)
                    Log.d(TAG, "📦 Loaded note from cache: ${cachedNote.id}")
                    Log.d(TAG, "📦 Cache - hasFormattedContent: ${cachedNote.hasFormattedContent}, formattingStatus: ${cachedNote.formattingStatus}, formattedContent length: ${cachedNote.formattedContent?.length ?: 0}")
                }

                // Fetch fresh data from server
                repository.getNote(token, noteId).fold(
                    onSuccess = { note ->
                        // Update cache
                        val userId = extractUserId(token)
                        localRepository.addNote(userId, note)

                        _currentNote.value = note
                        _noteDetailState.value = NoteDetailState.Success(note)
                        Log.d(TAG, "✅ Note loaded from server: ${note.id} - ${note.title}")
                        Log.d(TAG, "✅ Server - hasFormattedContent: ${note.hasFormattedContent}, formattingStatus: ${note.formattingStatus}, formattedContent length: ${note.formattedContent?.length ?: 0}")
                    },
                    onFailure = { exception ->
                        // If we have cached data, keep showing it
                        if (cachedNote == null) {
                            val error = exception.message ?: AppStrings.get(R.string.error_note_load)
                            _noteDetailState.value = NoteDetailState.Error(error)
                            Log.e(TAG, "❌ Error loading note: $error")
                        } else {
                            Log.w(TAG, "⚠️ Failed to fetch fresh data, using cache")
                        }
                    }
                )
            } catch (e: Exception) {
                val error = e.message ?: AppStrings.get(R.string.error_unknown)
                _noteDetailState.value = NoteDetailState.Error(error)
                Log.e(TAG, "❌ Error loading note", e)
            }
        }
    }

    /**
     * Get note count (for UI display)
     */
    suspend fun getNoteCount(userId: String): Int {
        return localRepository.getNoteCount(userId)
    }

    /**
     * Upload a scanned document with OCR extracted text
     */
    fun uploadScannedDocument(
        pdfFile: File,
        extractedText: String,
        authToken: String,
        onSuccess: (Note) -> Unit,
        onError: (String) -> Unit
    ) {
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val userId = extractUserId(authToken)

                Log.d(TAG, "Uploading scanned document: ${pdfFile.name}")
                _uploadState.value = UploadState.Loading

                val cleanToken = authToken.removePrefix("Bearer ").trim()

                // Validate token format
                val tokenParts = cleanToken.split(".")
                if (tokenParts.size != 3) {
                    withContext(Dispatchers.Main) {
                        _uploadState.value = UploadState.Error(AppStrings.get(R.string.error_invalid_token))
                        onError(AppStrings.get(R.string.error_invalid_token))
                    }
                    return@launch
                }

                // Create multipart request body
                val requestBody = MultipartBody.Builder()
                    .setType(MultipartBody.FORM)
                    .addFormDataPart(
                        "file",
                        pdfFile.name,
                        pdfFile.asRequestBody("application/pdf".toMediaTypeOrNull())
                    )
                    .addFormDataPart("extractedText", extractedText)
                    .addFormDataPart("sourceType", "scan")
                    .build()

                val request = Request.Builder()
                    .url("$baseUrl/api/uploads/scan")
                    .post(requestBody)
                    .addHeader("Authorization", "Bearer $cleanToken")
                    .build()

                Log.d(TAG, "Making request to: ${request.url}")
                Log.d(TAG, "File size: ${pdfFile.length()} bytes")

                val response = client.newCall(request).execute()
                val responseBody = response.body?.string()

                Log.d(TAG, "Response code: ${response.code}")

                if (!response.isSuccessful) {
                    // Free daily allowance reached: also offer Go Pro. The text below is shown as before.
                    if (response.code == 429) FreeTierErrors.offerUpgradeIfRequired(responseBody)
                    val errorMessage = try {
                        val errorJson = JSONObject(responseBody ?: "{}")
                        errorJson.optString("error", AppStrings.get(R.string.error_scan_upload))
                    } catch (e: Exception) {
                        AppStrings.get(R.string.error_scan_upload_code, response.code)
                    }

                    Log.e(TAG, "Upload failed: $errorMessage")
                    withContext(Dispatchers.Main) {
                        _uploadState.value = UploadState.Error(errorMessage)
                        onError(errorMessage)
                    }
                    return@launch
                }

                // Parse successful response
                val responseJson = JSONObject(responseBody ?: "{}")
                val noteJson = responseJson.optJSONObject("note")

                if (noteJson != null) {
                    val note = Note(
                        id = noteJson.optString("id", ""),
                        userId = noteJson.optString("userId", ""),
                        title = noteJson.optString("title", AppStrings.get(R.string.source_scanned_document)),
                        content = noteJson.optString("content", ""),
                        sourceType = noteJson.optString("sourceType", "scan"),
                        createdAt = noteJson.optString("created_at", ""),
                        updatedAt = noteJson.optString("updated_at", "")
                    )

                    // Add to cache
                    localRepository.addNote(userId, note)

                    Log.d(TAG, "✅ Scanned document uploaded successfully")
                    withContext(Dispatchers.Main) {
                        _uploadState.value = UploadState.Success
                        onSuccess(note)
                        loadNotes(authToken)
                    }
                } else {
                    val note = Note(
                        id = responseJson.optString("noteId", ""),
                        userId = "",
                        title = AppStrings.get(R.string.source_scanned_document),
                        content = extractedText,
                        sourceType = "scan",
                        createdAt = "",
                        updatedAt = ""
                    )

                    localRepository.addNote(userId, note)

                    withContext(Dispatchers.Main) {
                        _uploadState.value = UploadState.Success
                        onSuccess(note)
                        loadNotes(authToken)
                    }
                }

            } catch (e: Exception) {
                Log.e(TAG, "Error uploading scanned document", e)
                ErrorReportingService.reportError(ErrorReportingService.UserFlow.SCAN_DOCUMENT, e)
                withContext(Dispatchers.Main) {
                    val errorMessage = e.message ?: AppStrings.get(R.string.error_unknown_occurred)
                    _uploadState.value = UploadState.Error(errorMessage)
                    onError(errorMessage)
                }
            }
        }
    }

    /**
     * Process YouTube video URL. [onSuccess] gets the id of the new note (null if the answer had none).
     */
    fun processVideoUrl(
        token: String,
        url: String,
        onSuccess: (noteId: String?) -> Unit,
        onError: (VideoFailure) -> Unit
    ) {
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val userId = extractUserId(token)

                Log.d(TAG, "Processing video URL: $url")

                val cleanToken = token.removePrefix("Bearer ").trim()

                // Validate token format
                val tokenParts = cleanToken.split(".")
                if (tokenParts.size != 3) {
                    val failure = VideoFailure("invalid_token", textRes = R.string.error_invalid_token)
                    AnalyticsService.trackYoutubeResult(failure)
                    withContext(Dispatchers.Main) {
                        onError(failure)
                    }
                    return@launch
                }

                // Android freezes an app about a minute after it leaves the screen, so this request cannot be relied on to finish
                // then. A WorkManager watch asks the server again from a minute on and posts "Your notes are ready" when the note
                // is there and the app is off screen (VideoNoteWatch). The server answers a repeat with the same note, no new charge.
                VideoNoteWatch.start(ScribeAIApplication.appContext, url)

                // Create request body
                val json = JSONObject().apply {
                    put("url", url)
                }

                val requestBody = json.toString()
                    .toRequestBody("application/json; charset=utf-8".toMediaType())

                val request = Request.Builder()
                    .url("$baseUrl/api/uploads/video-url")
                    .post(requestBody)
                    .addHeader("Authorization", "Bearer $cleanToken")
                    .addHeader("Content-Type", "application/json")
                    .addHeader(VideoErrors.ACCEPTS_PENDING_HEADER, "1")
                    .build()

                Log.d(TAG, "Making request to: ${request.url}")

                val response = client.newCall(request).execute()
                val responseBody = response.body?.string()

                Log.d(TAG, "Response code: ${response.code}")

                if (!response.isSuccessful) {
                    val failure = VideoErrors.fromResponse(response.code, responseBody)
                    Log.e(TAG, "Request failed: ${response.code} ${failure.code}")
                    // Still writing: the watch started above keeps asking in the background. Any other answer means no note
                    // is coming, so the watch stops.
                    if (!failure.isPending) VideoNoteWatch.cancel(ScribeAIApplication.appContext, url)
                    AnalyticsService.trackYoutubeResult(failure)
                    withContext(Dispatchers.Main) {
                        onError(failure)
                    }
                    return@launch
                }

                Log.d(TAG, "✅ Video processed successfully")
                AnalyticsService.trackYoutubeResult(null)
                // Seen on screen: no notice needed, so the background watch stops. Off screen it carries on and posts the notice.
                if (NotesReady.appInForeground()) VideoNoteWatch.cancel(ScribeAIApplication.appContext, url)
                withContext(Dispatchers.Main) {
                    onSuccess(CreatedNote.idFromVideoResponse(responseBody))
                    loadNotes(token)
                }

            } catch (e: Exception) {
                Log.e(TAG, "Error processing video", e)
                ErrorReportingService.reportError(ErrorReportingService.UserFlow.YOUTUBE_LINK, e)
                val failure = VideoErrors.fromException(e)
                AnalyticsService.trackYoutubeResult(failure)
                withContext(Dispatchers.Main) {
                    onError(failure)
                }
            }
        }
    }

    /**
     * Upload PDF
     */
    fun uploadPDF(
        token: String,
        pdfFile: File,
        title: String? = null,
        onSuccess: (Note) -> Unit,
        onError: (String) -> Unit
    ) {
        viewModelScope.launch {
            try {
                val userId = extractUserId(token)

                repository.uploadPDF(token, pdfFile, title).fold(
                    onSuccess = { note ->
                        // Add to cache
                        viewModelScope.launch {
                            localRepository.addNote(userId, note)
                        }

                        onSuccess(note)
                        loadNotes(token)
                    },
                    onFailure = { exception ->
                        ErrorReportingService.reportError(ErrorReportingService.UserFlow.UPLOAD_PDF, exception)
                        onError(exception.message ?: AppStrings.get(R.string.error_pdf_upload))
                    }
                )
            } catch (e: Exception) {
                ErrorReportingService.reportError(ErrorReportingService.UserFlow.UPLOAD_PDF, e)
                onError(e.message ?: AppStrings.get(R.string.error_pdf_uploading))
            }
        }
    }

    /**
     * Upload and transcribe audio recording
     */
    fun uploadAudio(
        token: String,
        audioFile: File,
        title: String,
        onSuccess: (Note) -> Unit,
        onError: (String) -> Unit
    ) {
        viewModelScope.launch {
            try {
                val userId = extractUserId(token)

                Log.d(TAG, "📤 Step 1: Uploading audio: ${audioFile.name}, size: ${audioFile.length()} bytes")

                if (!audioFile.exists()) {
                    Log.e(TAG, "❌ Audio file doesn't exist: ${audioFile.absolutePath}")
                    onError(AppStrings.get(R.string.error_audio_not_found))
                    return@launch
                }

                if (audioFile.length() == 0L) {
                    Log.e(TAG, "❌ Audio file is empty")
                    onError(AppStrings.get(R.string.error_audio_empty))
                    return@launch
                }

                // Step 1: Upload the recording
                val uploadResult = repository.uploadRecording(token, audioFile, title)

                uploadResult.fold(
                    onSuccess = { uploadResponse ->
                        if (uploadResponse.success && uploadResponse.data != null) {
                            val recording = uploadResponse.data
                            Log.d(TAG, "✅ Step 1 complete: Audio uploaded, recording_id: ${recording.id}")

                            // Step 2: Transcribe the recording
                            val transcribeResult = repository.transcribeRecording(token, recording.id)

                            transcribeResult.fold(
                                onSuccess = { transcriptionResponse ->
                                    if (transcriptionResponse.success && transcriptionResponse.data != null) {
                                        val transcription = transcriptionResponse.data
                                        Log.d(TAG, "✅ Step 2 complete: Transcription successful")

                                        // Check if a note was created/linked
                                        if (!transcription.noteId.isNullOrEmpty()) {
                                            // Step 3: Load the note
                                            repository.getNote(token, transcription.noteId).fold(
                                                onSuccess = { note ->
                                                    // Add to cache
                                                    viewModelScope.launch {
                                                        localRepository.addNote(userId, note)
                                                    }

                                                    Log.d(TAG, "✅ Note loaded: ${note.id}")
                                                    _currentNote.value = note
                                                    loadNotes(token)
                                                    onSuccess(note)
                                                },
                                                onFailure = { error ->
                                                    Log.e(TAG, "❌ Failed to load note: ${error.message}", error)
                                                    onError(AppStrings.get(R.string.error_transcribe_load_note, error.message ?: ""))
                                                }
                                            )
                                        } else {
                                            Log.w(TAG, "⚠️ No note_id returned from transcription")
                                            onError(AppStrings.get(R.string.error_transcribe_no_note))
                                        }
                                    } else {
                                        val errorMsg = transcriptionResponse.error ?: AppStrings.get(R.string.error_transcription_generic)
                                        Log.e(TAG, "❌ $errorMsg")
                                        onError(errorMsg)
                                    }
                                },
                                onFailure = { error ->
                                    val errorMsg = error.message ?: AppStrings.get(R.string.error_transcription_generic)
                                    Log.e(TAG, "❌ Transcription failed: $errorMsg", error)
                                    if (error is FreeTierErrors.DailyLimitException) {
                                        // Daily free-tier backstop (HTTP 429): plain message, not a failure or a paywall.
                                        onError(errorMsg)
                                    } else {
                                        // The file is on the server but nothing transcribed it: tell the owner (stable message, no content).
                                        com.kreativekoala.scribeai.FailureReporter.failure(
                                            flow = "Transcribe recording",
                                            t = error,
                                            message = "Transcription request failed after upload",
                                            context = mapOf("exception" to error.javaClass.simpleName),
                                        )
                                        onError(AppStrings.get(R.string.note_upload_ok_transcribe_failed, errorMsg))
                                    }
                                }
                            )
                        } else {
                            val errorMsg = uploadResponse.error ?: AppStrings.get(R.string.error_upload_no_data)
                            Log.e(TAG, "❌ $errorMsg")
                            onError(errorMsg)
                        }
                    },
                    onFailure = { error ->
                        val errorMsg = error.message ?: AppStrings.get(R.string.error_unknown_occurred)
                        Log.e(TAG, "❌ Audio upload failed: $errorMsg", error)
                        ErrorReportingService.reportError(ErrorReportingService.UserFlow.RECORD_AUDIO, error)
                        onError(errorMsg)
                    }
                )
            } catch (e: Exception) {
                val errorMsg = AppStrings.get(R.string.error_audio_uploading, e.message ?: "")
                Log.e(TAG, "❌ Exception during audio upload", e)
                ErrorReportingService.reportError(ErrorReportingService.UserFlow.RECORD_AUDIO, e)
                onError(errorMsg)
            }
        }
    }

    /**
     * Create note
     */
    fun createNote(
        token: String,
        request: CreateNoteRequest,
        onSuccess: (Note) -> Unit,
        onError: (String) -> Unit
    ) {
        viewModelScope.launch {
            try {
                val userId = extractUserId(token)

                repository.createNote(token, request).fold(
                    onSuccess = { note ->
                        // Add to cache immediately (optimistic)
                        viewModelScope.launch {
                            localRepository.addNote(userId, note)
                        }

                        onSuccess(note)
                        loadNotes(token)
                    },
                    onFailure = { exception ->
                        onError(exception.message ?: AppStrings.get(R.string.error_note_create))
                    }
                )
            } catch (e: Exception) {
                onError(e.message ?: AppStrings.get(R.string.error_note_creating))
            }
        }
    }

    /**
     * Delete note
     */
    fun deleteNote(
        token: String,
        noteId: String,
        onSuccess: () -> Unit,
        onError: (String) -> Unit
    ) {
        viewModelScope.launch {
            try {
                // Delete from cache immediately
                localRepository.deleteNote(noteId)

                // Delete from server
                repository.deleteNote(token, noteId).fold(
                    onSuccess = {
                        Log.d(TAG, "✅ Note deleted from server")
                        onSuccess()
                        loadNotes(token)
                    },
                    onFailure = { exception ->
                        Log.e(TAG, "Failed to delete from server", exception)
                        onError(exception.message ?: AppStrings.get(R.string.error_note_delete))
                    }
                )
            } catch (e: Exception) {
                Log.e(TAG, "Error deleting note", e)
                onError(e.message ?: AppStrings.get(R.string.error_note_delete))
            }
        }
    }

    /**
     * Load note detail (existing method for compatibility)
     */
    fun loadNoteDetail(token: String, noteId: String) {
        loadNoteById(token, noteId)
    }

    /**
     * Update note title
     */
    fun updateNoteTitle(
        token: String,
        noteId: String,
        newTitle: String,
        onSuccess: () -> Unit,
        onError: (String) -> Unit
    ) {
        viewModelScope.launch {
            try {
                repository.updateNote(token, noteId, UpdateNoteRequest(title = newTitle)).fold(
                    onSuccess = { updatedNote ->
                        Log.d(TAG, "✅ Note title updated")
                        // Update local cache
                        localRepository.updateNoteTitle(noteId, newTitle)
                        // Update current note state
                        _noteDetailState.value = NoteDetailState.Success(updatedNote)
                        onSuccess()
                    },
                    onFailure = { exception ->
                        Log.e(TAG, "Failed to update note title", exception)
                        onError(exception.message ?: AppStrings.get(R.string.error_title_update))
                    }
                )
            } catch (e: Exception) {
                Log.e(TAG, "Error updating note title", e)
                onError(e.message ?: AppStrings.get(R.string.error_title_update))
            }
        }
    }

    /**
     * Refresh notes (pull-to-refresh)
     */
    fun refreshNotes(token: String) {
        loadNotes(token, forceRefresh = true)
    }

    /**
     * Reset upload state
     */
    fun resetUploadState() {
        _uploadState.value = UploadState.Idle
    }

    /**
     * Clear cache on logout
     */
    fun clearCache(userId: String) {
        viewModelScope.launch {
            Log.d(TAG, "🗑️ Clearing cache for user: $userId")
            localRepository.clearCache(userId)
            _uiState.value = NoteUiState.Loading  // Reset to loading state
            _currentNote.value = null
            currentUserId = null
        }
    }

    /**
     * Extract user ID from token (simple implementation)
     * In production, decode JWT properly
     */
    private fun extractUserId(token: String): String {
        return UserIdHelper.extractUserIdFromToken(token)
    }
}

/**
 * Factory for creating NoteViewModel with dependencies
 */
class NoteViewModelFactory(
    private val localRepository: LocalNoteRepository,
    private val subscriptionManager: SubscriptionManager
) : androidx.lifecycle.ViewModelProvider.Factory {
    override fun <T : ViewModel> create(modelClass: Class<T>): T {
        if (modelClass.isAssignableFrom(NoteViewModel::class.java)) {
            @Suppress("UNCHECKED_CAST")
            return NoteViewModel(localRepository, subscriptionManager) as T
        }
        throw IllegalArgumentException("Unknown ViewModel class")
    }
}