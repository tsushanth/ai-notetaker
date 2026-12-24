package com.kreativekoala.scribeai.data.repository

import android.util.Log
import com.kreativekoala.scribeai.BuildConfig.BASE_URL
import com.kreativekoala.scribeai.data.api.NetworkError
import com.kreativekoala.scribeai.data.api.RetrofitClient
import com.kreativekoala.scribeai.data.models.*
import com.kreativekoala.scribeai.viewmodel.ChatMessage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import com.kreativekoala.scribeai.utils.FreeTierErrors
import okhttp3.MultipartBody
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import com.kreativekoala.scribeai.utils.AppStrings
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.utils.ErrorReportingService

/** HTTP 404 on the notes list: the user simply has no notes yet. Typed so callers do not depend on message text. */
class NotesNotFoundException(message: String) : Exception(message)

class NoteRepository {

    companion object {
        private const val TAG = "NoteRepository"
    }

    private val apiService = RetrofitClient.apiService

    /**
     * Parse exception into user-friendly error message
     */
    private fun parseError(e: Exception): String {
        val networkError = RetrofitClient.parseNetworkError(e)
        return networkError.message
    }

    suspend fun getNotes(token: String, page: Int = 1, limit: Int = 20): Result<NotesListResponse> {
        return withContext(Dispatchers.IO) {
            try {
                Log.d(TAG, "📡 Fetching notes - page: $page, limit: $limit")

                val response = apiService.getNotes("Bearer $token", page, limit)

                if (response.isSuccessful && response.body() != null) {
                    val body = response.body()!!
                    Log.d(TAG, "✅ Notes fetched: ${body.data?.size ?: 0} notes (page: $page, total: ${body.pagination?.total ?: 0})")
                    Result.success(body)
                } else {
                    val errorBody = response.errorBody()?.string()
                    val errorMessage = when (response.code()) {
                        401 -> AppStrings.get(R.string.error_session_expired)
                        403 -> AppStrings.get(R.string.error_access_denied)
                        404 -> AppStrings.get(R.string.error_notes_not_found)
                        500, 502, 503, 504 -> AppStrings.get(R.string.error_server)
                        else -> AppStrings.get(R.string.error_notes_load_code, response.code())
                    }
                    Log.e(TAG, "❌ getNotes failed: $errorMessage - $errorBody")
                    Result.failure(if (response.code() == 404) NotesNotFoundException(errorMessage) else Exception(errorMessage))
                }
            } catch (e: Exception) {
                Log.e(TAG, "❌ getNotes exception: ${e.javaClass.simpleName} - ${e.message}")
                Result.failure(Exception(parseError(e)))
            }
        }
    }
    
    suspend fun getNote(token: String, noteId: String): Result<Note> {
        return withContext(Dispatchers.IO) {
            try {
                val response = apiService.getNote("Bearer $token", noteId)
                if (response.isSuccessful && response.body()?.data != null) {
                    Result.success(response.body()!!.data!!)
                } else {
                    Result.failure(Exception(AppStrings.get(R.string.error_note_fetch)))
                }
            } catch (e: Exception) {
                Result.failure(e)
            }
        }
    }
    
    suspend fun createNote(token: String, request: CreateNoteRequest): Result<Note> {
        return withContext(Dispatchers.IO) {
            try {
                val response = apiService.createNote("Bearer $token", request)
                if (response.isSuccessful && response.body()?.data != null) {
                    Result.success(response.body()!!.data!!)
                } else {
                    Result.failure(Exception(AppStrings.get(R.string.error_note_create)))
                }
            } catch (e: Exception) {
                Result.failure(e)
            }
        }
    }
    
    suspend fun deleteNote(token: String, noteId: String): Result<Boolean> {
        return withContext(Dispatchers.IO) {
            try {
                val response = apiService.deleteNote("Bearer $token", noteId)
                if (response.isSuccessful) {
                    Result.success(true)
                } else {
                    Result.failure(Exception(AppStrings.get(R.string.error_note_delete)))
                }
            } catch (e: Exception) {
                Result.failure(e)
            }
        }
    }

    suspend fun updateNote(token: String, noteId: String, request: UpdateNoteRequest): Result<Note> {
        return withContext(Dispatchers.IO) {
            try {
                val response = apiService.updateNote("Bearer $token", noteId, request)
                if (response.isSuccessful && response.body()?.data != null) {
                    Result.success(response.body()!!.data!!)
                } else {
                    val errorBody = response.errorBody()?.string()
                    Log.e(TAG, "Update note failed: ${response.code()} - $errorBody")
                    Result.failure(Exception(AppStrings.get(R.string.error_note_update)))
                }
            } catch (e: Exception) {
                Log.e(TAG, "Exception updating note", e)
                Result.failure(e)
            }
        }
    }

    /**
     * Upload audio recording
     */
    suspend fun uploadRecording(
        token: String,
        audioFile: File,
        title: String
    ): Result<RecordingResponse> {
        return withContext(Dispatchers.IO) {
            try {
                Log.d("NoteRepository", "Uploading recording: ${audioFile.name}, size: ${audioFile.length()}")

                // Determine MIME type based on file extension
                val mimeType = when {
                    audioFile.name.endsWith(".m4a", ignoreCase = true) -> "audio/m4a"
                    audioFile.name.endsWith(".mp4", ignoreCase = true) -> "audio/mp4"
                    audioFile.name.endsWith(".aac", ignoreCase = true) -> "audio/aac"
                    audioFile.name.endsWith(".mp3", ignoreCase = true) -> "audio/mpeg"
                    audioFile.name.endsWith(".wav", ignoreCase = true) -> "audio/wav"
                    audioFile.name.endsWith(".webm", ignoreCase = true) -> "audio/webm"
                    else -> "audio/mp4" // Default fallback
                }

                Log.d("NoteRepository", "Using MIME type: $mimeType")

                // Create request body for the file with correct MIME type
                val requestFile = audioFile.asRequestBody(mimeType.toMediaTypeOrNull())
                val audioPart = MultipartBody.Part.createFormData(
                    "audio",
                    audioFile.name,
                    requestFile
                )

                // Create request body for title
                val titleBody = title.toRequestBody("text/plain".toMediaTypeOrNull())

                // Make API call
                val response = apiService.uploadRecording(
                    token = "Bearer $token",
                    audio = audioPart,
                    noteId = null,
                    title = titleBody
                )

                if (response.isSuccessful && response.body() != null) {
                    Log.d("NoteRepository", "Recording uploaded successfully: ${response.body()?.data?.id}")
                    Result.success(response.body()!!)
                } else {
                    val errorBody = response.errorBody()?.string()
                    Log.e("NoteRepository", "Upload failed: ${response.code()} - $errorBody")
                    Result.failure(generationFailure(response.code(), errorBody) { Exception(errorBody ?: AppStrings.get(R.string.error_upload_generic)) })
                }
            } catch (e: Exception) {
                Log.e("NoteRepository", "Exception uploading recording", e)
                Result.failure(e)
            }
        }
    }

    /**
     * Transcribe recording
     */
    suspend fun transcribeRecording(
        token: String,
        recordingId: String
    ): Result<TranscriptionResponse> {
        return withContext(Dispatchers.IO) {
            try {
                Log.d("NoteRepository", "Transcribing recording: $recordingId")

                val response = apiService.transcribeRecording(
                    token = "Bearer $token",
                    request = mapOf("recording_id" to recordingId)
                )

                if (response.isSuccessful && response.body() != null) {
                    Log.d("NoteRepository", "Transcription successful")
                    Result.success(response.body()!!)
                } else {
                    val errorBody = response.errorBody()?.string()
                    Log.e("NoteRepository", "Transcription failed: ${response.code()} - $errorBody")
                    Result.failure(generationFailure(response.code(), errorBody) { Exception(errorBody ?: AppStrings.get(R.string.error_transcription_generic)) })
                }
            } catch (e: Exception) {
                Log.e("NoteRepository", "Exception during transcription", e)
                Result.failure(e)
            }
        }
    }

    
    suspend fun uploadPDF(token: String, pdfFile: File, title: String? = null): Result<Note> {
        return withContext(Dispatchers.IO) {
            try {
                val requestFile = pdfFile.asRequestBody("application/pdf".toMediaTypeOrNull())
                val body = MultipartBody.Part.createFormData("file", pdfFile.name, requestFile)
                
                val titleBody = title?.toRequestBody("text/plain".toMediaTypeOrNull())
                
                val response = apiService.uploadPDF("Bearer $token", body, titleBody)
                if (response.isSuccessful && response.body()?.data != null) {
                    Result.success(response.body()!!.data!!)
                } else {
                    Result.failure(generationFailure(response.code(), response.errorBody()?.string()) { Exception(AppStrings.get(R.string.error_pdf_upload)) })
                }
            } catch (e: Exception) {
                Result.failure(e)
            }
        }
    }
    
    suspend fun generateAIContent(
        token: String,
        noteId: String,
        contentType: String,
        options: AIOptions? = null
    ): Result<AIContentData> {
        return withContext(Dispatchers.IO) {
            try {
                val request = GenerateAIRequest(noteId, contentType, options)
                val response = when (contentType) {
                    "summary" -> apiService.generateSummary("Bearer $token", request)
                    "quiz" -> apiService.generateQuiz("Bearer $token", request)
                    "flashcards" -> apiService.generateFlashcards("Bearer $token", request)
                    "podcast" -> apiService.generatePodcast("Bearer $token", request)
                    "diagram" -> apiService.generateDiagram("Bearer $token", request)
                    else -> return@withContext Result.failure(Exception(AppStrings.get(R.string.error_invalid_content_type)))
                }

                if (response.isSuccessful) {
                    val body = response.body()
                    val data = body?.data
                    if (data != null) {
                        Result.success(data)
                    } else {
                        Log.e(TAG, "❌ generateAIContent: response successful but data is null")
                        Result.failure(Exception(AppStrings.get(R.string.error_no_content)))
                    }
                } else {
                    // Handle subscription-related errors
                    val errorBody = response.errorBody()?.string() ?: ""
                    val errorMessage = when (response.code()) {
                        401 -> AppStrings.get(R.string.error_session_expired)
                        // Everything except podcasts, infographics and the meeting bot is free: no upgrade prompt here.
                        402, 403 -> AppStrings.get(R.string.error_try_again_later)
                        429 -> "" // a daily limit: generationFailure reads the message
                        500, 502, 503, 504 -> AppStrings.get(R.string.error_server)
                        else -> AppStrings.get(R.string.error_generate_content)
                    }
                    Log.e(TAG, "❌ generateAIContent failed: ${response.code()} - $errorBody")
                    Result.failure(generationFailure(response.code(), errorBody) { SubscriptionException(errorMessage, response.code()) })
                }
            } catch (e: ClassCastException) {
                Log.e(TAG, "❌ generateAIContent ClassCastException - possible API response format mismatch", e)
                Result.failure(Exception(AppStrings.get(R.string.error_unexpected_format)))
            } catch (e: Exception) {
                Log.e(TAG, "❌ generateAIContent exception", e)
                Result.failure(e)
            }
        }
    }

    suspend fun generateInfographic(
        token: String,
        noteId: String,
        options: AIOptions? = null
    ): Result<InfographicData> {
        return withContext(Dispatchers.IO) {
            try {
                val request = GenerateAIRequest(noteId, "infographic", options)
                val response = apiService.generateInfographic("Bearer $token", request)

                if (response.isSuccessful && response.body()?.data != null) {
                    Result.success(response.body()!!.data!!)
                } else {
                    val errorBody = response.errorBody()?.string() ?: ""
                    val errorMessage = when (response.code()) {
                        401 -> AppStrings.get(R.string.error_session_expired)
                        403, 402 -> AppStrings.get(R.string.error_infographic_pro)
                        429 -> "" // a daily limit: generationFailure reads the message
                        else -> AppStrings.get(R.string.error_infographic_generate)
                    }
                    Log.e(TAG, "❌ generateInfographic failed: ${response.code()} - $errorBody")
                    Result.failure(generationFailure(response.code(), errorBody) { SubscriptionException(errorMessage, response.code()) })
                }
            } catch (e: Exception) {
                Log.e(TAG, "❌ generateInfographic exception", e)
                Result.failure(e)
            }
        }
    }

    /**
     * The failure of a refused upload, transcription, generate or chat request. A daily limit (429) is always a
     * [FreeTierErrors.DailyLimitException]: the screens can tell it from something that broke (they keep the result
     * already shown and offer no retry), and it is never reported as a failed flow (ReportRules.isDailyLimit).
     */
    private fun generationFailure(status: Int, errorBody: String?, other: () -> Exception): Exception =
        if (status == 429) FreeTierErrors.dailyLimitException(errorBody) else other()

    /**
     * Custom exception for subscription-related errors
     */
    class SubscriptionException(message: String, val code: Int) : Exception(message) {
        val requiresUpgrade: Boolean
            get() = code == 402 || code == 403
    }

    suspend fun startPodcastGeneration(
        token: String,
        request: GenerateAIRequest
    ): Result<Unit> {
        return withContext(Dispatchers.IO) {
            try {
                val response = apiService.startPodcastGeneration("Bearer $token", request)
                if (response.isSuccessful) {
                    Result.success(Unit)
                } else {
                    // Handle subscription-related errors for podcast generation
                    val errorBody = response.errorBody()?.string() ?: ""
                    val errorMessage = when (response.code()) {
                        401 -> AppStrings.get(R.string.error_session_expired)
                        403, 402 -> AppStrings.get(R.string.error_podcast_pro)
                        429 -> "" // a daily limit: generationFailure reads the message
                        else -> AppStrings.get(R.string.error_podcast_start)
                    }
                    Log.e(TAG, "❌ startPodcastGeneration failed: ${response.code()} - $errorBody")
                    Result.failure(generationFailure(response.code(), errorBody) { SubscriptionException(errorMessage, response.code()) })
                }
            } catch (e: Exception) {
                Log.e(TAG, "❌ startPodcastGeneration exception", e)
                Result.failure(e)
            }
        }
    }

    suspend fun getPodcastStatus(
        token: String,
        noteId: String
    ): Result<PodcastStatus> {
        return withContext(Dispatchers.IO) {
            try {
                val response = apiService.getPodcastStatus("Bearer $token", noteId)
                if (response.isSuccessful && response.body()?.data != null) {
                    Result.success(response.body()!!.data!!)
                } else {
                    Result.failure(Exception(AppStrings.get(R.string.error_status_fetch)))
                }
            } catch (e: Exception) {
                Result.failure(e)
            }
        }
    }

    suspend fun generateMindMap(
        token: String,
        noteId: String,
        includeExploration: Boolean = true,
        language: String = "english"
    ): Result<MindMapData> {
        return withContext(Dispatchers.IO) {
            try {
                val request = MindMapGenerateRequest(
                    noteId = noteId,
                    options = MindMapOptions(language = language, includeExploration = includeExploration)
                )
                val response = apiService.generateMindMap("Bearer $token", request)
                if (response.isSuccessful && response.body()?.data != null) {
                    Result.success(response.body()!!.data!!)
                } else {
                    val errorBody = response.errorBody()?.string() ?: ""
                    val errorMessage = when (response.code()) {
                        401 -> AppStrings.get(R.string.error_session_expired)
                        402, 403 -> AppStrings.get(R.string.error_try_again_later)
                        429 -> "" // a daily limit: generationFailure reads the message
                        else -> AppStrings.get(R.string.error_mind_map_generate)
                    }
                    Log.e(TAG, "❌ generateMindMap failed: ${response.code()} - $errorBody")
                    ErrorReportingService.reportHttp(ErrorReportingService.UserFlow.GENERATE_MINDMAP, response.code())
                    Result.failure(generationFailure(response.code(), errorBody) { Exception(errorMessage) })
                }
            } catch (e: Exception) {
                Log.e(TAG, "❌ generateMindMap exception", e)
                ErrorReportingService.reportException(ErrorReportingService.UserFlow.GENERATE_MINDMAP, e)
                Result.failure(e)
            }
        }
    }

    suspend fun getMindMap(token: String, noteId: String): Result<MindMapData?> {
        return withContext(Dispatchers.IO) {
            try {
                // Fetch note with all AI content, then find mindmap content
                val response = apiService.getNoteWithAIContent("Bearer $token", noteId)
                if (response.isSuccessful && response.body() != null) {
                    val aiContentList = response.body()!!.data?.aiContent ?: emptyList()
                    val mindmapItem = aiContentList
                        .filter { it.contentType == "mindmap" }
                        .maxByOrNull { it.createdAt }

                    if (mindmapItem != null) {
                        val content = mindmapItem.content
                        val nodes = content.mindMapNodes
                        if (nodes != null) {
                            Result.success(MindMapData(
                                id = content.id,
                                noteId = content.noteId ?: noteId,
                                title = content.title ?: content.mindMapTitle, // server saves as "title"
                                nodes = nodes,
                                createdAt = mindmapItem.createdAt
                            ))
                        } else {
                            Result.success(null)
                        }
                    } else {
                        Result.success(null)
                    }
                } else {
                    Result.success(null)
                }
            } catch (e: Exception) {
                Log.w(TAG, "getMindMap: could not load existing mindmap", e)
                Result.success(null) // Not found is OK
            }
        }
    }

    suspend fun generateTTSForNote(
        token: String,
        noteId: String,
        voice: String = "nova",
        speed: Double = 1.0
    ): Result<TTSData> {
        return withContext(Dispatchers.IO) {
            try {
                val request = TTSGenerateRequest(noteId = noteId, voice = voice, speed = speed)
                val response = apiService.generateTTS("Bearer $token", request)
                if (response.isSuccessful && response.body()?.data != null) {
                    Result.success(response.body()!!.data!!)
                } else {
                    val errorBody = response.errorBody()?.string() ?: ""
                    val stillGenerating = errorBody.contains("TTS_STILL_GENERATING")
                    // 422 + TTS_ code: the server explains why (no text, too long, busy) and has already counted it.
                    val refusal = com.kreativekoala.scribeai.tts.ReadAloudRefusal.messageFor(response.code(), errorBody)
                    val errorMessage = when {
                        stillGenerating -> AppStrings.get(R.string.tts_still_generating)
                        refusal != null -> refusal
                        response.code() == 401 -> AppStrings.get(R.string.error_session_expired)
                        response.code() == 402 || response.code() == 403 -> AppStrings.get(R.string.error_try_again_later)
                        response.code() == 429 -> FreeTierErrors.dailyLimitMessage(errorBody)
                        else -> AppStrings.get(R.string.error_audio_generate)
                    }
                    Log.e(TAG, "❌ generateTTS failed: ${response.code()} - $errorBody")
                    if (!stillGenerating && refusal == null) ErrorReportingService.reportHttp(ErrorReportingService.UserFlow.READ_ALOUD, response.code())
                    Result.failure(Exception(errorMessage))
                }
            } catch (e: Exception) {
                Log.e(TAG, "❌ generateTTS exception", e)
                ErrorReportingService.reportException(ErrorReportingService.UserFlow.READ_ALOUD, e)
                Result.failure(e)
            }
        }
    }

    suspend fun getTTSForNote(token: String, noteId: String): Result<TTSData?> {
        return withContext(Dispatchers.IO) {
            try {
                val response = apiService.getTTSForNote("Bearer $token", noteId)
                if (response.isSuccessful && response.body()?.data != null) {
                    Result.success(response.body()!!.data)
                } else {
                    Result.success(null)
                }
            } catch (e: Exception) {
                Result.success(null)
            }
        }
    }

    suspend fun getNoteWithAIContent(token: String, noteId: String): Result<NoteDetailResponse> {
        return withContext(Dispatchers.IO) {
            try {
                val response = apiService.getNoteWithAIContent("Bearer $token", noteId)
                if (response.isSuccessful && response.body() != null) {
                    Result.success(response.body()!!)
                } else {
                    Result.failure(Exception(AppStrings.get(R.string.error_note_ai_fetch)))
                }
            } catch (e: Exception) {
                Result.failure(e)
            }
        }
    }


    suspend fun chatWithNote(
        token: String,
        noteId: String,
        question: String,
        conversationHistory: List<ChatMessage> = emptyList(),
        language: String = "english"
    ): Result<ChatResponse> = withContext(Dispatchers.IO) {
        try {
            val requestBody = ChatRequest(
                note_id = noteId,
                question = question,
                language = language,
                conversation_history = conversationHistory.map {
                    ChatHistoryItem(it.text, it.isUser)
                }
            )

            val response = apiService.chatWithNote("Bearer $token", requestBody)

            if (response.isSuccessful && response.body()?.data != null) {
                Result.success(response.body()!!.data!!)
            } else {
                val errorBody = response.errorBody()?.string()
                Log.e("NoteRepository", "Chat failed: ${response.code()} - $errorBody")
                ErrorReportingService.reportHttp(ErrorReportingService.UserFlow.CHAT_WITH_NOTE, response.code())
                Result.failure(generationFailure(response.code(), errorBody) { Exception(errorBody ?: AppStrings.get(R.string.error_note_chat)) })
            }
        } catch (e: Exception) {
            Log.e("NoteRepository", "Error in chat", e)
            ErrorReportingService.reportException(ErrorReportingService.UserFlow.CHAT_WITH_NOTE, e)
            Result.failure(e)
        }
    }
}
