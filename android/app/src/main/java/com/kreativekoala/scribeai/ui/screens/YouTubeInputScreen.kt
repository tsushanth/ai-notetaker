package com.kreativekoala.scribeai.ui.screens

import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.ui.components.*
import com.kreativekoala.scribeai.ui.theme.*
import com.kreativekoala.scribeai.utils.AnalyticsService
import com.kreativekoala.scribeai.utils.AuthManager
import com.kreativekoala.scribeai.utils.IncomingYouTubeLink
import com.kreativekoala.scribeai.utils.YouTubeLink
import com.kreativekoala.scribeai.utils.SubscriptionManager
import com.kreativekoala.scribeai.utils.VideoFailure
import com.kreativekoala.scribeai.viewmodel.NoteViewModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun YouTubeInputScreen(
    viewModel: NoteViewModel = viewModel(),
    authManager: AuthManager,
    onNavigateBack: () -> Unit,
    onNavigateToLogin: () -> Unit = {},
    onViewNote: (noteId: String?) -> Unit = {},
    onGoHome: () -> Unit = {},
    subscriptionManager: SubscriptionManager
) {
    var youtubeUrl by remember { mutableStateOf("") }
    // Which door the link came through (share sheet, clipboard card, front-door paste, or typed here).
    var entrySource by remember { mutableStateOf(IncomingYouTubeLink.SOURCE_MANUAL) }
    var showTranscriptInfo by remember { mutableStateOf(false) }

    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()

    // Processing state
    var processingState by remember { mutableStateOf<ProcessingState>(ProcessingState.Idle) }
    var processingSteps by remember { mutableStateOf(createYouTubeProcessingSteps(context)) }
    var currentStepIndex by remember { mutableIntStateOf(0) }
    var uploadComplete by remember { mutableStateOf(false) }
    // The last "error" is the server saying it is still writing the transcript.
    var pending by remember { mutableStateOf(false) }
    // The failure now on the error screen, so the buttons can fit it (a video that can never work, or a used-up allowance).
    var lastFailure by remember { mutableStateOf<VideoFailure?>(null) }

    val authToken by authManager.authToken.collectAsState()

    // Notification permission (Android 13+), asked once ever (shared with the first recording stop): when the first video
    // summary starts, so "Your notes are ready" can reach a person who leaves while it is written.
    val notifPermissionLauncher = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.RequestPermission()
    ) { granted -> com.kreativekoala.scribeai.utils.NotesReady.permissionResult(context, granted, com.kreativekoala.scribeai.utils.NotesReady.SOURCE_YOUTUBE) }

    // Check auth with delay
    LaunchedEffect(authToken) {
        delay(500)
        if (authToken == null) {
            processingState = ProcessingState.Error(context.getString(R.string.error_please_login))
            delay(1500)
            onNavigateToLogin()
        }
    }

    // Show loading while auth initializes
    if (authToken == null && processingState is ProcessingState.Idle) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(DarkBackground),
            contentAlignment = Alignment.Center
        ) {
            CircularProgressIndicator(color = Purple80)
        }
        return
    }

    // Starts a summary for the video link in [rawUrl]. [entry] is which door the link came through, for the measurement events.
    fun startGeneration(rawUrl: String, entry: String) {
        pending = false
        lastFailure = null
        if (rawUrl.isBlank()) {
            processingState = ProcessingState.Error(context.getString(R.string.invalid_youtube_url))
            return
        }

        // Send only the video link itself (no title text, trailing punctuation), or refuse on the device.
        val url = normalizeYouTubeUrl(rawUrl)
        if (url == null) {
            AnalyticsService.trackYoutubeLinkRejected("create_button", YouTubeLink.classifyRejection(rawUrl), rawUrl)
            AnalyticsService.trackYoutubeResult(
                VideoFailure("refused_in_app", textRes = R.string.error_youtube_link)
            )
            processingState = ProcessingState.Error(context.getString(R.string.error_youtube_link))
            return
        }

        val currentToken = authToken
        if (currentToken == null) {
            // Keep the link so it starts after sign-in instead of being lost.
            IncomingYouTubeLink.offer(context, url, entry)
            return
        }

        if (com.kreativekoala.scribeai.utils.NotesReady.shouldAskPermission(context)) {
            com.kreativekoala.scribeai.utils.NotesReady.markAsked(context)
            notifPermissionLauncher.launch(android.Manifest.permission.POST_NOTIFICATIONS)
        }

        // Track analytics
        AnalyticsService.trackYoutubeProcessed(entry, url)

        // Initialize processing
        processingSteps = createYouTubeProcessingSteps(context)
        currentStepIndex = 0
        uploadComplete = false
        processingState = ProcessingState.Processing(
            steps = processingSteps,
            currentIndex = 0,
            uploadComplete = false
        )

        // Start processing
        coroutineScope.launch {
            // Step 1: Sending URL - set to in progress
            processingSteps = updateStepInList(processingSteps, 0, StepStatus.IN_PROGRESS)
            currentStepIndex = 0
            processingState = ProcessingState.Processing(processingSteps, 0, false)

            viewModel.processVideoUrl(
                token = currentToken,
                url = url,
                onSuccess = { noteId ->
                    coroutineScope.launch {
                        // Complete step 1
                        processingSteps = updateStepInList(processingSteps, 0, StepStatus.COMPLETED)
                        uploadComplete = true
                        processingState = ProcessingState.Processing(processingSteps, 0, true)

                        // Animate through remaining steps
                        for (i in 1 until processingSteps.size) {
                            delay(YouTubeSuccessAnimation.STEP_IN_PROGRESS_MS)
                            processingSteps = updateStepInList(processingSteps, i, StepStatus.IN_PROGRESS)
                            currentStepIndex = i
                            processingState = ProcessingState.Processing(processingSteps, i, true)

                            delay(YouTubeSuccessAnimation.STEP_COMPLETED_MS)
                            processingSteps = updateStepInList(processingSteps, i, StepStatus.COMPLETED)
                            processingState = ProcessingState.Processing(processingSteps, i, true)
                        }

                        // Show success
                        delay(YouTubeSuccessAnimation.FINAL_PAUSE_MS)
                        processingState = ProcessingState.Success(noteId)
                        AnalyticsService.trackNoteCreated("youtube")
                        AnalyticsService.trackYoutubeSummaryCreated(entry)
                    }
                },
                onError = { failure ->
                    // The login turned out to be gone: keep the link so it starts after sign-in.
                    if (authManager.authToken.value == null) IncomingYouTubeLink.offer(context, url, entry)
                    val message = failure.message { id, args -> context.getString(id, *args) }
                    processingState = ProcessingState.Error(message)
                    pending = failure.isPending
                    lastFailure = failure
                    if (!failure.isPending) {
                        AnalyticsService.trackProcessingError("youtube", failure.serverMessage ?: failure.code)
                    }
                    if (failure.isCap) {
                        AnalyticsService.trackCapReached(failure, pro = subscriptionManager.hasProAccess())
                    }
                }
            )
        }
    }

    // A link waiting from the share sheet or the Home front door: show it and start right away.
    val pendingLink by IncomingYouTubeLink.pending.collectAsState()
    LaunchedEffect(pendingLink, authToken) {
        val waiting = pendingLink
        if (waiting != null && authToken != null && processingState is ProcessingState.Idle) {
            IncomingYouTubeLink.consume(context)
            youtubeUrl = waiting.url
            entrySource = waiting.source
            startGeneration(waiting.url, waiting.source)
        }
    }

    Scaffold(
        topBar = {
            if (processingState is ProcessingState.Idle) {
                TopAppBar(
                    title = { Text(stringResource(R.string.youtube_url)) },
                    navigationIcon = {
                        IconButton(onClick = onNavigateBack) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back), tint = TextPrimary)
                        }
                    },
                    actions = {
                        IconButton(onClick = { showTranscriptInfo = true }) {
                            Icon(Icons.Default.Info, contentDescription = stringResource(R.string.youtube_info_button_desc), tint = TextSecondary)
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = DarkBackground,
                        titleContentColor = TextPrimary
                    )
                )
            }
        },
        containerColor = DarkBackground
    ) { padding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
        ) {
            when (val state = processingState) {
                is ProcessingState.Idle -> {
                    YouTubeInputContent(
                        youtubeUrl = youtubeUrl,
                        onUrlChange = { youtubeUrl = it },
                        onPasteFromClipboard = {
                            // Runs on the tap, so the clipboard read is a user gesture.
                            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            val clipData = clipboard.primaryClip
                            if (clipData != null && clipData.itemCount > 0) {
                                val text = clipData.getItemAt(0).text?.toString() ?: ""
                                // A copied share text holds a title as well as the link: keep just the link.
                                val link = YouTubeLink.find(text)
                                youtubeUrl = link?.url ?: text
                                AnalyticsService.trackYoutubeLinkPasted("input_screen", valid = link != null)
                                if (link == null) {
                                    AnalyticsService.trackYoutubeLinkRejected("input_screen", YouTubeLink.classifyRejection(text), text)
                                }
                            } else {
                                // Nothing on the clipboard: no `youtube_link_pasted` (unchanged), but the reason is now counted.
                                AnalyticsService.trackYoutubeLinkRejected("input_screen", YouTubeLink.Rejection.EMPTY, null)
                            }
                        },
                        onGenerateNotes = { startGeneration(youtubeUrl, entrySource) }
                    )
                }

                is ProcessingState.Processing -> {
                    ProcessingStepsView(
                        steps = state.steps,
                        currentIndex = state.currentIndex,
                        uploadComplete = state.uploadComplete
                    )
                }

                is ProcessingState.Success -> {
                    ProcessingSuccessView(
                        onViewNote = { onViewNote(state.noteId) },
                        onGoHome = onGoHome
                    )
                }

                is ProcessingState.Error -> {
                    val failed = lastFailure
                    ProcessingErrorView(
                        message = state.message,
                        title = stringResource(
                            if (pending) R.string.youtube_pending_title else R.string.something_went_wrong
                        ),
                        // DRAFT wording. The same link cannot work (no captions, too long, private) or nothing can be sent until the
                        // allowance resets: do not offer "Try Again", which only spent another try on the same answer.
                        showRetry = failed?.isCap != true,
                        dailyLimit = failed?.isCap == true,
                        retryLabel = if (failed?.isPermanentForLink == true) stringResource(R.string.failure_try_another_video) else null,
                        onRetry = {
                            if (failed?.isPermanentForLink == true) youtubeUrl = ""
                            lastFailure = null
                            processingState = ProcessingState.Idle
                            processingSteps = createYouTubeProcessingSteps(context)
                            currentStepIndex = 0
                            uploadComplete = false
                        },
                        onGoBack = onNavigateBack
                    )
                }
            }
        }
    }

    // Info Dialog
    if (showTranscriptInfo) {
        AlertDialog(
            onDismissRequest = { showTranscriptInfo = false },
            title = { Text(stringResource(R.string.youtube_url)) },
            text = {
                Column {
                    Text(
                        stringResource(R.string.ui_this_feature_extracts_captions_subtitles),
                        fontSize = 14.sp,
                        color = TextSecondary
                    )
                    Spacer(Modifier.height(12.dp))
                    Text(
                        stringResource(R.string.ui_requirements),
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = TextPrimary
                    )
                    Spacer(Modifier.height(8.dp))
                    Text(
                        stringResource(R.string.ui_video_must_have_captions_enabled),
                        fontSize = 13.sp,
                        color = TextSecondary,
                        lineHeight = 20.sp
                    )
                }
            },
            confirmButton = {
                TextButton(onClick = { showTranscriptInfo = false }) {
                    Text(stringResource(R.string.close), color = Purple80)
                }
            },
            containerColor = CardBackground
        )
    }
}

@Composable
private fun YouTubeInputContent(
    youtubeUrl: String,
    onUrlChange: (String) -> Unit,
    onPasteFromClipboard: () -> Unit,
    onGenerateNotes: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Spacer(Modifier.height(32.dp))

        // YouTube Icon
        Box(
            modifier = Modifier
                .size(80.dp)
                .background(AccentRed.copy(alpha = 0.2f), RoundedCornerShape(16.dp)),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                Icons.Default.VideoLibrary,
                contentDescription = null,
                modifier = Modifier.size(40.dp),
                tint = AccentRed
            )
        }

        Spacer(Modifier.height(24.dp))

        // Info Card
        Card(
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(
                containerColor = CardBackground
            ),
            shape = RoundedCornerShape(12.dp)
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(12.dp),
                verticalAlignment = Alignment.Top
            ) {
                Icon(
                    Icons.Default.Info,
                    contentDescription = null,
                    tint = Purple80,
                    modifier = Modifier.size(20.dp)
                )
                Spacer(Modifier.width(12.dp))
                Text(
                    stringResource(R.string.paste_youtube_url),
                    fontSize = 13.sp,
                    color = TextSecondary,
                    lineHeight = 18.sp
                )
            }
        }

        Spacer(Modifier.height(24.dp))

        // URL Input Label
        Text(
            stringResource(R.string.youtube_url_placeholder),
            fontSize = 14.sp,
            color = TextSecondary
        )

        Spacer(Modifier.height(8.dp))

        // URL Input
        OutlinedTextField(
            value = youtubeUrl,
            onValueChange = onUrlChange,
            modifier = Modifier.fillMaxWidth(),
            placeholder = {
                Text(
                    stringResource(R.string.youtube_url_placeholder),
                    color = TextTertiary
                )
            },
            colors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = Purple80,
                unfocusedBorderColor = DarkSurfaceVariant,
                focusedTextColor = TextPrimary,
                unfocusedTextColor = TextPrimary,
                cursorColor = Purple80
            ),
            shape = RoundedCornerShape(12.dp),
            singleLine = true
        )

        Spacer(Modifier.height(16.dp))

        // Paste Button
        OutlinedButton(
            onClick = onPasteFromClipboard,
            colors = ButtonDefaults.outlinedButtonColors(
                contentColor = Purple80
            ),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth()
        ) {
            Icon(Icons.Default.ContentPaste, contentDescription = null)
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.paste_from_clipboard))
        }

        Spacer(Modifier.weight(1f))

        // Generate Notes Button
        Button(
            onClick = onGenerateNotes,
            modifier = Modifier
                .fillMaxWidth()
                .height(56.dp),
            colors = ButtonDefaults.buttonColors(
                containerColor = if (youtubeUrl.isNotBlank() && isValidYouTubeUrl(youtubeUrl))
                    Purple80 else Purple80.copy(alpha = 0.5f)
            ),
            shape = RoundedCornerShape(12.dp),
            enabled = youtubeUrl.isNotBlank()
        ) {
            Icon(Icons.AutoMirrored.Filled.Send, contentDescription = null)
            Spacer(Modifier.width(8.dp))
            Text(
                stringResource(R.string.create_note),
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold
            )
        }

        Spacer(Modifier.height(32.dp))
    }
}

// Helper functions

/**
 * Timing of the step animation played after the server has already returned the note.
 * Kept short so the result isn't held back; every step still visibly ticks to completed.
 */
internal object YouTubeSuccessAnimation {
    const val STEP_IN_PROGRESS_MS = 120L
    const val STEP_COMPLETED_MS = 120L
    const val FINAL_PAUSE_MS = 150L

    /** Total delay from server response to Success, for a list of [stepCount] steps. */
    fun totalDelayMs(stepCount: Int): Long =
        (stepCount - 1).coerceAtLeast(0) * (STEP_IN_PROGRESS_MS + STEP_COMPLETED_MS) + FINAL_PAUSE_MS
}

private fun createYouTubeProcessingSteps(context: android.content.Context): List<ProcessingStep> {
    return YouTubeProcessingStep.entries.map { step ->
        ProcessingStep(title = context.getString(step.titleResId), status = StepStatus.PENDING)
    }
}

private fun updateStepInList(
    steps: List<ProcessingStep>,
    index: Int,
    status: StepStatus
): List<ProcessingStep> {
    return steps.mapIndexed { i, step ->
        if (i == index) step.copy(status = status) else step
    }
}

// Same rules as the share sheet and clipboard: there must be a real 11-character video id.
fun isValidYouTubeUrl(url: String): Boolean = YouTubeLink.isVideoLink(url)

/** The video link found in [text] (an https URL without surrounding text), or null if there is none. */
fun normalizeYouTubeUrl(text: String): String? = YouTubeLink.find(text)?.url
