package com.kreativekoala.scribeai.utils

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.core.content.FileProvider
import com.kreativekoala.scribeai.data.api.RetrofitClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.text.BreakIterator
import java.util.Locale

enum class ExportFormat(val extension: String, val mimeType: String) {
    PDF("pdf", "application/pdf"),
    DOCX("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
}

sealed class ExportResult {
    data class Success(val fileUri: Uri, val mimeType: String) : ExportResult()
    data class Error(val message: String) : ExportResult()
}

// What file systems refuse, broken characters, and invisible direction marks, which can disguise a name.
private val NOT_IN_FILE_NAMES = Regex("[\\\\/:*?\"<>|\\p{Cc}\\p{Cs}\\p{Zl}\\p{Zp}\\u061C\\u200E\\u200F\\u202A-\\u202E\\u2066-\\u2069]+")
private const val MAX_TITLE_BYTES = 150 // file systems allow 255 for the whole name; a Hindi letter takes 3

/** "<title> - Scribe AI.pdf", in the title's own script. Same rule as the server's noteExport/fileName.js. */
internal fun exportFileName(title: String, extension: String): String {
    val clean = title.replace(NOT_IN_FILE_NAMES, " ").replace(Regex("[\\s\\p{Z}]+"), " ").trimStart(' ', '.')
    return "${cutToBytes(clean, MAX_TITLE_BYTES).trimEnd(' ', '.').ifEmpty { "Note" }} - Scribe AI.$extension"
}

/** Cuts between characters as a reader sees them, so a letter keeps its vowel sign. */
private fun cutToBytes(text: String, maxBytes: Int): String {
    val characters = BreakIterator.getCharacterInstance(Locale.ROOT).apply { setText(text) }
    var end = 0
    var bytes = 0
    while (true) {
        val next = characters.next()
        if (next == BreakIterator.DONE) return text
        bytes += text.substring(end, next).toByteArray().size
        if (bytes > maxBytes) return text.substring(0, end)
        end = next
    }
}

object ExportManager {
    private const val TAG = "ExportManager"

    /**
     * Download an exported file from the backend and return a shareable URI
     */
    suspend fun exportNote(
        context: Context,
        token: String,
        noteId: String,
        noteTitle: String,
        format: ExportFormat
    ): ExportResult = withContext(Dispatchers.IO) {
        try {
            val api = RetrofitClient.apiService

            val response = when (format) {
                ExportFormat.PDF -> api.exportNotePdf("Bearer $token", noteId)
                ExportFormat.DOCX -> api.exportNoteDocx("Bearer $token", noteId)
            }

            when (response.code()) {
                200 -> {
                    val body = response.body() ?: return@withContext ExportResult.Error("Empty response")

                    // Create exports cache directory
                    val exportDir = File(context.cacheDir, "exports")
                    if (!exportDir.exists()) exportDir.mkdirs()

                    val fileName = exportFileName(noteTitle, format.extension)
                    val file = File(exportDir, fileName)

                    // Write to file
                    body.byteStream().use { input ->
                        file.outputStream().use { output ->
                            input.copyTo(output)
                        }
                    }

                    // Get shareable URI via FileProvider
                    val uri = FileProvider.getUriForFile(
                        context,
                        "${context.packageName}.fileprovider",
                        file
                    )

                    AnalyticsService.trackEvent("export_completed", mapOf(
                        "note_id" to noteId,
                        "format" to format.extension
                    ))

                    ExportResult.Success(uri, format.mimeType)
                }
                429 -> {
                    // Daily limit: plain message, not an error or a paywall.
                    ExportResult.Error(FreeTierErrors.dailyLimitMessage(response.errorBody()?.string()))
                }
                else -> {
                    val errorBody = response.errorBody()?.string()
                    Log.e(TAG, "Export failed: HTTP ${response.code()} - $errorBody")
                    ExportResult.Error("Export failed (HTTP ${response.code()})")
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "Export error", e)
            AnalyticsService.trackEvent("export_failed", mapOf(
                "note_id" to noteId,
                "format" to format.extension,
                "error" to (e.message ?: "unknown")
            ))
            ExportResult.Error(e.message ?: "Export failed")
        }
    }

    /**
     * Create a share intent for an exported file
     */
    fun createShareIntent(uri: Uri, mimeType: String, noteTitle: String): Intent {
        return Intent(Intent.ACTION_SEND).apply {
            type = mimeType
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, noteTitle)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }
}
