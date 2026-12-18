package com.kreativekoala.scribeai.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.scribeai.data.models.AIContentData
import com.kreativekoala.scribeai.data.models.AIOptions
import com.kreativekoala.scribeai.data.models.GenerateAIRequest
import com.kreativekoala.scribeai.data.models.InfographicData
import com.kreativekoala.scribeai.data.models.MindMapData
import com.kreativekoala.scribeai.data.models.TTSData
import com.kreativekoala.scribeai.ScribeAIApplication
import com.kreativekoala.scribeai.data.repository.NoteRepository
import com.kreativekoala.scribeai.utils.AnalyticsService
import com.kreativekoala.scribeai.utils.ErrorReportingService
import com.kreativekoala.scribeai.utils.FreeTierErrors
import com.kreativekoala.scribeai.utils.TutorialContent
import com.kreativekoala.scribeai.utils.TutorialManager
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

sealed class AIContentState {
    object Idle : AIContentState()
    object Loading : AIContentState()
    data class Success<T>(val content: T) : AIContentState()
    /** [dailyLimit]: a daily limit stopped the request. Not something that broke: no error icon and no retry. */
    data class Error(val message: String, val dailyLimit: Boolean = false) : AIContentState()
}

/**
 * A message about a generate request that did not replace what the tab shows (the earlier result is still there).
 * [upgradeOffered]: the app-wide Go Pro dialog already shows this message (free daily allowance).
 */
data class GenerationNotice(val message: String, val dailyLimit: Boolean, val upgradeOffered: Boolean)

/** What a tab shows after a failed generate request: its [state], and a [notice] when the state is the earlier result. */
data class FailedGeneration(val state: AIContentState, val notice: GenerationNotice?)

/**
 * A failed generate or regenerate must not take away a result the user already has. When [previous] (the state before
 * the request) is a result, it stays and the failure becomes a notice; otherwise the tab shows the failure. A daily
 * limit is marked so that it is not presented as an error. [fallback] is the text when the failure has none.
 */
internal fun afterFailedGeneration(previous: AIContentState, error: Throwable, fallback: String): FailedGeneration {
    val message = error.message?.takeIf { it.isNotBlank() } ?: fallback
    val limit = error as? FreeTierErrors.DailyLimitException
    return if (previous is AIContentState.Success<*>) {
        FailedGeneration(previous, GenerationNotice(message, limit != null, limit?.upgradeOffered == true))
    } else {
        FailedGeneration(AIContentState.Error(message, dailyLimit = limit != null), null)
    }
}

/**
 * Whether the note screen shows [notice] itself. Not when the Go Pro dialog already shows the same message; but a user
 * the app knows as Pro never gets that dialog, so then the notice is shown.
 */
internal fun showsGenerationNotice(notice: GenerationNotice?, hasProAccess: Boolean): Boolean =
    notice != null && (!notice.upgradeOffered || hasProAccess)

/**
 * The result in [state] when the tab has not shown it yet ([shown] is the last one it showed), else null. A refused
 * regenerate puts the earlier result back: that is the same result, so progress in it (a quiz half answered) stays.
 */
internal fun newResult(shown: Any?, state: AIContentState): Any? =
    (state as? AIContentState.Success<*>)?.content?.takeIf { it !== shown }

class AIViewModel : ViewModel() {

    private val repository = NoteRepository()

    private val _summaryState = MutableStateFlow<AIContentState>(AIContentState.Idle)
    val summaryState: StateFlow<AIContentState> = _summaryState.asStateFlow()

    private val _quizState = MutableStateFlow<AIContentState>(AIContentState.Idle)
    val quizState: StateFlow<AIContentState> = _quizState.asStateFlow()

    private val _flashcardsState = MutableStateFlow<AIContentState>(AIContentState.Idle)
    val flashcardsState: StateFlow<AIContentState> = _flashcardsState.asStateFlow()

    private val _podcastState = MutableStateFlow<AIContentState>(AIContentState.Idle)
    val podcastState: StateFlow<AIContentState> = _podcastState.asStateFlow()

    private val _diagramState = MutableStateFlow<AIContentState>(AIContentState.Idle)
    val diagramState: StateFlow<AIContentState> = _diagramState.asStateFlow()

    private val _infographicState = MutableStateFlow<AIContentState>(AIContentState.Idle)
    val infographicState: StateFlow<AIContentState> = _infographicState.asStateFlow()

    private val _mindMapState = MutableStateFlow<AIContentState>(AIContentState.Idle)
    val mindMapState: StateFlow<AIContentState> = _mindMapState.asStateFlow()

    private val _ttsState = MutableStateFlow<AIContentState>(AIContentState.Idle)
    val ttsState: StateFlow<AIContentState> = _ttsState.asStateFlow()

    /** A failed regenerate whose earlier result is still on screen (see [afterFailedGeneration]). */
    private val _generationNotice = MutableStateFlow<GenerationNotice?>(null)
    val generationNotice: StateFlow<GenerationNotice?> = _generationNotice.asStateFlow()

    fun clearGenerationNotice() { _generationNotice.value = null }

    /** Puts a failed request's outcome into [state]. */
    private fun failGeneration(
        state: MutableStateFlow<AIContentState>,
        previous: AIContentState,
        error: Throwable,
        fallback: String,
        flow: ErrorReportingService.UserFlow?
    ) {
        if (flow != null) ErrorReportingService.reportError(flow, error) // a daily limit is dropped there
        val failed = afterFailedGeneration(previous, error, fallback)
        state.value = failed.state
        if (failed.notice != null) _generationNotice.value = failed.notice
    }

    fun generateSummary(token: String, noteId: String, length: String = "medium", language: String = "english") {
        viewModelScope.launch {
            val previous = _summaryState.value
            _summaryState.value = AIContentState.Loading

            // Use pre-generated content for tutorial note
            if (noteId == TutorialContent.TUTORIAL_ID) {
                val content = TutorialContent.createSummaryContent(length)
                _summaryState.value = AIContentState.Success(content)
                AnalyticsService.trackSummaryGenerated(noteId, content.summary?.length ?: 0)
                return@launch
            }

            val options = AIOptions(length = length, language = language)
            try {
                repository.generateAIContent(token, noteId, "summary", options).fold(
                    onSuccess = { content ->
                        _summaryState.value = AIContentState.Success(content)
                        try {
                            AnalyticsService.trackSummaryGenerated(noteId, content.summary?.length ?: 0)
                        } catch (e: Exception) {
                            Log.e("AIViewModel", "Error tracking summary analytics", e)
                        }
                    },
                    onFailure = { exception ->
                        failGeneration(_summaryState, previous, exception, "Failed to generate summary", ErrorReportingService.UserFlow.GENERATE_SUMMARY)
                    }
                )
            } catch (e: Exception) {
                Log.e("AIViewModel", "Unexpected error generating summary", e)
                failGeneration(_summaryState, previous, Exception("Failed to generate summary. Please try again."), "", null)
                ErrorReportingService.reportError(ErrorReportingService.UserFlow.GENERATE_SUMMARY, e)
            }
        }
    }

    fun generateQuiz(token: String, noteId: String, difficulty: String = "medium", numQuestions: Int = 5, language: String = "english") {
        viewModelScope.launch {
            val previous = _quizState.value
            _quizState.value = AIContentState.Loading

            // Use pre-generated content for tutorial note
            if (noteId == TutorialContent.TUTORIAL_ID) {
                val content = TutorialContent.createQuizContent()
                _quizState.value = AIContentState.Success(content)
                AnalyticsService.trackQuizGenerated(content.questions?.quizQuestions?.size ?: 0)
                return@launch
            }

            val options = AIOptions(difficulty = difficulty, numQuestions = numQuestions, language = language)
            repository.generateAIContent(token, noteId, "quiz", options).fold(
                onSuccess = { content ->
                    _quizState.value = AIContentState.Success(content)
                    AnalyticsService.trackQuizGenerated(content.questions?.quizQuestions?.size ?: 0)
                },
                onFailure = { exception ->
                    failGeneration(_quizState, previous, exception, "Failed to generate quiz", ErrorReportingService.UserFlow.GENERATE_QUIZ)
                }
            )
        }
    }

    fun generateFlashcards(
        token: String,
        noteId: String,
        numCards: Int = 10,
        language: String = "english"
    ) {
        viewModelScope.launch {
            val previous = _flashcardsState.value
            _flashcardsState.value = AIContentState.Loading

            // Use pre-generated content for tutorial note
            if (noteId == TutorialContent.TUTORIAL_ID) {
                val content = TutorialContent.createFlashcardsContent()
                _flashcardsState.value = AIContentState.Success(content)
                AnalyticsService.trackFlashcardsGenerated(content.flashcards?.size ?: 0)
                return@launch
            }

            // Send both numCards and count for compatibility
            val options = AIOptions(numCards = numCards, count = numCards, language = language)
            repository.generateAIContent(token, noteId, "flashcards", options).fold(
                onSuccess = { content ->
                    _flashcardsState.value = AIContentState.Success(content)
                    AnalyticsService.trackFlashcardsGenerated(content.flashcards?.size ?: 0)
                },
                onFailure = { exception ->
                    failGeneration(_flashcardsState, previous, exception, "Failed to generate flashcards", ErrorReportingService.UserFlow.GENERATE_FLASHCARDS)
                }
            )
        }
    }

    fun generateInfographic(
        token: String,
        noteId: String,
        style: String = "modern",
        language: String = "english"
    ) {
        viewModelScope.launch {
            _infographicState.value = AIContentState.Loading

            val options = AIOptions(style = style, language = language)
            try {
                repository.generateInfographic(token, noteId, options).fold(
                    onSuccess = { data ->
                        _infographicState.value = AIContentState.Success(data)
                        Log.d("AIViewModel", "Infographic generated for note: $noteId, style: $style")
                    },
                    onFailure = { exception ->
                        Log.e("AIViewModel", "Failed to generate infographic", exception)
                        ErrorReportingService.reportError(
                            ErrorReportingService.UserFlow.GENERATE_INFOGRAPHIC,
                            exception,
                            "Note: $noteId, Style: $style"
                        )
                        _infographicState.value = AIContentState.Error(
                            exception.message ?: "Failed to generate infographic",
                            dailyLimit = exception is FreeTierErrors.DailyLimitException
                        )
                    }
                )
            } catch (e: Exception) {
                Log.e("AIViewModel", "Unexpected error generating infographic", e)
                ErrorReportingService.reportError(ErrorReportingService.UserFlow.GENERATE_INFOGRAPHIC, e, "Note: $noteId")
                _infographicState.value = AIContentState.Error(e.message ?: "Failed to generate infographic")
            }
        }
    }

    fun generatePodcast(
        token: String,
        noteId: String,
        generateAudio: Boolean = true,
        duration: String = "medium",
        voice: String = "nova",
        instructions: String? = null,
        language: String = "english"
    ) {
        viewModelScope.launch {
            _podcastState.value = AIContentState.Loading

            // Use pre-generated content for tutorial note (script only, no audio)
            if (noteId == TutorialContent.TUTORIAL_ID) {
                val content = TutorialContent.createPodcastContent()
                _podcastState.value = AIContentState.Success(content)
                AnalyticsService.trackPodcastGenerated(0)
                return@launch
            }

            val options = AIOptions(
                duration = duration,
                style = "conversational",
                generateAudio = generateAudio,
                voice = voice,
                instructions = instructions,
                language = language
            )

            try {
                // Start generation
                val request = GenerateAIRequest(noteId, "podcast", options)
                val startResult = repository.startPodcastGeneration(token, request)

                // Check if podcast generation started successfully
                startResult.fold(
                    onSuccess = {
                        Log.d("AIViewModel", "Podcast generation started for note: $noteId")
                    },
                    onFailure = { exception ->
                        Log.e("AIViewModel", "Failed to start podcast generation", exception)
                        ErrorReportingService.reportError(
                            ErrorReportingService.UserFlow.GENERATE_PODCAST,
                            exception,
                            "Failed to start generation for note: $noteId"
                        )
                        _podcastState.value = AIContentState.Error("Failed to start podcast generation. Please try again.")
                        return@launch
                    }
                )

                // Poll for completion every 2 seconds, up to 7 minutes (210 attempts).
                // Long-duration podcasts (15-20 min runtime) can have 25-30 segments
                // each TTS-rendered server-side at ~2s each, plus script generation
                // and upload — well over the previous 3-minute cap.
                repeat(210) { attempt ->
                    delay(2000) // Wait 2 seconds

                    val statusResult = repository.getPodcastStatus(token, noteId)
                    statusResult.fold(
                        onSuccess = { status ->
                            when (status.status) {
                                "ready" -> {
                                    // Convert to AIContentData
                                    val content = AIContentData(
                                        id = status.id ?: "",
                                        noteId = status.note_id ?: noteId,
                                        script = status.script,
                                        audioUrl = status.audio_url,
                                        duration = status.duration
                                    )
                                    _podcastState.value = AIContentState.Success(content)
                                    AnalyticsService.trackPodcastGenerated(0) // Duration unknown at this point
                                    return@launch
                                }
                                "failed" -> {
                                    // Podcast generation failed on the server
                                    val errorMessage = status.message ?: "Podcast generation failed on server"
                                    Log.e("AIViewModel", "Podcast generation failed: $errorMessage")
                                    ErrorReportingService.reportError(
                                        ErrorReportingService.UserFlow.GENERATE_PODCAST,
                                        Exception(errorMessage),
                                        "Note: $noteId, Attempt: $attempt"
                                    )
                                    _podcastState.value = AIContentState.Error(errorMessage)
                                    return@launch
                                }
                                "generating" -> {
                                    // Continue polling
                                }
                                "not_found" -> {
                                    // Continue polling (might not be saved yet)
                                }
                            }
                        },
                        onFailure = {
                            // Continue polling on error
                            Log.w("AIViewModel", "Podcast status check failed, attempt: $attempt", it)
                        }
                    )
                }

                // Timeout after 7 minutes (210 attempts × 2s)
                val timeoutError = "Podcast generation is taking longer than expected. Try loading this note again in a few minutes."
                ErrorReportingService.reportError(
                    ErrorReportingService.UserFlow.GENERATE_PODCAST,
                    Exception("Timeout after 7 minutes"),
                    "Note: $noteId"
                )
                _podcastState.value = AIContentState.Error(timeoutError)

            } catch (e: Exception) {
                Log.e("AIViewModel", "Unexpected error generating podcast", e)
                ErrorReportingService.reportError(ErrorReportingService.UserFlow.GENERATE_PODCAST, e, "Note: $noteId")
                _podcastState.value = AIContentState.Error(e.message ?: "Failed to start podcast generation")
            }
        }
    }

    /**
     * Load existing AI content for a note
     */
    fun loadExistingContent(token: String, noteId: String) {
        viewModelScope.launch {
            try {
                val result = repository.getNoteWithAIContent(token, noteId)
                result.fold(
                    onSuccess = { noteDetail ->
                        // Extract AI content from the note detail
                        val aiContentList = noteDetail.data?.aiContent ?: emptyList()

                        // Group by content type and load the most recent of each
                        val summary = aiContentList
                            .filter { it.contentType == "summary" }
                            .maxByOrNull { it.createdAt }

                        val podcast = aiContentList
                            .filter { it.contentType == "podcast" }
                            .maxByOrNull { it.createdAt }

                        val quiz = aiContentList
                            .filter { it.contentType == "quiz" }
                            .maxByOrNull { it.createdAt }

                        val flashcards = aiContentList
                            .filter { it.contentType == "flashcards" }
                            .maxByOrNull { it.createdAt }

                        // Update states - set to Success if content exists, otherwise keep as Idle
                        // Wrap content safely to ensure proper type handling
                        _summaryState.value = summary?.let {
                            try {
                                AIContentState.Success(it.content)
                            } catch (e: Exception) {
                                Log.e("AIViewModel", "Error casting summary content", e)
                                AIContentState.Idle
                            }
                        } ?: AIContentState.Idle

                        _podcastState.value = podcast?.let {
                            try {
                                AIContentState.Success(it.content)
                            } catch (e: Exception) {
                                Log.e("AIViewModel", "Error casting podcast content", e)
                                AIContentState.Idle
                            }
                        } ?: AIContentState.Idle

                        _quizState.value = quiz?.let {
                            try {
                                AIContentState.Success(it.content)
                            } catch (e: Exception) {
                                Log.e("AIViewModel", "Error casting quiz content", e)
                                AIContentState.Idle
                            }
                        } ?: AIContentState.Idle

                        _flashcardsState.value = flashcards?.let {
                            try {
                                AIContentState.Success(it.content)
                            } catch (e: Exception) {
                                Log.e("AIViewModel", "Error casting flashcards content", e)
                                AIContentState.Idle
                            }
                        } ?: AIContentState.Idle

                    },
                    onFailure = {
                        // Silently fail - just means no content exists yet
                        Log.e("AIViewModel", "Failed to load AI content", it)
                    }
                )
            } catch (e: Exception) {
                Log.e("AIViewModel", "Error loading AI content", e)
            }
        }
    }

    fun generateDiagram(token: String, noteId: String, style: String = "flowchart", language: String = "english") {
        viewModelScope.launch {
            _diagramState.value = AIContentState.Loading
            val options = AIOptions(style = style, language = language)
            try {
                repository.generateAIContent(token, noteId, "diagram", options).fold(
                    onSuccess = { content ->
                        _diagramState.value = AIContentState.Success(content)
                    },
                    onFailure = { exception ->
                        Log.e("AIViewModel", "Failed to generate diagram", exception)
                        ErrorReportingService.reportError(
                            ErrorReportingService.UserFlow.GENERATE_DIAGRAM,
                            exception,
                            "Note: $noteId, Style: $style"
                        )
                        _diagramState.value = AIContentState.Error(exception.message ?: "Failed to generate diagram")
                    }
                )
            } catch (e: Exception) {
                Log.e("AIViewModel", "Unexpected error generating diagram", e)
                ErrorReportingService.reportError(ErrorReportingService.UserFlow.GENERATE_DIAGRAM, e, "Note: $noteId")
                _diagramState.value = AIContentState.Error(e.message ?: "Failed to generate diagram")
            }
        }
    }

    /**
     * Chat with note content
     * Returns the AI's response as a string
     */
    suspend fun chatWithNote(
        authToken: String,
        noteId: String,
        question: String,
        conversationHistory: List<ChatMessage> = emptyList(),
        language: String = "english"
    ): String = withContext(Dispatchers.IO) {
        // Tutorial sentinel id (00000000-...) doesn't exist on the server —
        // server-side it lives under a per-install generated UUID. Translate
        // before hitting chat so we don't 404.
        val effectiveNoteId = if (noteId == TutorialContent.TUTORIAL_ID) {
            TutorialManager.getServerId(ScribeAIApplication.appContext) ?: noteId
        } else {
            noteId
        }
        try {
            val result = repository.chatWithNote(authToken, effectiveNoteId, question, conversationHistory, language)
            result.fold(
                onSuccess = { response ->
                    AnalyticsService.trackChatMessageSent(noteId, question.length)
                    AnalyticsService.trackChatUsed()
                    response.answer
                },
                onFailure = { exception ->
                    throw exception
                }
            )
        } catch (e: Exception) {
            Log.e("AIViewModel", "Error in chat", e)
            throw e
        }
    }

    fun resetState(contentType: String) {
        when (contentType) {
            "summary" -> _summaryState.value = AIContentState.Idle
            "quiz" -> _quizState.value = AIContentState.Idle
            "flashcards" -> _flashcardsState.value = AIContentState.Idle
            "podcast" -> _podcastState.value = AIContentState.Idle
            "diagram" -> _diagramState.value = AIContentState.Idle
            "infographic" -> _infographicState.value = AIContentState.Idle
            "mindmap" -> _mindMapState.value = AIContentState.Idle
            "tts" -> _ttsState.value = AIContentState.Idle
        }
    }

    /**
     * Reset all AI content states when switching to a different note.
     * This prevents showing stale content from the previous note.
     */
    fun resetAllStates() {
        _summaryState.value = AIContentState.Idle
        _quizState.value = AIContentState.Idle
        _flashcardsState.value = AIContentState.Idle
        _podcastState.value = AIContentState.Idle
        _diagramState.value = AIContentState.Idle
        _infographicState.value = AIContentState.Idle
        _mindMapState.value = AIContentState.Idle
        _ttsState.value = AIContentState.Idle
        _generationNotice.value = null
    }

    fun generateMindMap(
        token: String,
        noteId: String,
        includeExploration: Boolean = true,
        language: String = "english"
    ) {
        viewModelScope.launch {
            val previous = _mindMapState.value
            _mindMapState.value = AIContentState.Loading
            try {
                repository.generateMindMap(token, noteId, includeExploration, language).fold(
                    onSuccess = { data ->
                        _mindMapState.value = AIContentState.Success(data)
                    },
                    onFailure = { exception ->
                        Log.e("AIViewModel", "Failed to generate mind map", exception)
                        failGeneration(_mindMapState, previous, exception, "Failed to generate mind map", null)
                    }
                )
            } catch (e: Exception) {
                Log.e("AIViewModel", "Unexpected error generating mind map", e)
                failGeneration(_mindMapState, previous, e, "Failed to generate mind map", null)
            }
        }
    }

    fun loadMindMap(token: String, noteId: String) {
        viewModelScope.launch {
            _mindMapState.value = AIContentState.Loading
            try {
                repository.getMindMap(token, noteId).fold(
                    onSuccess = { data ->
                        if (data != null) {
                            _mindMapState.value = AIContentState.Success(data)
                        } else {
                            _mindMapState.value = AIContentState.Idle
                        }
                    },
                    onFailure = {
                        _mindMapState.value = AIContentState.Idle
                    }
                )
            } catch (e: Exception) {
                _mindMapState.value = AIContentState.Idle
            }
        }
    }

    fun generateTTS(token: String, noteId: String, voice: String = "nova") {
        viewModelScope.launch {
            _ttsState.value = AIContentState.Loading
            try {
                repository.generateTTSForNote(token, noteId, voice).fold(
                    onSuccess = { data ->
                        _ttsState.value = AIContentState.Success(data)
                    },
                    onFailure = { exception ->
                        Log.e("AIViewModel", "Failed to generate TTS", exception)
                        _ttsState.value = AIContentState.Error(exception.message ?: "Failed to generate audio")
                    }
                )
            } catch (e: Exception) {
                Log.e("AIViewModel", "Unexpected error generating TTS", e)
                _ttsState.value = AIContentState.Error(e.message ?: "Failed to generate audio")
            }
        }
    }

    fun loadTTS(token: String, noteId: String) {
        viewModelScope.launch {
            try {
                repository.getTTSForNote(token, noteId).fold(
                    onSuccess = { data ->
                        if (data != null) {
                            _ttsState.value = AIContentState.Success(data)
                        }
                        // else keep Idle
                    },
                    onFailure = { /* keep Idle */ }
                )
            } catch (e: Exception) {
                // keep Idle
            }
        }
    }
}

data class ChatMessage(
    val id: String = System.currentTimeMillis().toString(),
    val text: String,
    val isUser: Boolean,
    val timestamp: Long = System.currentTimeMillis()
)