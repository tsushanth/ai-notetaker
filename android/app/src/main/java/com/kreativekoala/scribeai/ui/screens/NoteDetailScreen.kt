package com.kreativekoala.scribeai.ui.screens

import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import com.kreativekoala.scribeai.utils.AiLanguage
import android.media.MediaPlayer
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.material3.TabRowDefaults.tabIndicatorOffset
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.data.models.Note
import com.kreativekoala.scribeai.data.models.CreateNoteRequest
import com.kreativekoala.scribeai.ui.components.FormattedNoteView
import com.kreativekoala.scribeai.tts.NoteLanguage
import com.kreativekoala.scribeai.tts.PhoneVoice
import com.kreativekoala.scribeai.tts.PhoneVoicePanel
import com.kreativekoala.scribeai.tts.PhoneVoiceStart
import com.kreativekoala.scribeai.tts.ReadAloudManager
import com.kreativekoala.scribeai.tts.TtsState
import com.kreativekoala.scribeai.tts.rememberIsOnline
import com.kreativekoala.scribeai.ui.theme.*
import com.kreativekoala.scribeai.utils.AnalyticsService
import com.kreativekoala.scribeai.utils.AuthManager
import com.kreativekoala.scribeai.viewmodel.AIViewModel
import com.kreativekoala.scribeai.viewmodel.AIContentState
import com.kreativekoala.scribeai.viewmodel.newResult
import com.kreativekoala.scribeai.viewmodel.showsGenerationNotice
import kotlinx.coroutines.delay
import androidx.compose.runtime.rememberCoroutineScope
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction
import kotlinx.coroutines.launch
import com.kreativekoala.scribeai.utils.FeatureFlagValues
import com.kreativekoala.scribeai.utils.FeatureFlags
import com.kreativekoala.scribeai.utils.ShareLink
import com.kreativekoala.scribeai.utils.ShareLinkResult
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.speech.RecognizerIntent
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.lazy.rememberLazyListState
import com.kreativekoala.scribeai.viewmodel.ChatMessage
import com.kreativekoala.scribeai.viewmodel.NoteViewModel
import com.kreativekoala.scribeai.data.repository.NoteRepository
import com.kreativekoala.scribeai.ui.components.FormattedNoteView
import com.kreativekoala.scribeai.data.models.AIContentData
import com.kreativekoala.scribeai.data.models.InfographicData
import com.kreativekoala.scribeai.data.models.InfographicExtractedData
import com.kreativekoala.scribeai.utils.SubscriptionManager
import com.kreativekoala.scribeai.utils.ExportManager
import com.kreativekoala.scribeai.utils.ExportFormat
import com.kreativekoala.scribeai.utils.ExportResult
import com.kreativekoala.scribeai.utils.IntegrationHelper
import com.kreativekoala.scribeai.data.models.isWelcomeNote
import com.kreativekoala.scribeai.ui.components.WithFreshToken
import android.content.ClipData
import android.content.ClipboardManager
import coil.compose.AsyncImage
import coil.request.ImageRequest
import com.kreativekoala.scribeai.utils.AppStrings
import androidx.annotation.StringRes
import androidx.compose.ui.res.pluralStringResource

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NoteDetailScreen(
    note: Note,
    authManager: AuthManager,
    noteViewModel: NoteViewModel,
    subscriptionManager: SubscriptionManager? = null,
    aiViewModel: AIViewModel = androidx.lifecycle.viewmodel.compose.viewModel(),
    onNavigateBack: () -> Unit,
    onNoteDeleted: () -> Unit = onNavigateBack
) {
    // The Go Pro screen: shown only when a Pro feature (podcast) is opened without Pro.
    var showPaywall by remember { mutableStateOf(false) }
    var pendingProTab by remember { mutableStateOf<Int?>(null) }
    // Tab indices: 0 = Notes, 1 = Learn, 2 = Create, 3 = Compete, 4 = Chat, 5 = Quiz, 6 = Flashcards, 7 = Podcast, 8 = Mind Map
    var selectedTab by remember { mutableStateOf(0) }
    val featureFlags by FeatureFlags.flags.collectAsState()
    // If the server switches a tab off while it is open, fall back to Notes.
    LaunchedEffect(featureFlags, selectedTab) {
        if (!isTabAvailable(selectedTab, featureFlags)) selectedTab = 0
    }
    val authToken by authManager.authToken.collectAsState(initial = null)
    // Asked in the background when a note opens; until the server says yes the menu simply has no Google Drive item.
    var driveAvailable by remember { mutableStateOf(false) }
    LaunchedEffect(note.id, authToken != null) {
        val token = authToken
        driveAvailable = token != null && !note.isWelcomeNote && IntegrationHelper.isGoogleDriveAvailable(token)
    }
    val context = LocalContext.current
    val sharedPrefs = context.getSharedPreferences("scribe_prefs", Context.MODE_PRIVATE)
    // "auto" until the person picks a language: the server then writes in the language of the note (see AiLanguage.requestValue).
    val preferredLanguage = AiLanguage.forRequest(sharedPrefs)
    val scope = rememberCoroutineScope()

    // Menu and dialog state
    var showMenu by remember { mutableStateOf(false) }
    var showDeleteDialog by remember { mutableStateOf(false) }

    // Creates (or reuses) the note's public share link. The network call runs off the main thread inside ShareLink.
    // From the menu the link is copied; from the post-summary button it opens the system share sheet.
    fun createShareLink(openShareSheet: Boolean) {
        val token = authToken ?: return
        Toast.makeText(context, context.getString(R.string.note_toast_creating_link), Toast.LENGTH_SHORT).show()
        scope.launch {
            when (val result = ShareLink.create(com.kreativekoala.scribeai.BuildConfig.BASE_URL, token, note.id)) {
                is ShareLinkResult.Success -> {
                    AnalyticsService.trackEvent("share_link_created", mapOf("note_id" to note.id, "via" to if (openShareSheet) "summary_cta" else "menu"))
                    if (openShareSheet) {
                        val send = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_SUBJECT, note.title)
                            putExtra(Intent.EXTRA_TEXT, ShareLink.shareMessage(note.title, result.url))
                        }
                        context.startActivity(Intent.createChooser(send, context.getString(R.string.share_note)))
                    } else {
                        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        clipboard.setPrimaryClip(ClipData.newPlainText("Share Link", result.url))
                        Toast.makeText(context, context.getString(R.string.note_toast_link_copied), Toast.LENGTH_SHORT).show()
                    }
                }
                is ShareLinkResult.LimitReached -> {
                    // Sharing is free; the server only caps how many links can be made in a day. Show its message.
                    Toast.makeText(context, result.message, Toast.LENGTH_LONG).show()
                }
                is ShareLinkResult.Failure -> {
                    AnalyticsService.trackEvent("share_link_failed", mapOf("note_id" to note.id, "reason" to result.message))
                    Toast.makeText(context, result.message, Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    // Every tab is free except Podcast (tab 7): opening it without Pro shows the dismissible Go Pro screen.
    fun selectTab(tab: Int, source: String? = null) {
        if (!isTabAvailable(tab, featureFlags)) return
        if (tab in PRO_TABS && subscriptionManager?.hasProAccess() == false) {
            AnalyticsService.trackPaywallViewed(source ?: "tab_$tab")
            pendingProTab = tab
            showPaywall = true
        } else {
            selectedTab = tab
        }
    }

    // Track note view and reset AI states when note changes
    LaunchedEffect(note.id) {
        // Reset all AI content states immediately to prevent showing stale content from previous note
        aiViewModel.resetAllStates()
        AnalyticsService.trackNoteViewed(note.id, note.sourceType ?: "unknown")
    }

    // Not again when the token is renewed: it would replace the state of a tab that is generating.
    LaunchedEffect(note.id, authToken != null) {
        authToken?.let { token ->
            aiViewModel.loadExistingContent(token, note.id)
        }
    }

    // Track tab switches
    LaunchedEffect(selectedTab) {
        when (selectedTab) {
            1 -> AnalyticsService.trackChatTabViewed(note.id)
            2 -> AnalyticsService.trackQuizTabViewed(note.id)
            3 -> AnalyticsService.trackFlashcardsTabViewed(note.id)
            4 -> AnalyticsService.trackPodcastTabViewed(note.id)
        }
    }

    // Delete confirmation dialog
    if (showDeleteDialog) {
        AlertDialog(
            onDismissRequest = { showDeleteDialog = false },
            title = { Text(stringResource(R.string.delete_note), color = TextPrimary) },
            text = { Text(stringResource(R.string.delete_note_detail_message), color = TextSecondary) },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDeleteDialog = false
                        authToken?.let { token ->
                            noteViewModel.deleteNote(
                                token = token,
                                noteId = note.id,
                                onSuccess = {
                                    AnalyticsService.trackNoteDeleted(note.id)
                                    onNoteDeleted()
                                },
                                onError = { error ->
                                    Toast.makeText(context, error, Toast.LENGTH_SHORT).show()
                                }
                            )
                        }
                    },
                    colors = ButtonDefaults.textButtonColors(contentColor = AccentRed)
                ) {
                    Text(stringResource(R.string.delete))
                }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteDialog = false }) {
                    Text(stringResource(R.string.cancel))
                }
            },
            containerColor = CardBackground
        )
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(
                            note.title,
                            maxLines = 1,
                            fontSize = 16.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = TextPrimary
                        )
                        Text(
                            formatNoteDate(note.createdAt),
                            fontSize = 12.sp,
                            color = TextSecondary
                        )
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                actions = {
                    Box {
                        IconButton(onClick = { showMenu = true }) {
                            Icon(Icons.Default.MoreVert, contentDescription = stringResource(R.string.more_options))
                        }
                        DropdownMenu(
                            expanded = showMenu,
                            onDismissRequest = { showMenu = false },
                            modifier = Modifier.background(CardBackground)
                        ) {
                            // Free: Copy to Clipboard
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.ui_copy_to_clipboard), color = TextPrimary) },
                                onClick = {
                                    showMenu = false
                                    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                    clipboard.setPrimaryClip(ClipData.newPlainText("Note", note.displayContent))
                                    Toast.makeText(context, context.getString(R.string.note_toast_copied), Toast.LENGTH_SHORT).show()
                                    AnalyticsService.trackEvent("export_clipboard", mapOf("note_id" to note.id))
                                },
                                leadingIcon = {
                                    Icon(Icons.Default.ContentCopy, contentDescription = null, tint = TextSecondary)
                                }
                            )
                            // Free: Quick Share (plain text)
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.share), color = TextPrimary) },
                                onClick = {
                                    showMenu = false
                                    val shareIntent = Intent().apply {
                                        action = Intent.ACTION_SEND
                                        type = "text/plain"
                                        putExtra(Intent.EXTRA_SUBJECT, note.title)
                                        putExtra(Intent.EXTRA_TEXT, "${note.title}\n\n${note.displayContent}\n\n---\n${context.getString(R.string.note_share_footer)}")
                                    }
                                    context.startActivity(Intent.createChooser(shareIntent, context.getString(R.string.share_note)))
                                },
                                leadingIcon = {
                                    Icon(Icons.Default.Share, contentDescription = null, tint = TextSecondary)
                                }
                            )
                            HorizontalDivider(color = DarkSurfaceVariant)
                            // Free: Export as PDF
                            DropdownMenuItem(
                                text = {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(stringResource(R.string.ui_export_as_pdf), color = TextPrimary)
                                    }
                                },
                                onClick = {
                                    showMenu = false
                                    scope.launch {
                                            authToken?.let { token ->
                                                Toast.makeText(context, context.getString(R.string.note_toast_generating_pdf), Toast.LENGTH_SHORT).show()
                                                when (val result = ExportManager.exportNote(context, token, note.id, note.title, ExportFormat.PDF)) {
                                                    is ExportResult.Success -> {
                                                        val intent = ExportManager.createShareIntent(result.fileUri, result.mimeType, note.title)
                                                        context.startActivity(Intent.createChooser(intent, context.getString(R.string.note_share_chooser_pdf)))
                                                    }
                                                    is ExportResult.Error -> {
                                                        Toast.makeText(context, result.message, Toast.LENGTH_LONG).show()
                                                    }
                                                }
                                            }
                                        }
                                    
                                },
                                leadingIcon = {
                                    Icon(Icons.Default.PictureAsPdf, contentDescription = null, tint = Purple80)
                                }
                            )
                            // Free: Export as DOCX
                            DropdownMenuItem(
                                text = {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(stringResource(R.string.ui_export_as_word), color = TextPrimary)
                                    }
                                },
                                onClick = {
                                    showMenu = false
                                    scope.launch {
                                            authToken?.let { token ->
                                                Toast.makeText(context, context.getString(R.string.note_toast_generating_doc), Toast.LENGTH_SHORT).show()
                                                when (val result = ExportManager.exportNote(context, token, note.id, note.title, ExportFormat.DOCX)) {
                                                    is ExportResult.Success -> {
                                                        val intent = ExportManager.createShareIntent(result.fileUri, result.mimeType, note.title)
                                                        context.startActivity(Intent.createChooser(intent, context.getString(R.string.note_share_chooser_doc)))
                                                    }
                                                    is ExportResult.Error -> {
                                                        Toast.makeText(context, result.message, Toast.LENGTH_LONG).show()
                                                    }
                                                }
                                            }
                                        }
                                    
                                },
                                leadingIcon = {
                                    Icon(Icons.Default.Description, contentDescription = null, tint = Purple80)
                                }
                            )
                            HorizontalDivider(color = DarkSurfaceVariant)
                            // Free: Create Share Link (copies the link)
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.ui_create_share_link), color = TextPrimary) },
                                onClick = {
                                    showMenu = false
                                    createShareLink(openShareSheet = false)
                                },
                                leadingIcon = {
                                    Icon(Icons.Default.Link, contentDescription = null, tint = TextSecondary)
                                }
                            )
                            if (offersDriveExport(driveAvailable, note)) {
                                HorizontalDivider(color = DarkSurfaceVariant)
                                // Free: Google Drive
                                DropdownMenuItem(
                                    text = {
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            Text(stringResource(R.string.ui_save_to_google_drive), color = TextPrimary)
                                        }
                                    },
                                    onClick = {
                                        showMenu = false
                                        scope.launch {
                                                authToken?.let { token ->
                                                    Toast.makeText(context, context.getString(R.string.note_toast_exporting_drive), Toast.LENGTH_SHORT).show()
                                                    IntegrationHelper.exportToProvider(context, token, note.id, "google-drive/export")
                                                }
                                            }
                                    
                                    },
                                    leadingIcon = {
                                        Icon(Icons.Default.CloudUpload, contentDescription = null, tint = Purple80)
                                    }
                                )
                            }
                            HorizontalDivider(color = DarkSurfaceVariant)
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.delete), color = AccentRed) },
                                onClick = {
                                    showMenu = false
                                    showDeleteDialog = true
                                },
                                leadingIcon = {
                                    Icon(Icons.Default.Delete, contentDescription = null, tint = AccentRed)
                                }
                            )
                        }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = DarkBackground,
                    titleContentColor = TextPrimary,
                    navigationIconContentColor = TextPrimary
                )
            )
        },
        containerColor = DarkBackground
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
        ) {
            // Main content area (takes remaining space)
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
            ) {
                // Tab Content
                when (selectedTab) {
                    0 -> NotesTab(
                        note, aiViewModel, authToken, preferredLanguage,
                        onShareNote = { createShareLink(openShareSheet = true) },
                        onChallengeFriends = { selectTab(3, source = "summary_cta_challenge") },
                        showChallengeFriends = featureFlags.compete
                    )
                    1 -> LearnTab(note, authToken, authManager)
                    2 -> WithFreshToken(authManager) { CreateTab(note, it) }
                    3 -> WithFreshToken(authManager) { CompeteTab(note, it) }
                    4 -> ChatTab(note, aiViewModel, authToken, preferredLanguage)
                    5 -> QuizTab(note, aiViewModel, authToken, preferredLanguage)
                    6 -> FlashcardsTab(note, aiViewModel, authToken, preferredLanguage)
                    7 -> PodcastTab(note, aiViewModel, authToken, preferredLanguage)
                    8 -> MindMapTab(note, aiViewModel, authToken, preferredLanguage)
                }
            }

            // Bottom navigation bar (like iOS)
            HorizontalDivider(color = DarkSurfaceVariant, thickness = 1.dp)
            BottomTabBar(
                selectedTab = selectedTab,
                flags = featureFlags,
                // Every tab is free (the server only applies a daily abuse backstop) except Podcast; see selectTab.
                onTabSelected = { tab -> selectTab(tab) }
            )
        }
    }

    // A regenerate that did not happen (a daily limit, or a failure): the earlier result stays on screen and this says why.
    // The free-allowance case is already said by the app-wide Go Pro dialog (DailyAllowanceUpgradeHost).
    val generationNotice by aiViewModel.generationNotice.collectAsState()
    generationNotice?.let { notice ->
        if (showsGenerationNotice(notice, hasProAccess = subscriptionManager?.hasProAccess() == true)) {
            com.kreativekoala.scribeai.ui.components.GenerationNoticeDialog(notice.message) { aiViewModel.clearGenerationNotice() }
        } else {
            LaunchedEffect(notice) { aiViewModel.clearGenerationNotice() }
        }
    }

    if (showPaywall && subscriptionManager != null) {
        PaywallScreen(
            subscriptionManager = subscriptionManager,
            feature = ProFeature.PODCAST,
            onDismiss = { showPaywall = false; pendingProTab = null },
            onSubscribe = {
                showPaywall = false
                pendingProTab?.let { selectedTab = it }
                pendingProTab = null
            }
        )
    }
}

/**
 * Bottom tab bar component - shows 4 primary tabs + "More" which opens a sheet
 */
/** Tabs 1 to 3 (Learn, Create, Compete) exist only while the server flag for each is on; every other tab is always available. */
internal fun isTabAvailable(tab: Int, flags: FeatureFlagValues): Boolean = when (tab) {
    1 -> flags.learn
    2 -> flags.create
    3 -> flags.compete
    else -> true
}

// Tab indices that need Pro: 7 = Podcast. Learn, Create, Compete and all other tabs are free.
private val PRO_TABS = setOf(7)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BottomTabBar(
    selectedTab: Int,
    flags: FeatureFlagValues,
    onTabSelected: (Int) -> Unit
) {
    var showMoreSheet by remember { mutableStateOf(false) }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(CardBackground)
            .padding(top = 8.dp, bottom = 6.dp, start = 4.dp, end = 4.dp),
        horizontalArrangement = Arrangement.SpaceEvenly
    ) {
        // Notes tab
        BottomTabItem(
            icon = Icons.Default.Description,
            label = stringResource(R.string.tab_notes),
            isSelected = selectedTab == 0,
            onClick = { onTabSelected(0) },
            modifier = Modifier.weight(1f)
        )
        // Learn tab (hidden unless the server switches it on)
        if (flags.learn) BottomTabItem(
            icon = Icons.Default.School,
            label = stringResource(R.string.tab_learn),
            isSelected = selectedTab == 1,
            onClick = { onTabSelected(1) },
            modifier = Modifier.weight(1f)
        )
        // Create tab (hidden unless the server switches it on)
        if (flags.create) BottomTabItem(
            icon = Icons.Default.AutoAwesome,
            label = stringResource(R.string.tab_create),
            isSelected = selectedTab == 2,
            onClick = { onTabSelected(2) },
            modifier = Modifier.weight(1f)
        )
        // Compete tab (hidden unless the server switches it on)
        if (flags.compete) BottomTabItem(
            icon = Icons.Default.EmojiEvents,
            label = stringResource(R.string.tab_compete),
            isSelected = selectedTab == 3,
            onClick = { onTabSelected(3) },
            modifier = Modifier.weight(1f)
        )
        // More tab - selected when any secondary tab (4-8) is active
        BottomTabItem(
            icon = Icons.Default.MoreHoriz,
            label = stringResource(R.string.more),
            isSelected = selectedTab in 4..8,
            onClick = { showMoreSheet = true },
            modifier = Modifier.weight(1f)
        )
    }

    if (showMoreSheet) {
        ModalBottomSheet(
            onDismissRequest = { showMoreSheet = false },
            // Half open, the list is cut off at the middle of the screen and its last item is under the navigation bar.
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = CardBackground
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .verticalScroll(rememberScrollState())
                    .padding(bottom = 32.dp)
            ) {
                Text(
                    text = stringResource(R.string.more),
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = TextPrimary,
                    modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp)
                )
                HorizontalDivider(color = DarkSurfaceVariant)
                // Secondary tab items
                val secondaryTabs = listOf(
                    Triple(Icons.Default.Message, stringResource(R.string.tab_chat), 4),
                    Triple(Icons.Default.Quiz, stringResource(R.string.tab_quiz), 5),
                    Triple(Icons.Default.Style, stringResource(R.string.tab_cards), 6),
                    Triple(Icons.Default.Podcasts, stringResource(R.string.tab_podcast), 7),
                    Triple(Icons.Default.AccountTree, stringResource(R.string.tab_mind_map), 8)
                )
                secondaryTabs.forEach { (icon, label, index) ->
                    val isSelected = selectedTab == index
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(if (isSelected) Purple80.copy(alpha = 0.12f) else Color.Transparent)
                            .clickable {
                                onTabSelected(index)
                                showMoreSheet = false
                            }
                            .padding(horizontal = 24.dp, vertical = 16.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = icon,
                            contentDescription = label,
                            tint = if (isSelected) Purple80 else TextSecondary,
                            modifier = Modifier.size(24.dp)
                        )
                        Spacer(Modifier.width(16.dp))
                        Text(
                            text = label,
                            fontSize = 15.sp,
                            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                            color = if (isSelected) Purple80 else TextPrimary
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun BottomTabItem(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    isSelected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val interactionSource = remember { MutableInteractionSource() }
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(16.dp))
            .background(if (isSelected) Purple80.copy(alpha = 0.15f) else Color.Transparent)
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                onClick = onClick
            )
            .padding(vertical = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Icon(
            imageVector = icon,
            contentDescription = label,
            tint = if (isSelected) Purple80 else TextSecondary,
            modifier = Modifier.size(20.dp)
        )
        Spacer(Modifier.height(2.dp))
        Text(
            text = label,
            fontSize = 10.sp,
            fontWeight = FontWeight.Medium,
            color = if (isSelected) Purple80 else TextSecondary,
            maxLines = 1
        )
    }
}

/**
 * Split large content into chunks for better performance
 * Matches iOS implementation for handling large notes
 */
private fun splitContentIntoChunks(content: String, chunkSize: Int = 5000): List<String> {
    if (content.length <= chunkSize) {
        return listOf(content)
    }

    val chunks = mutableListOf<String>()
    var currentIndex = 0

    while (currentIndex < content.length) {
        var endIndex = minOf(currentIndex + chunkSize, content.length)

        // Try to break at a space or newline for cleaner chunks
        if (endIndex < content.length) {
            val searchStart = maxOf(endIndex - 100, currentIndex)
            val searchRange = content.substring(searchStart, endIndex)
            val lastBreak = maxOf(
                searchRange.lastIndexOf(' '),
                searchRange.lastIndexOf('\n')
            )
            if (lastBreak > 0) {
                endIndex = searchStart + lastBreak + 1
            }
        }

        chunks.add(content.substring(currentIndex, endIndex))
        currentIndex = endIndex
    }

    return chunks
}

/**
 * Calculate word count - uses approximation for very large content
 */
private fun calculateWordCount(content: String): Int {
    return if (content.length > 100000) {
        // Approximate: average word length is ~5 chars + 1 space
        content.length / 6
    } else {
        content.split(Regex("\\s+")).filter { it.isNotEmpty() }.size
    }
}

@Composable
fun NotesTab(
    note: Note,
    aiViewModel: AIViewModel,
    authToken: String?,
    preferredLanguage: String,
    onShareNote: () -> Unit = {},
    onChallengeFriends: () -> Unit = {},
    showChallengeFriends: Boolean = false
) {
    // State for current note (may be updated when formatting completes)
    var currentNote by remember { mutableStateOf(note) }
    var isCheckingFormatting by remember { mutableStateOf(false) }
    var showRawContent by remember { mutableStateOf(false) }
    var showSummary by remember { mutableStateOf(false) }
    var showReadAloud by remember { mutableStateOf(false) }

    // Summary state
    val summaryState by aiViewModel.summaryState.collectAsState()
    var isGeneratingSummary by remember { mutableStateOf(false) }

    // TTS state
    val ttsState by aiViewModel.ttsState.collectAsState()
    var selectedTtsVoice by remember { mutableStateOf("nova") }
    var ttsMediaPlayer by remember { mutableStateOf<MediaPlayer?>(null) }
    var isTtsPlaying by remember { mutableStateOf(false) }
    var ttsCurrentPosition by remember { mutableStateOf(0) }
    var ttsDuration by remember { mutableStateOf(0) }
    var ttsSpeed by remember { mutableStateOf(1.0f) }
    var ttsAudioUrl by remember { mutableStateOf<String?>(null) }

    // Load saved TTS when expanding Read Aloud
    LaunchedEffect(showReadAloud, note.id) {
        if (showReadAloud && authToken != null && ttsState is AIContentState.Idle) {
            aiViewModel.loadTTS(authToken, note.id)
        }
    }

    // Load TTS audio URL from state
    LaunchedEffect(ttsState) {
        if (ttsState is AIContentState.Success<*>) {
            val data = (ttsState as AIContentState.Success<*>).content as? com.kreativekoala.scribeai.data.models.TTSData
            if (data != null) {
                ttsAudioUrl = data.audioUrl
                selectedTtsVoice = data.voice
            }
        }
    }

    // Update TTS progress
    LaunchedEffect(isTtsPlaying) {
        while (isTtsPlaying) {
            ttsMediaPlayer?.let {
                ttsCurrentPosition = it.currentPosition
                if (ttsDuration == 0) ttsDuration = it.duration
            }
            delay(200)
        }
    }

    // Cleanup TTS media player
    DisposableEffect(Unit) {
        onDispose {
            ttsMediaPlayer?.release()
        }
    }

    // Get content to display (formatted or raw)
    val displayContent = if (currentNote.hasFormattedContent && !showRawContent) {
        currentNote.formattedContent ?: currentNote.content
    } else {
        currentNote.content
    }

    // Read Aloud: the server voices speak English only, so other languages (and offline) use the phone's voice.
    val readAloudContext = LocalContext.current
    val online = rememberIsOnline()
    val noteLanguage = remember(currentNote.id, displayContent) {
        NoteLanguage.nonEnglish(displayContent, currentNote.metadata?.get("transcript_language") as? String)
    }
    var phoneVoiceProblem by remember(currentNote.id) { mutableStateOf<PhoneVoiceStart?>(null) }
    val phoneEngine = remember { ReadAloudManager.get(readAloudContext.applicationContext).engine }
    val phoneEngineState by phoneEngine.state.collectAsState()
    DisposableEffect(currentNote.id) {
        onDispose { phoneEngine.stop() }
    }

    // Debug logging
    LaunchedEffect(currentNote.id) {
        android.util.Log.d("NotesTab", "Note: ${currentNote.id}")
        android.util.Log.d("NotesTab", "hasFormattedContent: ${currentNote.hasFormattedContent}")
        android.util.Log.d("NotesTab", "formattingStatus: ${currentNote.formattingStatus}")
        android.util.Log.d("NotesTab", "formattedContent length: ${currentNote.formattedContent?.length ?: 0}")
        android.util.Log.d("NotesTab", "showRawContent: $showRawContent")
        android.util.Log.d("NotesTab", "displayContent preview: ${displayContent.take(200)}")
    }

    // Split content into chunks for performance with large notes
    val contentChunks = remember(displayContent) {
        splitContentIntoChunks(displayContent)
    }

    val wordCount = remember(currentNote.content) {
        calculateWordCount(currentNote.content)
    }

    val characterCount = remember(currentNote.content) {
        currentNote.content.length
    }

    // Poll for formatted content if not available
    LaunchedEffect(note.id, currentNote.hasFormattedContent) {
        if (!currentNote.hasFormattedContent && currentNote.content.length >= 200 && authToken != null) {
            isCheckingFormatting = true
            val repository = NoteRepository()

            repeat(15) { // Poll for up to 30 seconds
                delay(2000)
                try {
                    val result = repository.getNote(authToken, note.id)
                    result.fold(
                        onSuccess = { refreshedNote ->
                            if (refreshedNote.hasFormattedContent) {
                                currentNote = refreshedNote
                                isCheckingFormatting = false
                                return@LaunchedEffect
                            }
                        },
                        onFailure = { /* Continue polling */ }
                    )
                } catch (e: Exception) {
                    // Continue polling on error
                }
            }
            isCheckingFormatting = false
        }
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 16.dp),
        contentPadding = PaddingValues(vertical = 16.dp)
    ) {
        // Metadata header
        item {
            Column(
                modifier = Modifier.padding(bottom = 12.dp)
            ) {
                // Date
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(bottom = 4.dp)
                ) {
                    Icon(
                        Icons.Default.DateRange,
                        contentDescription = null,
                        tint = TextSecondary,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = formatNoteDate(currentNote.createdAt),
                        fontSize = 13.sp,
                        color = TextSecondary
                    )
                }

                // Source type with optional clickable link
                currentNote.sourceType?.let { sourceType ->
                    val context = LocalContext.current
                    val hasSourceUrl = !currentNote.sourceUrl.isNullOrEmpty()

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .padding(bottom = 4.dp)
                            .then(
                                if (hasSourceUrl) {
                                    Modifier.clickable {
                                        currentNote.sourceUrl?.let { url ->
                                            try {
                                                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
                                                context.startActivity(intent)
                                            } catch (e: Exception) {
                                                Toast.makeText(context, context.getString(R.string.could_not_open_link), Toast.LENGTH_SHORT).show()
                                            }
                                        }
                                    }
                                } else Modifier
                            )
                    ) {
                        Icon(
                            when (sourceType) {
                                "video" -> Icons.Default.PlayArrow
                                "recording" -> Icons.Default.Mic
                                "pdf" -> Icons.Default.Description
                                "scan" -> Icons.Default.CameraAlt
                                else -> Icons.Default.Note
                            },
                            contentDescription = null,
                            tint = if (hasSourceUrl) Purple80 else TextSecondary,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            stringResource(R.string.source_label, getSourceLabel(sourceType)),
                            fontSize = 13.sp,
                            color = if (hasSourceUrl) Purple80 else TextSecondary
                        )
                        if (hasSourceUrl) {
                            Spacer(Modifier.width(4.dp))
                            Icon(
                                Icons.Default.OpenInNew,
                                contentDescription = stringResource(R.string.open_source_link),
                                tint = Purple80,
                                modifier = Modifier.size(12.dp)
                            )
                        }
                    }
                }

                // Character and word count with format toggle
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Icon(
                        Icons.Default.Description,
                        contentDescription = null,
                        tint = TextSecondary,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        stringResource(R.string.characters_words_format, "%,d".format(characterCount), "%,d".format(wordCount)),
                        fontSize = 13.sp,
                        color = TextSecondary
                    )

                    Spacer(Modifier.weight(1f))

                    // Toggle between formatted and raw content
                    if (currentNote.hasFormattedContent) {
                        TextButton(
                            onClick = { showRawContent = !showRawContent },
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)
                        ) {
                            Icon(
                                if (showRawContent) Icons.Default.AutoAwesome else Icons.Default.Description,
                                contentDescription = null,
                                tint = Purple80,
                                modifier = Modifier.size(14.dp)
                            )
                            Spacer(Modifier.width(4.dp))
                            Text(
                                if (showRawContent) stringResource(R.string.formatted) else stringResource(R.string.raw),
                                fontSize = 12.sp,
                                color = Purple80
                            )
                        }
                    }
                }

                // Formatting status indicator
                if (currentNote.isFormatting || isCheckingFormatting) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(top = 4.dp)
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(12.dp),
                            strokeWidth = 2.dp,
                            color = TextTertiary
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            stringResource(R.string.formatting_notes),
                            fontSize = 12.sp,
                            color = TextTertiary
                        )
                    }
                }
            }
        }

        // Collapsible Summary Section
        item {
            SummarySection(
                showSummary = showSummary,
                onToggle = { showSummary = !showSummary },
                summaryState = summaryState,
                onGenerateSummary = {
                    if (authToken != null) {
                        aiViewModel.generateSummary(authToken, note.id, "medium", preferredLanguage)
                    }
                },
                onShareNote = {
                    AnalyticsService.trackEvent("share_cta_clicked", mapOf("note_id" to note.id))
                    onShareNote()
                },
                showChallengeFriends = showChallengeFriends,
                onChallengeFriends = {
                    AnalyticsService.trackEvent("challenge_cta_clicked", mapOf("note_id" to note.id))
                    onChallengeFriends()
                },
                onCtaShown = { AnalyticsService.trackEvent("summary_cta_shown", mapOf("note_id" to note.id)) }
            )
            Spacer(Modifier.height(8.dp))
        }

        // Collapsible Read Aloud Section
        item {
            ReadAloudSection(
                showReadAloud = showReadAloud,
                onToggle = { showReadAloud = !showReadAloud },
                phoneVoice = PhoneVoice.reason(
                    online, noteLanguage,
                    hasPlayer = ttsMediaPlayer != null,
                    speaking = phoneEngineState is TtsState.Speaking
                )?.let { reason ->
                    val panel: @Composable (@Composable () -> Unit) -> Unit = { serverFallback ->
                        PhoneVoicePanel(
                            text = displayContent,
                            noteLanguage = noteLanguage,
                            reason = reason,
                            online = online,
                            problem = phoneVoiceProblem,
                            onProblem = { phoneVoiceProblem = it },
                            onStartReading = {
                                if (isTtsPlaying) {
                                    ttsMediaPlayer?.pause()
                                    isTtsPlaying = false
                                }
                            },
                            serverFallback = serverFallback
                        )
                    }
                    panel
                },
                ttsState = ttsState,
                selectedVoice = selectedTtsVoice,
                onVoiceSelected = { selectedTtsVoice = it },
                onGenerateTTS = {
                    if (authToken != null) {
                        aiViewModel.generateTTS(authToken, note.id, selectedTtsVoice)
                    }
                },
                ttsAudioUrl = ttsAudioUrl,
                mediaPlayer = ttsMediaPlayer,
                isPlaying = isTtsPlaying,
                currentPosition = ttsCurrentPosition,
                duration = ttsDuration,
                speed = ttsSpeed,
                onSpeedChange = { newSpeed ->
                    ttsSpeed = newSpeed
                    ttsMediaPlayer?.playbackParams = ttsMediaPlayer?.playbackParams?.setSpeed(newSpeed) ?: android.media.PlaybackParams().setSpeed(newSpeed)
                },
                onPlayPause = {
                    ttsMediaPlayer?.let { player ->
                        if (isTtsPlaying) {
                            player.pause()
                            isTtsPlaying = false
                        } else {
                            player.start()
                            isTtsPlaying = true
                        }
                    } ?: ttsAudioUrl?.let { url ->
                        try {
                            val mp = MediaPlayer().apply {
                                setDataSource(url)
                                prepareAsync()
                                setOnPreparedListener { mp ->
                                    mp.playbackParams = mp.playbackParams.setSpeed(ttsSpeed)
                                    mp.start()
                                    isTtsPlaying = true
                                    ttsDuration = mp.duration
                                }
                                setOnCompletionListener {
                                    isTtsPlaying = false
                                    ttsCurrentPosition = 0
                                }
                            }
                            ttsMediaPlayer?.release()
                            ttsMediaPlayer = mp
                        } catch (e: Exception) {
                            android.util.Log.e("ReadAloud", "Error playing TTS", e)
                        }
                    }
                },
                onSkip = { seconds ->
                    ttsMediaPlayer?.let { player ->
                        val newPos = (player.currentPosition + seconds * 1000).coerceIn(0, player.duration)
                        player.seekTo(newPos)
                        ttsCurrentPosition = newPos
                    }
                }
            )
            Spacer(Modifier.height(12.dp))
            HorizontalDivider(color = DarkSurfaceVariant)
            Spacer(Modifier.height(16.dp))
        }

        // Content - use FormattedNoteView for formatted content, plain text for raw
        item {
            if (currentNote.hasFormattedContent && !showRawContent) {
                // Use formatted markdown view
                FormattedNoteView(
                    content = displayContent,
                    modifier = Modifier.fillMaxWidth()
                )
            } else {
                // Plain text for raw content
                contentChunks.forEach { chunk ->
                    Text(
                        chunk,
                        fontSize = 16.sp,
                        lineHeight = 24.sp,
                        color = TextPrimary
                    )
                }
            }
        }

        // Bottom spacing
        item {
            Spacer(Modifier.height(32.dp))
        }
    }
}

/**
 * Collapsible Summary Section (like iOS)
 */
@Composable
private fun SummarySection(
    showSummary: Boolean,
    onToggle: () -> Unit,
    summaryState: AIContentState,
    onGenerateSummary: () -> Unit,
    onShareNote: () -> Unit,
    onChallengeFriends: () -> Unit,
    showChallengeFriends: Boolean,
    onCtaShown: () -> Unit
) {
    val hasSummary = summaryState is AIContentState.Success<*> &&
                     ((summaryState as AIContentState.Success<*>).content as? AIContentData)?.summary != null

    Column {
        // Summary header/toggle button
        Card(
            onClick = onToggle,
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(containerColor = CardBackground),
            shape = RoundedCornerShape(20.dp)
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    Icons.Default.Summarize,
                    contentDescription = null,
                    tint = Purple80,
                    modifier = Modifier.size(18.dp)
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    stringResource(R.string.summary),
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Medium,
                    color = Purple80
                )

                if (hasSummary) {
                    Spacer(Modifier.width(8.dp))
                    Icon(
                        Icons.Default.CheckCircle,
                        contentDescription = null,
                        tint = AccentGreen,
                        modifier = Modifier.size(14.dp)
                    )
                }

                Spacer(Modifier.weight(1f))

                Icon(
                    if (showSummary) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = null,
                    tint = TextSecondary,
                    modifier = Modifier.size(20.dp)
                )
            }
        }

        // Expanded summary content
        AnimatedVisibility(
            visible = showSummary,
            enter = expandVertically(),
            exit = shrinkVertically()
        ) {
            Card(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 8.dp),
                colors = CardDefaults.cardColors(containerColor = CardBackground.copy(alpha = 0.5f)),
                shape = RoundedCornerShape(20.dp)
            ) {
                Column(modifier = Modifier.padding(12.dp)) {
                    when (summaryState) {
                        is AIContentState.Loading -> {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.Center,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(16.dp),
                                    strokeWidth = 2.dp,
                                    color = Purple80
                                )
                                Spacer(Modifier.width(8.dp))
                                Text(
                                    stringResource(R.string.generating_summary),
                                    fontSize = 13.sp,
                                    color = TextSecondary
                                )
                            }
                        }
                        is AIContentState.Success<*> -> {
                            val summary = (summaryState.content as? AIContentData)?.summary
                            if (summary != null) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.Top
                                ) {
                                    Text(
                                        summary,
                                        fontSize = 14.sp,
                                        color = TextPrimary,
                                        lineHeight = 20.sp,
                                        modifier = Modifier.weight(1f)
                                    )
                                    IconButton(
                                        onClick = onGenerateSummary,
                                        modifier = Modifier.size(24.dp)
                                    ) {
                                        Icon(
                                            Icons.Default.Refresh,
                                            contentDescription = stringResource(R.string.regenerate),
                                            tint = TextSecondary,
                                            modifier = Modifier.size(16.dp)
                                        )
                                    }
                                }
                                // Post-summary next steps: share the note, or turn it into a challenge (a paid tab: free users get the usual dismissible paywall).
                                LaunchedEffect(Unit) { onCtaShown() }
                                Spacer(Modifier.height(12.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    OutlinedButton(onClick = onShareNote, modifier = Modifier.weight(1f)) {
                                        Icon(Icons.Default.Share, contentDescription = null, modifier = Modifier.size(16.dp))
                                        Spacer(Modifier.width(6.dp))
                                        Text(stringResource(R.string.ui_share_this_note), fontSize = 13.sp, maxLines = 1)
                                    }
                                    if (showChallengeFriends) OutlinedButton(onClick = onChallengeFriends, modifier = Modifier.weight(1f)) {
                                        Icon(Icons.Default.EmojiEvents, contentDescription = null, modifier = Modifier.size(16.dp))
                                        Spacer(Modifier.width(6.dp))
                                        Text(stringResource(R.string.ui_challenge_friends), fontSize = 13.sp, maxLines = 1)
                                    }
                                }
                            } else {
                                NoSummaryContent(onGenerateSummary)
                            }
                        }
                        is AIContentState.Error -> {
                            // Say why it did not work (a daily limit, for one) instead of only bringing the button back.
                            Text(
                                summaryState.message,
                                fontSize = 13.sp,
                                color = TextSecondary,
                                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                                modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp)
                            )
                            NoSummaryContent(onGenerateSummary)
                        }
                        else -> {
                            NoSummaryContent(onGenerateSummary)
                        }
                    }
                }
            }
        }
    }
}

/** A daily limit is not an error: its message is shown as written. Anything else keeps the "Sorry, ..." wrapper. */
internal fun chatFailureText(e: Throwable, wrap: (String) -> String = { AppStrings.get(R.string.note_chat_error, it) }): String =
    if (e is com.kreativekoala.scribeai.utils.FreeTierErrors.DailyLimitException && !e.message.isNullOrBlank()) e.message!!
    else wrap(e.message ?: "")

@Composable
private fun NoSummaryContent(onGenerateSummary: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(
            stringResource(R.string.no_summary_yet),
            fontSize = 13.sp,
            color = TextSecondary
        )
        Spacer(Modifier.height(12.dp))
        Button(
            onClick = onGenerateSummary,
            colors = ButtonDefaults.buttonColors(containerColor = Purple80),
            shape = RoundedCornerShape(20.dp)
        ) {
            Icon(
                Icons.Default.AutoAwesome,
                contentDescription = null,
                modifier = Modifier.size(16.dp)
            )
            Spacer(Modifier.width(6.dp))
            Text(stringResource(R.string.generate_summary), fontSize = 13.sp)
        }
    }
}

/**
 * Read Aloud Section - collapsible TTS player (like iOS)
 */
@Composable
private fun ReadAloudSection(
    showReadAloud: Boolean,
    onToggle: () -> Unit,
    /** Set when the phone's own voice is used; it gets the server player as a fallback to show if it cannot. */
    phoneVoice: (@Composable (@Composable () -> Unit) -> Unit)?,
    ttsState: AIContentState,
    selectedVoice: String,
    onVoiceSelected: (String) -> Unit,
    onGenerateTTS: () -> Unit,
    ttsAudioUrl: String?,
    mediaPlayer: MediaPlayer?,
    isPlaying: Boolean,
    currentPosition: Int,
    duration: Int,
    speed: Float,
    onSpeedChange: (Float) -> Unit,
    onPlayPause: () -> Unit,
    onSkip: (Int) -> Unit
) {
    val hasAudio = ttsAudioUrl != null
    val speedOptions = listOf(0.5f, 0.75f, 1.0f, 1.25f, 1.5f, 1.75f, 2.0f)
    var showSpeedMenu by remember { mutableStateOf(false) }

    Column {
        // Header toggle button
        Card(
            onClick = onToggle,
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(containerColor = CardBackground),
            shape = RoundedCornerShape(20.dp),
            border = androidx.compose.foundation.BorderStroke(1.dp, Purple80.copy(alpha = 0.3f))
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    Icons.Default.VolumeUp,
                    contentDescription = null,
                    tint = Purple80,
                    modifier = Modifier.size(18.dp)
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    stringResource(R.string.ui_read_aloud),
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Medium,
                    color = Purple80
                )
                if (hasAudio) {
                    Spacer(Modifier.width(8.dp))
                    Icon(
                        Icons.Default.CheckCircle,
                        contentDescription = null,
                        tint = AccentGreen,
                        modifier = Modifier.size(14.dp)
                    )
                }
                Spacer(Modifier.weight(1f))
                Icon(
                    if (showReadAloud) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = null,
                    tint = TextSecondary,
                    modifier = Modifier.size(20.dp)
                )
            }
        }

        // Expanded content
        AnimatedVisibility(
            visible = showReadAloud,
            enter = expandVertically(),
            exit = shrinkVertically()
        ) {
            Card(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 8.dp),
                colors = CardDefaults.cardColors(containerColor = CardBackground.copy(alpha = 0.5f)),
                shape = RoundedCornerShape(20.dp)
            ) {
                Column(modifier = Modifier.padding(12.dp)) {
                    val serverVoice: @Composable () -> Unit = {
                        when (ttsState) {
                            is AIContentState.Loading -> {
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp),
                                    horizontalArrangement = Arrangement.Center,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = Purple80)
                                    Spacer(Modifier.width(8.dp))
                                    Text(stringResource(R.string.ui_generating_audio), fontSize = 13.sp, color = TextSecondary)
                                }
                            }
                            is AIContentState.Error -> {
                                Text(
                                    (ttsState as AIContentState.Error).message,
                                    fontSize = 12.sp,
                                    color = AccentRed,
                                    modifier = Modifier.padding(bottom = 8.dp)
                                )
                                ReadAloudGenerateSection(selectedVoice, onVoiceSelected, onGenerateTTS)
                            }
                            is AIContentState.Success<*> -> {
                                if (hasAudio) {
                                    // Audio player UI
                                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                        // Progress slider
                                        val sliderPosition = if (duration > 0) currentPosition.toFloat() / duration else 0f
                                        Column {
                                            Slider(
                                                value = sliderPosition,
                                                onValueChange = { fraction ->
                                                    mediaPlayer?.seekTo((fraction * duration).toInt())
                                                },
                                                colors = SliderDefaults.colors(thumbColor = Purple80, activeTrackColor = Purple80),
                                                modifier = Modifier.fillMaxWidth()
                                            )
                                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                                Text(formatTTSTime(currentPosition), fontSize = 10.sp, color = TextSecondary)
                                                Text("-${formatTTSTime(maxOf(0, duration - currentPosition))}", fontSize = 10.sp, color = TextSecondary)
                                            }
                                        }

                                        // Playback controls
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.Center,
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            // Skip backward 10s
                                            IconButton(onClick = { onSkip(-10) }) {
                                                Icon(Icons.Default.Replay10, contentDescription = stringResource(R.string.ui_skip_back_10s), tint = TextPrimary, modifier = Modifier.size(28.dp))
                                            }
                                            Spacer(Modifier.width(16.dp))
                                            // Play/Pause
                                            Box(
                                                modifier = Modifier
                                                    .size(56.dp)
                                                    .background(Purple80, androidx.compose.foundation.shape.CircleShape)
                                                    .clickable(onClick = onPlayPause),
                                                contentAlignment = Alignment.Center
                                            ) {
                                                Icon(
                                                    if (isPlaying) Icons.Default.Pause else Icons.Default.PlayArrow,
                                                    contentDescription = stringResource(if (isPlaying) R.string.pause else R.string.note_play),
                                                    tint = Color.White,
                                                    modifier = Modifier.size(28.dp)
                                                )
                                            }
                                            Spacer(Modifier.width(16.dp))
                                            // Skip forward 10s
                                            IconButton(onClick = { onSkip(10) }) {
                                                Icon(Icons.Default.Forward10, contentDescription = stringResource(R.string.ui_skip_forward_10s), tint = TextPrimary, modifier = Modifier.size(28.dp))
                                            }
                                        }

                                        // Speed and regenerate row
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            // Speed button
                                            Box {
                                                TextButton(onClick = { showSpeedMenu = true }) {
                                                    Text(
                                                        if (speed == 1.0f) "1x" else "${speed}x",
                                                        fontSize = 12.sp,
                                                        fontWeight = FontWeight.Medium,
                                                        color = TextPrimary
                                                    )
                                                }
                                                DropdownMenu(expanded = showSpeedMenu, onDismissRequest = { showSpeedMenu = false }, modifier = Modifier.background(CardBackground)) {
                                                    speedOptions.forEach { s ->
                                                        DropdownMenuItem(
                                                            text = { Text("${s}x", color = if (speed == s) Purple80 else TextPrimary) },
                                                            onClick = {
                                                                onSpeedChange(s)
                                                                showSpeedMenu = false
                                                            }
                                                        )
                                                    }
                                                }
                                            }
                                            Spacer(Modifier.weight(1f))
                                            // Regenerate button
                                            TextButton(onClick = onGenerateTTS) {
                                                Icon(Icons.Default.Refresh, contentDescription = null, tint = TextSecondary, modifier = Modifier.size(14.dp))
                                                Spacer(Modifier.width(4.dp))
                                                Text(stringResource(R.string.regenerate), fontSize = 11.sp, color = TextSecondary)
                                            }
                                        }
                                    }
                                } else {
                                    ReadAloudGenerateSection(selectedVoice, onVoiceSelected, onGenerateTTS)
                                }
                            }
                            else -> {
                                ReadAloudGenerateSection(selectedVoice, onVoiceSelected, onGenerateTTS)
                            }
                        }
                    }
                    if (phoneVoice != null) phoneVoice(serverVoice) else serverVoice()
                }
            }
        }
    }
}

@Composable
private fun ReadAloudGenerateSection(
    selectedVoice: String,
    onVoiceSelected: (String) -> Unit,
    onGenerateTTS: () -> Unit
) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        // Voice selection
        Column {
            Text(stringResource(R.string.ui_voice), fontSize = 11.sp, fontWeight = FontWeight.Medium, color = TextSecondary)
            Spacer(Modifier.height(6.dp))
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                ttsVoices.forEach { voice ->
                    val isSelected = selectedVoice == voice.id
                    Column(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(if (isSelected) Purple80 else DarkSurfaceVariant)
                            .clickable { onVoiceSelected(voice.id) }
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Text(voice.name, fontSize = 11.sp, fontWeight = FontWeight.Medium, color = if (isSelected) Color.White else TextPrimary)
                        Text(stringResource(voice.genderRes), fontSize = 9.sp, color = if (isSelected) Color.White.copy(alpha = 0.7f) else TextTertiary)
                    }
                }
            }
        }

        // Generate button
        Button(
            onClick = onGenerateTTS,
            modifier = Modifier.fillMaxWidth().height(40.dp),
            colors = ButtonDefaults.buttonColors(containerColor = Purple80),
            shape = RoundedCornerShape(20.dp)
        ) {
            Icon(Icons.Default.VolumeUp, contentDescription = null, modifier = Modifier.size(14.dp))
            Spacer(Modifier.width(6.dp))
            Text(stringResource(R.string.ui_generate_audio), fontSize = 13.sp, fontWeight = FontWeight.Medium)
        }

        Text(
            stringResource(R.string.ui_convert_your_notes_to_speech),
            fontSize = 11.sp,
            color = TextTertiary,
            modifier = Modifier.fillMaxWidth(),
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )
    }
}

private fun formatTTSTime(ms: Int): String {
    val totalSeconds = ms / 1000
    val minutes = totalSeconds / 60
    val seconds = totalSeconds % 60
    return "%d:%02d".format(minutes, seconds)
}

/** "Save to Google Drive" needs the server's yes, and a note the server has: never the built-in welcome note. */
internal fun offersDriveExport(driveAvailable: Boolean, note: Note): Boolean = driveAvailable && !note.isWelcomeNote

/** Date and time of a note, in the phone's time zone. */
internal fun formatNoteDate(dateString: String, zone: java.util.TimeZone = java.util.TimeZone.getDefault()): String =
    com.kreativekoala.scribeai.utils.ServerTime.format(dateString, "MMM d, yyyy 'at' h:mm a", zone)

/**
 * Get a user-friendly label for the source type
 */
@Composable
private fun getSourceLabel(sourceType: String): String {
    return when (sourceType.lowercase()) {
        "video" -> stringResource(R.string.source_youtube_video)
        "recording" -> stringResource(R.string.source_audio_recording)
        "pdf" -> stringResource(R.string.source_pdf_document)
        "scan" -> stringResource(R.string.source_scanned_document)
        "image" -> stringResource(R.string.source_image)
        "text" -> stringResource(R.string.source_text)
        else -> sourceType.replaceFirstChar { it.uppercase() }
    }
}

@Composable
fun SummaryTab(note: Note, aiViewModel: AIViewModel, authToken: String?, language: String) {
    val summaryState by aiViewModel.summaryState.collectAsState()
    var selectedLength by remember { mutableStateOf("medium") }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp)
    ) {
        when (val state = summaryState) {
            is AIContentState.Idle -> {
                Column {
                    // Length selector
                    Text(
                        stringResource(R.string.summary_length),
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Medium,
                        color = TextPrimary,
                        modifier = Modifier.padding(bottom = 8.dp)
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.padding(bottom = 24.dp)
                    ) {
                        listOf("short", "medium", "long").forEach { length ->
                            FilterChip(
                                selected = selectedLength == length,
                                onClick = { selectedLength = length },
                                label = { Text(stringResource(when (length) {
                                    "short" -> R.string.note_length_short
                                    "medium" -> R.string.note_length_medium
                                    else -> R.string.note_length_long
                                })) },
                                colors = FilterChipDefaults.filterChipColors(
                                    selectedContainerColor = Purple80,
                                    selectedLabelColor = DarkBackground
                                )
                            ,
                            shape = CircleShape
                            )
                        }
                    }

                    GenerateContentPrompt(
                        icon = Icons.Default.Summarize,
                        title = stringResource(R.string.generate_summary),
                        description = stringResource(R.string.create_summary_description),
                        onGenerate = {
                            if (authToken != null) {
                                aiViewModel.generateSummary(authToken, note.id, selectedLength, language)
                            }
                        }
                    )
                }
            }
            is AIContentState.Loading -> {
                LoadingContent(stringResource(R.string.generating_summary))
            }
            is AIContentState.Success<*> -> {
                val aiContent = state.content as? AIContentData
                Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = CardBackground),
                        shape = RoundedCornerShape(20.dp)
                    ) {
                        Column(modifier = Modifier.padding(16.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    stringResource(R.string.summary),
                                    fontSize = 16.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = Purple80
                                )
                                IconButton(
                                    onClick = {
                                        if (authToken != null) {
                                            aiViewModel.generateSummary(authToken, note.id, selectedLength, language)
                                        }
                                    }
                                ) {
                                    Icon(
                                        Icons.Default.Refresh,
                                        contentDescription = stringResource(R.string.regenerate),
                                        tint = Purple80
                                    )
                                }
                            }
                            Spacer(Modifier.height(12.dp))
                            Text(
                                aiContent?.summary ?: stringResource(R.string.no_summary_available),
                                fontSize = 15.sp,
                                lineHeight = 22.sp,
                                color = TextPrimary
                            )
                        }
                    }
                }
            }
            is AIContentState.Error -> {
                ErrorContent(state.message, dailyLimit = state.dailyLimit, onDismiss = { aiViewModel.resetState("summary") }) {
                    if (authToken != null) {
                        aiViewModel.generateSummary(authToken, note.id, selectedLength, language)
                    }
                }
            }
        }
    }
}

@Composable
fun ChatTab(note: Note, aiViewModel: AIViewModel, authToken: String?, preferredLanguage: String) {
    var messages by remember { mutableStateOf(listOf<ChatMessage>()) }
    var inputText by remember { mutableStateOf("") }
    var isLoading by remember { mutableStateOf(false) }
    var isVoiceMode by remember { mutableStateOf(false) }
    var isListening by remember { mutableStateOf(false) }
    var isSpeaking by remember { mutableStateOf(false) }

    val context = LocalContext.current
    val listState = rememberLazyListState()
    val coroutineScope = rememberCoroutineScope()

    // Text-to-Speech setup
    val tts = remember {
        android.speech.tts.TextToSpeech(context) { status ->
            if (status == android.speech.tts.TextToSpeech.SUCCESS) {
                // TTS initialized successfully
            }
        }
    }

    // Cleanup TTS
    DisposableEffect(Unit) {
        onDispose {
            tts.stop()
            tts.shutdown()
        }
    }

    // Speech recognizer setup
    val speechRecognizerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) { result ->
        isListening = false
        if (result.resultCode == Activity.RESULT_OK) {
            val spokenText = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.get(0)
            if (!spokenText.isNullOrBlank()) {
                if (isVoiceMode) {
                    // In voice mode, automatically send the message
                    sendChatMessage(
                        message = spokenText,
                        noteId = note.id,
                        authToken = authToken,
                        aiViewModel = aiViewModel,
                        messages = messages,
                        onMessagesUpdate = { messages = it },
                        onLoadingChange = { isLoading = it },
                        onInputClear = { inputText = "" },
                        onResponseReceived = { response ->
                            // Speak the response in voice mode
                            if (isVoiceMode) {
                                isSpeaking = true
                                tts.speak(response, android.speech.tts.TextToSpeech.QUEUE_FLUSH, null, null)
                                tts.setOnUtteranceProgressListener(object : android.speech.tts.UtteranceProgressListener() {
                                    override fun onStart(utteranceId: String?) {
                                        isSpeaking = true
                                    }
                                    override fun onDone(utteranceId: String?) {
                                        isSpeaking = false
                                    }
                                    override fun onError(utteranceId: String?) {
                                        isSpeaking = false
                                    }
                                })
                            }
                        }
                    )
                } else {
                    // In text mode, just fill the input
                    inputText = spokenText
                }
            }
        }
    }

    // Auto-scroll to bottom when new message arrives
    LaunchedEffect(messages.size) {
        if (messages.isNotEmpty()) {
            listState.animateScrollToItem(0)
        }
    }

    Column(
        modifier = Modifier.fillMaxSize()
    ) {
        // Mode Toggle Header
        Surface(
            color = CardBackground,
            shadowElevation = 0.dp
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        if (isVoiceMode) Icons.Default.RecordVoiceOver else Icons.Default.Chat,
                        contentDescription = null,
                        tint = if (isVoiceMode) Purple80 else TextSecondary,
                        modifier = Modifier.size(20.dp)
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        if (isVoiceMode) stringResource(R.string.voice_mode) else stringResource(R.string.text_mode),
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Medium,
                        color = if (isVoiceMode) Purple80 else TextPrimary
                    )
                }

                Switch(
                    checked = isVoiceMode,
                    onCheckedChange = {
                        isVoiceMode = it
                        if (!it) {
                            // Stop speaking when exiting voice mode
                            tts.stop()
                            isSpeaking = false
                        }
                    },
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = Purple80,
                        checkedTrackColor = Purple80.copy(alpha = 0.5f)
                    )
                )
            }
        }

        // Messages list
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            if (messages.isEmpty()) {
                WelcomeMessage(isVoiceMode)
            } else {
                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize(),
                    reverseLayout = true,
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.Bottom)
                ) {
                    items(
                        items = messages.reversed(),
                        key = { it.id }
                    ) { message ->
                        ChatMessageBubble(message)
                    }
                }
            }
        }

        // Voice Mode Status Indicator
        if (isVoiceMode) {
            VoiceModeStatusBar(isListening, isSpeaking, isLoading)
        }

        // Loading indicator (for text mode)
        if (!isVoiceMode) {
            AnimatedVisibility(visible = isLoading) {
                LoadingIndicator()
            }
        }

        // Input area
        if (isVoiceMode) {
            VoiceModeInput(
                isListening = isListening,
                isSpeaking = isSpeaking,
                isLoading = isLoading,
                onStartListening = {
                    if (!isLoading && !isSpeaking) {
                        isListening = true
                        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                            putExtra(RecognizerIntent.EXTRA_PROMPT, context.getString(R.string.note_voice_prompt))
                        }
                        try {
                            speechRecognizerLauncher.launch(intent)
                        } catch (e: Exception) {
                            isListening = false
                            Toast.makeText(context, context.getString(R.string.note_toast_voice_unavailable), Toast.LENGTH_SHORT).show()
                        }
                    }
                },
                onStopSpeaking = {
                    tts.stop()
                    isSpeaking = false
                }
            )
        } else {
            ChatInputArea(
                inputText = inputText,
                onInputChange = { inputText = it },
                isLoading = isLoading,
                onSendMessage = {
                    if (inputText.isNotBlank() && !isLoading && authToken != null) {
                        sendChatMessage(
                            message = inputText,
                            noteId = note.id,
                            authToken = authToken,
                            aiViewModel = aiViewModel,
                            messages = messages,
                            onMessagesUpdate = { messages = it },
                            onLoadingChange = { isLoading = it },
                            onInputClear = { inputText = "" },
                            onResponseReceived = {}
                        )
                    }
                },
                onVoiceInput = {
                    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                        putExtra(RecognizerIntent.EXTRA_PROMPT, context.getString(R.string.note_voice_prompt))
                    }
                    try {
                        speechRecognizerLauncher.launch(intent)
                    } catch (e: Exception) {
                        Toast.makeText(context, context.getString(R.string.note_toast_voice_unavailable), Toast.LENGTH_SHORT).show()
                    }
                }
            )
        }
    }
}

@Composable
private fun WelcomeMessage(isVoiceMode: Boolean) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .padding(32.dp),
        contentAlignment = Alignment.Center
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(
                if (isVoiceMode) Icons.Default.RecordVoiceOver else Icons.Default.Chat,
                contentDescription = null,
                modifier = Modifier.size(64.dp),
                tint = Purple80
            )
            Spacer(Modifier.height(16.dp))
            Text(
                if (isVoiceMode) stringResource(R.string.voice_mode) else stringResource(R.string.ask_about_notes),
                fontSize = 18.sp,
                fontWeight = FontWeight.SemiBold,
                color = TextPrimary,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center
            )
            Spacer(Modifier.height(8.dp))
            Text(
                if (isVoiceMode)
                    stringResource(R.string.tap_to_speak)
                else
                    stringResource(R.string.ask_about_notes_description),
                fontSize = 14.sp,
                color = TextSecondary,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center
            )
        }
    }
}

@Composable
private fun VoiceModeStatusBar(isListening: Boolean, isSpeaking: Boolean, isLoading: Boolean) {
    AnimatedVisibility(visible = isListening || isSpeaking || isLoading) {
        Surface(
            color = when {
                isListening -> Purple80.copy(alpha = 0.1f)
                isSpeaking -> Purple80.copy(alpha = 0.2f)
                else -> CardBackground
            },
            modifier = Modifier.fillMaxWidth()
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(16.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center
            ) {
                when {
                    isListening -> {
                        CircularProgressIndicator(
                            modifier = Modifier.size(20.dp),
                            strokeWidth = 2.dp,
                            color = Purple80
                        )
                        Spacer(Modifier.width(12.dp))
                        Text(
                            stringResource(R.string.listening),
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Medium,
                            color = Purple80
                        )
                    }
                    isSpeaking -> {
                        Icon(
                            Icons.Default.VolumeUp,
                            contentDescription = null,
                            tint = Purple80,
                            modifier = Modifier.size(20.dp)
                        )
                        Spacer(Modifier.width(12.dp))
                        Text(
                            stringResource(R.string.speaking),
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Medium,
                            color = Purple80
                        )
                    }
                    isLoading -> {
                        CircularProgressIndicator(
                            modifier = Modifier.size(20.dp),
                            strokeWidth = 2.dp,
                            color = Purple80
                        )
                        Spacer(Modifier.width(12.dp))
                        Text(
                            stringResource(R.string.loading),
                            fontSize = 15.sp,
                            color = TextSecondary
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun VoiceModeInput(
    isListening: Boolean,
    isSpeaking: Boolean,
    isLoading: Boolean,
    onStartListening: () -> Unit,
    onStopSpeaking: () -> Unit
) {
    Surface(
        color = CardBackground,
        shadowElevation = 0.dp
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(32.dp),
            contentAlignment = Alignment.Center
        ) {
            if (isSpeaking) {
                // Stop button when AI is speaking
                FloatingActionButton(
                    onClick = onStopSpeaking,
                    containerColor = AccentRed,
                    contentColor = DarkBackground,
                    modifier = Modifier.size(80.dp)
                ) {
                    Icon(
                        Icons.Default.Stop,
                        contentDescription = stringResource(R.string.stop_speaking),
                        modifier = Modifier.size(36.dp)
                    )
                }
            } else {
                // Microphone button
                FloatingActionButton(
                    onClick = onStartListening,
                    containerColor = Purple80,
                    contentColor = DarkBackground,
                    modifier = Modifier.size(80.dp),
                    elevation = FloatingActionButtonDefaults.elevation(
                        defaultElevation = if (isListening) 8.dp else 6.dp
                    )
                ) {
                    Icon(
                        Icons.Default.Mic,
                        contentDescription = if (isListening) stringResource(R.string.listening) else stringResource(R.string.tap_to_speak),
                        modifier = Modifier.size(36.dp)
                    )
                }
            }
        }
    }
}

// Update the sendChatMessage function to include callback for response
private fun sendChatMessage(
    message: String,
    noteId: String,
    authToken: String?,
    aiViewModel: AIViewModel,
    messages: List<ChatMessage>,
    onMessagesUpdate: (List<ChatMessage>) -> Unit,
    onLoadingChange: (Boolean) -> Unit,
    onInputClear: () -> Unit,
    onResponseReceived: (String) -> Unit
) {
    if (authToken == null) return

    val userMessage = ChatMessage(
        id = System.currentTimeMillis().toString(),
        text = message,
        isUser = true
    )
    onMessagesUpdate(messages + userMessage)
    onInputClear()
    onLoadingChange(true)

    kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Main).launch {
        try {
            val conversationHistory = messages.map { msg ->
                ChatMessage(
                    text = msg.text,
                    isUser = msg.isUser
                )
            }

            val response = aiViewModel.chatWithNote(authToken, noteId, message, conversationHistory)
            val aiMessage = ChatMessage(
                id = System.currentTimeMillis().toString(),
                text = response,
                isUser = false
            )
            onMessagesUpdate(messages + userMessage + aiMessage)
            onResponseReceived(response)
        } catch (e: Exception) {
            val errorMessage = ChatMessage(
                id = System.currentTimeMillis().toString(),
                text = chatFailureText(e),
                isUser = false
            )
            onMessagesUpdate(messages + userMessage + errorMessage)
        } finally {
            onLoadingChange(false)
        }
    }
}

@Composable
private fun WelcomeMessage() {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .padding(32.dp),
        contentAlignment = Alignment.Center
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(
                Icons.Default.Chat,
                contentDescription = null,
                modifier = Modifier.size(64.dp),
                tint = Purple80
            )
            Spacer(Modifier.height(16.dp))
            Text(
                stringResource(R.string.ask_about_notes),
                fontSize = 18.sp,
                fontWeight = FontWeight.SemiBold,
                color = TextPrimary,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center
            )
            Spacer(Modifier.height(8.dp))
            Text(
                stringResource(R.string.ask_about_notes_description),
                fontSize = 14.sp,
                color = TextSecondary,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center
            )
        }
    }
}

@Composable
private fun LoadingIndicator() {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        CircularProgressIndicator(
            modifier = Modifier.size(16.dp),
            strokeWidth = 2.dp,
            color = Purple80
        )
        Spacer(Modifier.width(8.dp))
        Text(
            stringResource(R.string.loading),
            fontSize = 14.sp,
            color = TextSecondary
        )
    }
}

@Composable
fun ChatInputArea(
    inputText: String,
    onInputChange: (String) -> Unit,
    isLoading: Boolean,
    onSendMessage: () -> Unit,
    onVoiceInput: () -> Unit
) {
    Surface(
        color = CardBackground,
        shadowElevation = 0.dp
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            verticalAlignment = Alignment.Bottom
        ) {
            // Voice input button
            IconButton(
                onClick = onVoiceInput,
                enabled = !isLoading,
                modifier = Modifier.size(48.dp)
            ) {
                Icon(
                    Icons.Default.Mic,
                    contentDescription = stringResource(R.string.voice_mode),
                    tint = if (isLoading) TextTertiary else Purple80,
                    modifier = Modifier.size(24.dp)
                )
            }

            Spacer(Modifier.width(8.dp))

            // Text input
            OutlinedTextField(
                value = inputText,
                onValueChange = onInputChange,
                modifier = Modifier.weight(1f),
                placeholder = { Text(stringResource(R.string.type_a_message), fontSize = 14.sp) },
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = Purple80,
                    unfocusedBorderColor = DarkSurfaceVariant,
                    focusedTextColor = TextPrimary,
                    unfocusedTextColor = TextPrimary,
                    cursorColor = Purple80,
                    disabledBorderColor = DarkSurfaceVariant,
                    disabledTextColor = TextSecondary
                ),
                shape = RoundedCornerShape(24.dp),
                keyboardOptions = KeyboardOptions(
                    imeAction = ImeAction.Send
                ),
                keyboardActions = KeyboardActions(
                    onSend = { onSendMessage() }
                ),
                maxLines = 4,
                enabled = !isLoading
            )

            Spacer(Modifier.width(8.dp))

            // Send button
            FloatingActionButton(
                onClick = onSendMessage,
                containerColor = Purple80,
                contentColor = DarkBackground,
                modifier = Modifier.size(48.dp)
            ) {
                Icon(
                    Icons.AutoMirrored.Filled.Send,
                    contentDescription = stringResource(R.string.send),
                    modifier = Modifier.size(20.dp)
                )
            }
        }
    }
}

@Composable
fun ChatMessageBubble(message: ChatMessage) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (message.isUser) Arrangement.End else Arrangement.Start
    ) {
        Card(
            modifier = Modifier
                .widthIn(max = 280.dp)
                .wrapContentHeight(), // Changed from fixed height
            colors = CardDefaults.cardColors(
                containerColor = if (message.isUser) Purple80 else CardBackground
            ),
            shape = RoundedCornerShape(
                topStart = 16.dp,
                topEnd = 16.dp,
                bottomStart = if (message.isUser) 16.dp else 4.dp,
                bottomEnd = if (message.isUser) 4.dp else 16.dp
            )
        ) {
            if (message.isUser) {
                Text(
                    message.text,
                    modifier = Modifier.padding(12.dp),
                    fontSize = 14.sp,
                    color = DarkBackground,
                    lineHeight = 20.sp
                )
            } else {
                // AI responses come back as Markdown (## headings, **bold**,
                // bullets, code, etc). Render them via the in-house parser so
                // we don't show raw "##" literals.
                FormattedNoteView(
                    content = message.text,
                    modifier = Modifier.padding(12.dp)
                )
            }
        }
    }
}

// Helper function to send messages
private fun sendChatMessage(
    message: String,
    noteId: String,
    authToken: String,
    aiViewModel: AIViewModel,
    messages: List<ChatMessage>,
    onMessagesUpdate: (List<ChatMessage>) -> Unit,
    onLoadingChange: (Boolean) -> Unit,
    onInputClear: () -> Unit
) {
    val userMessage = ChatMessage(
        id = System.currentTimeMillis().toString(),
        text = message,
        isUser = true
    )
    onMessagesUpdate(messages + userMessage)
    onInputClear()
    onLoadingChange(true)

    kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Main).launch {
        try {
            val response = aiViewModel.chatWithNote(authToken, noteId, message, messages)
            val aiMessage = ChatMessage(
                id = System.currentTimeMillis().toString(),
                text = response,
                isUser = false
            )
            onMessagesUpdate(messages + userMessage + aiMessage)
        } catch (e: Exception) {
            val errorMessage = ChatMessage(
                id = System.currentTimeMillis().toString(),
                text = chatFailureText(e),
                isUser = false
            )
            onMessagesUpdate(messages + userMessage + errorMessage)
        } finally {
            onLoadingChange(false)
        }
    }
}



// MARK: - Infographic Tab

// Style options for infographic
enum class InfographicStyle(val value: String, @StringRes val labelRes: Int, val icon: androidx.compose.ui.graphics.vector.ImageVector) {
    MODERN("modern", R.string.infographic_style_modern, Icons.Default.AutoAwesome),
    COLORFUL("colorful", R.string.infographic_style_colorful, Icons.Default.Palette),
    MINIMAL("minimal", R.string.infographic_style_minimal, Icons.Default.GridOn),
    PROFESSIONAL("professional", R.string.infographic_style_pro, Icons.Default.BusinessCenter)
}

@Composable
fun InfographicTab(
    note: Note,
    aiViewModel: AIViewModel,
    authToken: String?,
    preferredLanguage: String
) {
    val infographicState by aiViewModel.infographicState.collectAsState()
    var timeElapsed by remember { mutableStateOf(0) }
    var selectedStyle by remember { mutableStateOf(InfographicStyle.MODERN) }
    var showFullScreen by remember { mutableStateOf(false) }
    val context = LocalContext.current

    LaunchedEffect(infographicState) {
        if (infographicState is AIContentState.Loading) {
            while (true) {
                delay(1000)
                timeElapsed++
            }
        } else {
            timeElapsed = 0
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp)
    ) {
        when (val state = infographicState) {
            is AIContentState.Idle -> {
                // Infographic generation options UI
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Icon(
                        Icons.Default.Image,
                        contentDescription = null,
                        modifier = Modifier.size(64.dp),
                        tint = Purple80
                    )
                    Spacer(Modifier.height(16.dp))
                    Text(
                        stringResource(R.string.ui_generate_infographic),
                        fontSize = 20.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = TextPrimary
                    )
                    Spacer(Modifier.height(8.dp))
                    Text(
                        stringResource(R.string.ui_create_a_visual_summary_of),
                        fontSize = 14.sp,
                        color = TextSecondary,
                        textAlign = androidx.compose.ui.text.style.TextAlign.Center
                    )

                    Spacer(Modifier.height(24.dp))

                    // Style selection
                    Text(
                        stringResource(R.string.ui_style),
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Medium,
                        color = TextPrimary,
                        modifier = Modifier.align(Alignment.Start)
                    )
                    Spacer(Modifier.height(12.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        InfographicStyle.entries.forEach { style ->
                            InfographicStyleCard(
                                style = style,
                                isSelected = selectedStyle == style,
                                onClick = { selectedStyle = style },
                                modifier = Modifier.weight(1f)
                            )
                        }
                    }

                    Spacer(Modifier.height(24.dp))

                    // Feature list
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        InfographicFeatureRow(Icons.Default.AutoAwesome, stringResource(R.string.infographic_feature_design))
                        InfographicFeatureRow(Icons.Default.DataUsage, stringResource(R.string.infographic_feature_stats))
                        InfographicFeatureRow(Icons.Default.FormatListBulleted, stringResource(R.string.infographic_feature_points))
                        InfographicFeatureRow(Icons.Default.Share, stringResource(R.string.infographic_feature_share))
                    }

                    Spacer(Modifier.height(8.dp))

                    // Pro note
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.Center,
                        modifier = Modifier.padding(vertical = 8.dp)
                    ) {
                        Icon(
                            Icons.Default.Star,
                            contentDescription = null,
                            tint = TextTertiary,
                            modifier = Modifier.size(14.dp)
                        )
                        Spacer(Modifier.width(4.dp))
                        Text(
                            stringResource(R.string.ui_infographics_are_part_of_scribeai),
                            fontSize = 12.sp,
                            color = TextTertiary
                        )
                    }

                    Spacer(Modifier.height(24.dp))

                    Button(
                        onClick = {
                            if (authToken != null) {
                                aiViewModel.generateInfographic(
                                    authToken,
                                    note.id,
                                    style = selectedStyle.value,
                                    language = preferredLanguage
                                )
                            }
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(56.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Purple80),
                        shape = RoundedCornerShape(20.dp)
                    ) {
                        Icon(Icons.Default.AutoAwesome, contentDescription = null, modifier = Modifier.size(22.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(stringResource(R.string.ui_generate_infographic), fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
            is AIContentState.Loading -> {
                Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        CircularProgressIndicator(color = Purple80)
                        Spacer(Modifier.height(16.dp))
                        Text(
                            stringResource(R.string.ui_creating_your_infographic),
                            fontSize = 16.sp,
                            color = TextSecondary
                        )
                        Spacer(Modifier.height(8.dp))
                        Text(
                            stringResource(R.string.ui_this_may_take_30_60),
                            fontSize = 14.sp,
                            color = TextTertiary
                        )
                        Spacer(Modifier.height(4.dp))
                        Text(
                            stringResource(R.string.note_time_elapsed_label, timeElapsed),
                            fontSize = 12.sp,
                            color = TextTertiary
                        )
                        Spacer(Modifier.height(8.dp))
                        Text(
                            stringResource(R.string.ui_ai_is_extracting_key_points),
                            fontSize = 12.sp,
                            color = TextTertiary
                        )
                    }
                }
            }
            is AIContentState.Success<*> -> {
                val data = state.content
                if (data is InfographicData) {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        // Header with regenerate button
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                stringResource(R.string.ui_ai_infographic),
                                fontSize = 18.sp,
                                fontWeight = FontWeight.Bold,
                                color = TextPrimary
                            )
                            TextButton(
                                onClick = {
                                    aiViewModel.resetState("infographic")
                                    if (authToken != null) {
                                        aiViewModel.generateInfographic(authToken, note.id, language = preferredLanguage)
                                    }
                                }
                            ) {
                                Icon(
                                    Icons.Default.Refresh,
                                    contentDescription = null,
                                    tint = Purple80,
                                    modifier = Modifier.size(16.dp)
                                )
                                Spacer(Modifier.width(4.dp))
                                Text(stringResource(R.string.regenerate), color = Purple80, fontSize = 13.sp)
                            }
                        }

                        Spacer(Modifier.height(16.dp))

                        // Infographic image
                        Card(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { showFullScreen = true },
                            shape = RoundedCornerShape(20.dp),
                            colors = CardDefaults.cardColors(containerColor = DarkSurface)
                        ) {
                            AsyncImage(
                                model = ImageRequest.Builder(context)
                                    .data(data.imageUrl)
                                    .crossfade(true)
                                    .build(),
                                contentDescription = stringResource(R.string.ui_generated_infographic),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 300.dp),
                                contentScale = androidx.compose.ui.layout.ContentScale.Fit
                            )
                        }

                        Spacer(Modifier.height(8.dp))

                        Text(
                            stringResource(R.string.ui_tap_image_to_view_full),
                            fontSize = 12.sp,
                            color = TextTertiary
                        )

                        Spacer(Modifier.height(16.dp))

                        // Extracted data summary (if available)
                        data.extractedData?.let { extractedData ->
                            InfographicExtractedDataCard(extractedData)
                        }

                        Spacer(Modifier.height(16.dp))

                        // Share/Save buttons
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            OutlinedButton(
                                onClick = {
                                    val intent = Intent(Intent.ACTION_SEND).apply {
                                        type = "text/plain"
                                        putExtra(Intent.EXTRA_TEXT, data.imageUrl)
                                    }
                                    context.startActivity(Intent.createChooser(intent, context.getString(R.string.share)))
                                },
                                modifier = Modifier
                                    .weight(1f)
                                    .height(44.dp),
                                shape = RoundedCornerShape(22.dp)
                            ) {
                                Icon(Icons.Default.Share, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(6.dp))
                                Text(stringResource(R.string.share), fontSize = 14.sp)
                            }

                            Button(
                                onClick = {
                                    // Open URL in browser to download
                                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(data.imageUrl))
                                    context.startActivity(intent)
                                    Toast.makeText(context, context.getString(R.string.note_toast_opening_image), Toast.LENGTH_SHORT).show()
                                },
                                modifier = Modifier
                                    .weight(1f)
                                    .height(44.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = Purple80),
                                shape = RoundedCornerShape(22.dp)
                            ) {
                                Icon(Icons.Default.Download, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(6.dp))
                                Text(stringResource(R.string.save), fontSize = 14.sp)
                            }
                        }
                    }
                } else {
                    // Fallback for unexpected data type
                    Text(stringResource(R.string.ui_infographic_generated_but_couldn_t), color = TextSecondary)
                }
            }
            is AIContentState.Error -> {
                ErrorContent(state.message, dailyLimit = state.dailyLimit, onDismiss = { aiViewModel.resetState("infographic") }) {
                    if (authToken != null) {
                        aiViewModel.generateInfographic(authToken, note.id, language = preferredLanguage)
                    }
                }
            }
        }
    }

    // Full screen dialog
    if (showFullScreen) {
        val data = (infographicState as? AIContentState.Success<*>)?.content as? InfographicData
        data?.let {
            InfographicFullScreenDialog(
                imageUrl = it.imageUrl,
                onDismiss = { showFullScreen = false }
            )
        }
    }
}

@Composable
private fun InfographicStyleCard(
    style: InfographicStyle,
    isSelected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Card(
        modifier = modifier
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(
            containerColor = if (isSelected) Purple80.copy(alpha = 0.2f) else DarkSurfaceVariant
        ),
        border = if (isSelected) androidx.compose.foundation.BorderStroke(2.dp, Purple80) else null
    ) {
        Column(
            modifier = Modifier
                .padding(vertical = 10.dp, horizontal = 4.dp)
                .fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Icon(
                style.icon,
                contentDescription = null,
                tint = if (isSelected) Purple80 else TextSecondary,
                modifier = Modifier.size(18.dp)
            )
            Spacer(Modifier.height(4.dp))
            Text(
                stringResource(style.labelRes),
                fontSize = 10.sp,
                fontWeight = FontWeight.Medium,
                color = if (isSelected) Purple80 else TextSecondary
            )
        }
    }
}

@Composable
private fun InfographicFeatureRow(icon: androidx.compose.ui.graphics.vector.ImageVector, text: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, contentDescription = null, tint = Purple80, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(12.dp))
        Text(text, fontSize = 14.sp, color = TextSecondary)
    }
}

@Composable
private fun InfographicExtractedDataCard(data: InfographicExtractedData) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = CardBackground)
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            // Title
            data.title?.let { title ->
                Text(
                    stringResource(R.string.label_title),
                    fontSize = 12.sp,
                    color = TextTertiary
                )
                Text(
                    title,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = TextPrimary
                )
                Spacer(Modifier.height(12.dp))
            }

            // Key Stats
            data.keyStats?.takeIf { it.isNotEmpty() }?.let { stats ->
                Text(
                    stringResource(R.string.ui_key_statistics),
                    fontSize = 12.sp,
                    color = TextTertiary
                )
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    stats.take(3).forEach { stat ->
                        Card(
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(20.dp),
                            colors = CardDefaults.cardColors(containerColor = DarkSurfaceVariant)
                        ) {
                            Column(
                                modifier = Modifier.padding(8.dp),
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                Text(
                                    stat.value,
                                    fontSize = 16.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = Purple80
                                )
                                Text(
                                    stat.label,
                                    fontSize = 10.sp,
                                    color = TextSecondary,
                                    maxLines = 2,
                                    textAlign = androidx.compose.ui.text.style.TextAlign.Center
                                )
                            }
                        }
                    }
                }
                Spacer(Modifier.height(12.dp))
            }

            // Key Takeaway
            data.keyTakeaway?.let { takeaway ->
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(20.dp),
                    colors = CardDefaults.cardColors(containerColor = AccentGreen.copy(alpha = 0.1f))
                ) {
                    Column(modifier = Modifier.padding(12.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                Icons.Default.Lightbulb,
                                contentDescription = null,
                                tint = AccentGreen,
                                modifier = Modifier.size(14.dp)
                            )
                            Spacer(Modifier.width(6.dp))
                            Text(
                                stringResource(R.string.ui_key_takeaway),
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium,
                                color = AccentGreen
                            )
                        }
                        Spacer(Modifier.height(4.dp))
                        Text(
                            takeaway,
                            fontSize = 14.sp,
                            color = TextPrimary,
                            lineHeight = 20.sp
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun InfographicFullScreenDialog(
    imageUrl: String,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current

    androidx.compose.ui.window.Dialog(
        onDismissRequest = onDismiss,
        properties = androidx.compose.ui.window.DialogProperties(
            usePlatformDefaultWidth = false
        )
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(DarkBackground)
        ) {
            AsyncImage(
                model = ImageRequest.Builder(context)
                    .data(imageUrl)
                    .crossfade(true)
                    .build(),
                contentDescription = stringResource(R.string.ui_full_screen_infographic),
                modifier = Modifier
                    .fillMaxSize()
                    .padding(16.dp),
                contentScale = androidx.compose.ui.layout.ContentScale.Fit
            )

            // Close button
            IconButton(
                onClick = onDismiss,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(16.dp)
            ) {
                Icon(
                    Icons.Default.Close,
                    contentDescription = stringResource(R.string.close),
                    tint = TextPrimary,
                    modifier = Modifier.size(32.dp)
                )
            }
        }
    }
}

// Voice gender grouping for podcast (like iOS)
enum class VoiceGender(@StringRes val labelRes: Int) {
    FEMALE(R.string.voice_gender_female),
    MALE(R.string.voice_gender_male)
}

// Individual voice options (like iOS) - maps human names to TTS voice IDs
enum class PodcastVoice(
    val value: String,
    val displayName: String,
    val gender: VoiceGender,
    val icon: androidx.compose.ui.graphics.vector.ImageVector
) {
    SARAH("nova", "Sarah", VoiceGender.FEMALE, Icons.Default.Face),
    EMILY("shimmer", "Emily", VoiceGender.FEMALE, Icons.Default.Face),
    JAMES("echo", "James", VoiceGender.MALE, Icons.Default.Person),
    DANIEL("fable", "Daniel", VoiceGender.MALE, Icons.Default.Person),
    MARCUS("onyx", "Marcus", VoiceGender.MALE, Icons.Default.Person)
}

// TTS voice options for Read Aloud
data class TTSVoice(val id: String, val name: String, @StringRes val genderRes: Int)

val ttsVoices = listOf(
    TTSVoice("nova", "Sarah", R.string.voice_gender_female),
    TTSVoice("shimmer", "Emily", R.string.voice_gender_female),
    TTSVoice("echo", "James", R.string.voice_gender_male),
    TTSVoice("fable", "Daniel", R.string.voice_gender_male),
    TTSVoice("onyx", "Marcus", R.string.voice_gender_male)
)

// Duration options
data class DurationOption(val id: String, val label: String, val description: String)

@Composable
fun PodcastTab(note: Note, aiViewModel: AIViewModel, authToken: String?, preferredLanguage: String) {
    val podcastState by aiViewModel.podcastState.collectAsState()
    var timeElapsed by remember { mutableStateOf(0) }
    var isPlaying by remember { mutableStateOf(false) }
    var mediaPlayer by remember { mutableStateOf<MediaPlayer?>(null) }
    var currentPosition by remember { mutableStateOf(0) }
    var duration by remember { mutableStateOf(0) }

    // Podcast generation options
    var selectedDuration by remember { mutableStateOf("short") }
    var selectedGender by remember { mutableStateOf(VoiceGender.FEMALE) }
    var selectedVoice by remember { mutableStateOf(PodcastVoice.SARAH) }
    var showInstructions by remember { mutableStateOf(false) }
    var instructions by remember { mutableStateOf("") }
    var showOnDeviceReadAloud by remember { mutableStateOf(false) }

    val durationOptions = listOf(
        DurationOption("short", stringResource(R.string.podcast_duration_short), stringResource(R.string.podcast_duration_range, 3, 5)),
        DurationOption("medium", stringResource(R.string.podcast_duration_medium), stringResource(R.string.podcast_duration_range, 8, 12)),
        DurationOption("long", stringResource(R.string.podcast_duration_long), stringResource(R.string.podcast_duration_range, 15, 20))
    )

    val context = LocalContext.current

    // Cleanup media player
    DisposableEffect(Unit) {
        onDispose {
            mediaPlayer?.release()
        }
    }

    LaunchedEffect(podcastState) {
        if (podcastState is AIContentState.Loading) {
            while (true) {
                delay(1000)
                timeElapsed++
            }
        } else {
            timeElapsed = 0
        }
    }

    // Update progress
    LaunchedEffect(isPlaying) {
        while (isPlaying) {
            mediaPlayer?.let {
                currentPosition = it.currentPosition
                if (duration == 0) {
                    duration = it.duration
                }
            }
            delay(100)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp)
    ) {
        when (val state = podcastState) {
            is AIContentState.Idle -> {
                val wordCount = remember(note.content) {
                    note.content.split(Regex("\\s+")).filter { it.isNotEmpty() }.size
                }
                val hasEnoughContent = wordCount >= 50

                // Podcast generation options UI
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Icon(
                        Icons.Default.Podcasts,
                        contentDescription = null,
                        modifier = Modifier.size(64.dp),
                        tint = Purple80
                    )
                    Spacer(Modifier.height(16.dp))
                    Text(
                        stringResource(R.string.ui_generate_audio_podcast),
                        fontSize = 20.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = TextPrimary
                    )
                    Spacer(Modifier.height(8.dp))
                    Text(
                        stringResource(R.string.ui_creates_a_2_host_ai),
                        fontSize = 14.sp,
                        color = TextSecondary,
                        textAlign = androidx.compose.ui.text.style.TextAlign.Center
                    )
                    Spacer(Modifier.height(12.dp))
                    // Word count indicator
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .background(
                                if (hasEnoughContent) Purple80.copy(alpha = 0.1f) else AccentRed.copy(alpha = 0.1f),
                                RoundedCornerShape(20.dp)
                            )
                            .padding(horizontal = 12.dp, vertical = 6.dp)
                    ) {
                        Icon(
                            if (hasEnoughContent) Icons.Default.CheckCircle else Icons.Default.Info,
                            contentDescription = null,
                            tint = if (hasEnoughContent) Purple80 else AccentRed,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(Modifier.width(6.dp))
                        Text(
                            if (hasEnoughContent) pluralStringResource(R.plurals.note_words_ready, wordCount, wordCount)
                            else pluralStringResource(R.plurals.note_words_needs_more, wordCount, wordCount),
                            fontSize = 13.sp,
                            color = if (hasEnoughContent) Purple80 else AccentRed,
                            fontWeight = FontWeight.Medium
                        )
                    }

                    Spacer(Modifier.height(24.dp))

                    // Duration selector
                    Text(
                        stringResource(R.string.ui_duration),
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Medium,
                        color = TextPrimary,
                        modifier = Modifier.align(Alignment.Start)
                    )
                    Spacer(Modifier.height(12.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        durationOptions.forEach { option ->
                            DurationOptionCard(
                                option = option,
                                isSelected = selectedDuration == option.id,
                                onClick = { selectedDuration = option.id },
                                modifier = Modifier.weight(1f)
                            )
                        }
                    }

                    Spacer(Modifier.height(20.dp))

                    // Voice selector - gender then individual voice
                    Text(
                        stringResource(R.string.ui_voice),
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Medium,
                        color = TextPrimary,
                        modifier = Modifier.align(Alignment.Start)
                    )
                    Spacer(Modifier.height(8.dp))
                    // Gender selector
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        VoiceGender.entries.forEach { gender ->
                            FilterChip(
                                selected = selectedGender == gender,
                                onClick = {
                                    selectedGender = gender
                                    // Auto-select first voice of that gender
                                    selectedVoice = PodcastVoice.entries.first { it.gender == gender }
                                },
                                label = { Text(stringResource(gender.labelRes)) },
                                colors = FilterChipDefaults.filterChipColors(
                                    selectedContainerColor = Purple80,
                                    selectedLabelColor = DarkBackground
                                )
                            ,
                            shape = CircleShape
                            )
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    // Individual voice names for selected gender
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        PodcastVoice.entries.filter { it.gender == selectedGender }.forEach { voice ->
                            FilterChip(
                                selected = selectedVoice == voice,
                                onClick = { selectedVoice = voice },
                                label = { Text(voice.displayName) },
                                colors = FilterChipDefaults.filterChipColors(
                                    selectedContainerColor = Purple80.copy(alpha = 0.3f),
                                    selectedLabelColor = Purple80
                                ),
                                shape = CircleShape
                            )
                        }
                    }

                    Spacer(Modifier.height(20.dp))

                    // Instructions (expandable)
                    if (showInstructions) {
                        Column(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    stringResource(R.string.ui_instructions),
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Medium,
                                    color = TextPrimary
                                )
                                IconButton(onClick = { showInstructions = false; instructions = "" }) {
                                    Icon(
                                        Icons.Default.Close,
                                        contentDescription = stringResource(R.string.close),
                                        tint = TextSecondary,
                                        modifier = Modifier.size(18.dp)
                                    )
                                }
                            }
                            Spacer(Modifier.height(8.dp))
                            OutlinedTextField(
                                value = instructions,
                                onValueChange = { instructions = it },
                                modifier = Modifier.fillMaxWidth(),
                                placeholder = { Text(stringResource(R.string.ui_describe_any_specific_focus_or), color = TextTertiary) },
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedBorderColor = Purple80,
                                    unfocusedBorderColor = DarkSurfaceVariant,
                                    focusedContainerColor = CardBackground,
                                    unfocusedContainerColor = CardBackground
                                ),
                                shape = RoundedCornerShape(20.dp),
                                minLines = 2,
                                maxLines = 4
                            )
                        }
                    } else {
                        OutlinedButton(
                            onClick = { showInstructions = true },
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(20.dp),
                            border = androidx.compose.foundation.BorderStroke(1.dp, Purple80.copy(alpha = 0.3f))
                        ) {
                            Icon(
                                Icons.Default.Add,
                                contentDescription = null,
                                tint = Purple80,
                                modifier = Modifier.size(18.dp)
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(stringResource(R.string.ui_add_instructions), color = Purple80)
                            Spacer(Modifier.weight(1f))
                            Text(
                                stringResource(R.string.ui_optional),
                                fontSize = 10.sp,
                                color = TextTertiary
                            )
                        }
                    }

                    Spacer(Modifier.height(32.dp))

                    // Generate button
                    Button(
                        onClick = {
                            if (authToken != null && hasEnoughContent) {
                                val trimmedInstructions = instructions.trim().ifEmpty { null }
                                aiViewModel.generatePodcast(
                                    authToken,
                                    note.id,
                                    generateAudio = true,
                                    duration = selectedDuration,
                                    voice = selectedVoice.value,
                                    instructions = trimmedInstructions,
                                    language = preferredLanguage
                                )
                            }
                        },
                        enabled = hasEnoughContent && authToken != null,
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(52.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Purple80,
                            disabledContainerColor = Purple80.copy(alpha = 0.3f)
                        ),
                        shape = RoundedCornerShape(20.dp)
                    ) {
                        Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(22.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(stringResource(R.string.ui_generate_podcast), fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
            is AIContentState.Loading -> {
                Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier.padding(32.dp)
                    ) {
                        CircularProgressIndicator(
                            color = Purple80,
                            modifier = Modifier.size(64.dp),
                            strokeWidth = 6.dp
                        )
                        Spacer(Modifier.height(24.dp))
                        Text(
                            stringResource(R.string.ui_generating_your_podcast),
                            fontSize = 18.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = TextPrimary
                        )
                        Spacer(Modifier.height(8.dp))
                        Text(
                            stringResource(R.string.ui_usually_1_3_minutes_you),
                            fontSize = 14.sp,
                            color = TextSecondary,
                            textAlign = androidx.compose.ui.text.style.TextAlign.Center
                        )
                        Spacer(Modifier.height(16.dp))

                        LinearProgressIndicator(
                            modifier = Modifier
                                .fillMaxWidth(0.6f)
                                .height(4.dp),
                            color = Purple80,
                            trackColor = Purple80.copy(alpha = 0.2f)
                        )
                        Spacer(Modifier.height(8.dp))
                        Text(
                            stringResource(R.string.note_seconds_elapsed, timeElapsed),
                            fontSize = 12.sp,
                            color = TextTertiary
                        )

                        Spacer(Modifier.height(32.dp))
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            colors = CardDefaults.cardColors(containerColor = CardBackground)
                        ) {
                            Column(modifier = Modifier.padding(16.dp)) {
                                val steps = listOf(
                                    stringResource(R.string.podcast_step_script),
                                    stringResource(R.string.podcast_step_speech),
                                    stringResource(R.string.podcast_step_mix)
                                )
                                steps.forEachIndexed { i, step ->
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Box(
                                            modifier = Modifier
                                                .size(22.dp)
                                                .background(Purple80.copy(alpha = 0.15f), RoundedCornerShape(11.dp)),
                                            contentAlignment = Alignment.Center
                                        ) {
                                            Text("${i + 1}", fontSize = 12.sp, color = Purple80, fontWeight = FontWeight.Bold)
                                        }
                                        Spacer(Modifier.width(10.dp))
                                        Text(step, fontSize = 13.sp, color = TextSecondary)
                                    }
                                    if (i < steps.lastIndex) Spacer(Modifier.height(8.dp))
                                }
                            }
                        }
                    }
                }
            }
            is AIContentState.Success<*> -> {
                (state.content as? AIContentData)?.audioUrl?.let { audioUrl ->
                    Box(
                        modifier = Modifier.fillMaxSize(),
                        contentAlignment = Alignment.Center
                    ) {
                        Card(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(32.dp),
                            colors = CardDefaults.cardColors(
                                containerColor = CardBackground
                            ),
                            shape = RoundedCornerShape(24.dp)
                        ) {
                            Column(
                                modifier = Modifier.padding(32.dp),
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                // Podcast icon
                                Box(
                                    modifier = Modifier
                                        .size(120.dp)
                                        .background(Purple80.copy(alpha = 0.2f), RoundedCornerShape(60.dp)),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(
                                        Icons.Default.Podcasts,
                                        contentDescription = null,
                                        tint = Purple80,
                                        modifier = Modifier.size(64.dp)
                                    )
                                }

                                Spacer(Modifier.height(24.dp))

                                Text(
                                    note.title,
                                    fontSize = 18.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = TextPrimary,
                                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                                    maxLines = 2
                                )

                                Spacer(Modifier.height(8.dp))

                                Text(
                                    stringResource(R.string.ui_ai_generated_podcast),
                                    fontSize = 14.sp,
                                    color = TextSecondary
                                )

                                // Read Aloud (on-device system TTS) — works offline
                                // and skips streaming the cloud MP3. Only shown
                                // when the script came back with the podcast.
                                val podcastScript = (state.content as? AIContentData)?.script
                                if (!podcastScript.isNullOrBlank()) {
                                    Spacer(Modifier.height(12.dp))
                                    OutlinedButton(
                                        onClick = { showOnDeviceReadAloud = true },
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        Icon(
                                            Icons.Default.VolumeUp,
                                            contentDescription = null,
                                            modifier = Modifier.size(16.dp),
                                        )
                                        Spacer(Modifier.width(6.dp))
                                        Text(stringResource(R.string.ui_read_on_device_offline))
                                    }
                                }

                                Spacer(Modifier.height(32.dp))

                                // Progress bar
                                if (duration > 0) {
                                    Column(modifier = Modifier.fillMaxWidth()) {
                                        LinearProgressIndicator(
                                            progress = currentPosition.toFloat() / duration.toFloat(),
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .height(4.dp),
                                            color = Purple80,
                                            trackColor = Purple80.copy(alpha = 0.2f)
                                        )
                                        Spacer(Modifier.height(8.dp))
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween
                                        ) {
                                            Text(
                                                formatTime(currentPosition),
                                                fontSize = 12.sp,
                                                color = TextTertiary
                                            )
                                            Text(
                                                formatTime(duration),
                                                fontSize = 12.sp,
                                                color = TextTertiary
                                            )
                                        }
                                    }
                                    Spacer(Modifier.height(24.dp))
                                }

                                // Play/Pause button
                                FloatingActionButton(
                                    onClick = {
                                        if (isPlaying) {
                                            mediaPlayer?.pause()
                                            isPlaying = false
                                        } else {
                                            if (mediaPlayer == null) {
                                                mediaPlayer = MediaPlayer().apply {
                                                    try {
                                                        setDataSource(audioUrl)
                                                        prepareAsync()
                                                        setOnPreparedListener {
                                                            duration = it.duration
                                                            start()
                                                            isPlaying = true
                                                        }
                                                        setOnErrorListener { mp, what, extra ->
                                                            android.util.Log.e("PodcastTab", "MediaPlayer error: what=$what, extra=$extra")
                                                            // Show error to user
                                                            isPlaying = false
                                                            true
                                                        }
                                                        setOnCompletionListener {
                                                            isPlaying = false
                                                            currentPosition = 0
                                                        }
                                                    } catch (e: Exception) {
                                                        android.util.Log.e("PodcastTab", "Error playing audio", e)
                                                    }
                                                }
                                            } else {
                                                mediaPlayer?.start()
                                                isPlaying = true
                                            }
                                        }
                                    },
                                    containerColor = Purple80,
                                    contentColor = DarkBackground,
                                    modifier = Modifier.size(72.dp)
                                ) {
                                    Icon(
                                        if (isPlaying) Icons.Default.Pause else Icons.Default.PlayArrow,
                                        contentDescription = if (isPlaying) stringResource(R.string.pause) else stringResource(R.string.generate),
                                        modifier = Modifier.size(40.dp)
                                    )
                                }

                                Spacer(Modifier.height(24.dp))

                                // Status text
                                Text(
                                    stringResource(if (isPlaying) R.string.podcast_now_playing else R.string.podcast_ready_to_play),
                                    fontSize = 14.sp,
                                    color = if (isPlaying) Purple80 else TextSecondary,
                                    fontWeight = if (isPlaying) FontWeight.Medium else FontWeight.Normal
                                )

                                Spacer(Modifier.height(20.dp))

                                // Regenerate button
                                OutlinedButton(
                                    onClick = { aiViewModel.resetState("podcast") },
                                    shape = RoundedCornerShape(20.dp),
                                    border = androidx.compose.foundation.BorderStroke(1.dp, Purple80.copy(alpha = 0.4f))
                                ) {
                                    Icon(
                                        Icons.Default.Refresh,
                                        contentDescription = null,
                                        tint = Purple80,
                                        modifier = Modifier.size(16.dp)
                                    )
                                    Spacer(Modifier.width(6.dp))
                                    Text(stringResource(R.string.regenerate), color = Purple80, fontSize = 14.sp)
                                }
                            }
                        }
                    }
                } ?: run {
                    // No audio — reset to Idle so user can try again with options
                    LaunchedEffect(Unit) {
                        aiViewModel.resetState("podcast")
                    }
                }
            }
            is AIContentState.Error -> {
                Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier.padding(32.dp)
                    ) {
                        Icon(
                            Icons.Default.ErrorOutline,
                            contentDescription = null,
                            modifier = Modifier.size(56.dp),
                            tint = AccentRed
                        )
                        Spacer(Modifier.height(16.dp))
                        Text(
                            stringResource(R.string.ui_generation_failed),
                            fontSize = 18.sp,
                            fontWeight = FontWeight.Medium,
                            color = TextPrimary
                        )
                        Spacer(Modifier.height(8.dp))
                        Text(
                            state.message,
                            fontSize = 13.sp,
                            color = TextSecondary,
                            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                            lineHeight = 18.sp
                        )
                        Spacer(Modifier.height(24.dp))
                        Button(
                            onClick = { aiViewModel.resetState("podcast") },
                            colors = ButtonDefaults.buttonColors(containerColor = Purple80),
                            shape = RoundedCornerShape(20.dp)
                        ) {
                            Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(stringResource(R.string.try_again))
                        }
                    }
                }
            }
        }
    }

    if (showOnDeviceReadAloud) {
        val script = (podcastState as? AIContentState.Success<*>)?.let {
            (it.content as? AIContentData)?.script
        } ?: ""
        com.kreativekoala.scribeai.tts.ReadAloudSheet(
            text = script,
            onDismiss = { showOnDeviceReadAloud = false }
        )
    }
}

// Helper function to format time
private fun formatTime(milliseconds: Int): String {
    val seconds = milliseconds / 1000
    val minutes = seconds / 60
    val remainingSeconds = seconds % 60
    return String.format("%d:%02d", minutes, remainingSeconds)
}

@Composable
fun QuizTab(note: Note, aiViewModel: AIViewModel, authToken: String?, preferredLanguage: String) {
    val quizState by aiViewModel.quizState.collectAsState()

    // Quiz interaction state
    var currentQuestionIndex by remember { mutableStateOf(0) }
    var selectedAnswer by remember { mutableStateOf<Int?>(null) }
    var showExplanation by remember { mutableStateOf(false) }
    var score by remember { mutableStateOf(0) }
    var quizCompleted by remember { mutableStateOf(false) }

    // Start again only for a quiz this tab has not shown yet. A refused regenerate puts the same quiz back
    // (afterFailedGeneration), and the answers given so far must stay.
    var shownQuiz by remember { mutableStateOf<Any?>(null) }
    LaunchedEffect(quizState) {
        newResult(shownQuiz, quizState)?.let { quiz ->
            shownQuiz = quiz
            currentQuestionIndex = 0
            selectedAnswer = null
            showExplanation = false
            score = 0
            quizCompleted = false
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp)
    ) {
        when (val state = quizState) {
            is AIContentState.Idle -> {
                GenerateContentPrompt(
                    icon = Icons.Default.Quiz,
                    title = stringResource(R.string.generate_quiz),
                    description = stringResource(R.string.generate_quiz_description),
                    onGenerate = {
                        if (authToken != null) {
                            aiViewModel.generateQuiz(authToken, note.id, language = preferredLanguage)
                        }
                    }
                )
            }
            is AIContentState.Loading -> {
                LoadingContent(stringResource(R.string.generating_quiz))
            }
            is AIContentState.Success<*> -> {
                val questions = (state.content as? AIContentData)?.questions?.quizQuestions
                    ?.filter { it.question.isNotBlank() && it.options.isNotEmpty() }

                if (questions.isNullOrEmpty()) {
                    Box(
                        modifier = Modifier.fillMaxSize(),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(stringResource(R.string.generate_quiz_description), color = TextSecondary)
                    }
                } else if (quizCompleted) {
                    // Show results
                    QuizResultsView(
                        score = score,
                        total = questions.size,
                        onRestart = {
                            currentQuestionIndex = 0
                            selectedAnswer = null
                            showExplanation = false
                            score = 0
                            quizCompleted = false
                        },
                        onGenerateNew = {
                            if (authToken != null) {
                                aiViewModel.generateQuiz(authToken, note.id, language = preferredLanguage)
                            }
                        }
                    )
                } else {
                    // Show current question with header
                    Column(modifier = Modifier.fillMaxSize()) {
                        // Header with generate more button
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(bottom = 8.dp),
                            horizontalArrangement = Arrangement.End,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            TextButton(
                                onClick = {
                                    if (authToken != null) {
                                        aiViewModel.generateQuiz(authToken, note.id, language = preferredLanguage)
                                    }
                                }
                            ) {
                                Icon(
                                    Icons.Default.AutoAwesome,
                                    contentDescription = null,
                                    tint = Purple80,
                                    modifier = Modifier.size(18.dp)
                                )
                                Spacer(Modifier.width(4.dp))
                                Text(stringResource(R.string.generate), color = Purple80, fontSize = 14.sp)
                            }
                        }

                        val currentQuestion = questions[currentQuestionIndex]

                        InteractiveQuizQuestion(
                            question = currentQuestion,
                            questionNumber = currentQuestionIndex + 1,
                            totalQuestions = questions.size,
                            selectedAnswer = selectedAnswer,
                            showExplanation = showExplanation,
                            onAnswerSelected = { index ->
                                if (!showExplanation) {
                                    selectedAnswer = index
                                }
                            },
                            onCheckAnswer = {
                                showExplanation = true
                            },
                            onNext = {
                                // Check if answer was correct
                                if (selectedAnswer != null) {
                                    val correctIndex = getCorrectAnswerIndex(currentQuestion.correctAnswer, currentQuestion.options)
                                    if (selectedAnswer == correctIndex) {
                                        score++
                                    }
                                }

                                // Move to next question or complete
                                if (currentQuestionIndex < questions.size - 1) {
                                    currentQuestionIndex++
                                    selectedAnswer = null
                                    showExplanation = false
                                } else {
                                    quizCompleted = true
                                }
                            }
                        )
                    }
                }
            }
            is AIContentState.Error -> {
                ErrorContent(state.message, dailyLimit = state.dailyLimit, onDismiss = { aiViewModel.resetState("quiz") }) {
                    if (authToken != null) {
                        aiViewModel.generateQuiz(authToken, note.id, language = preferredLanguage)
                    }
                }
            }
        }
    }
}

/**
 * Parse the correct answer from various formats (e.g., "A", "A)", "0", etc.)
 */
private fun getCorrectAnswerIndex(correctAnswer: String, options: List<String>): Int {
    val trimmed = correctAnswer.trim().uppercase()

    // Try letter format: A, B, C, D
    return when {
        trimmed.startsWith("A") -> 0
        trimmed.startsWith("B") -> 1
        trimmed.startsWith("C") -> 2
        trimmed.startsWith("D") -> 3
        // Try numeric format
        trimmed.toIntOrNull()?.let { it in 0..3 } == true -> trimmed.toInt()
        // Try to find matching option text
        else -> options.indexOfFirst {
            it.contains(correctAnswer, ignoreCase = true)
        }.takeIf { it >= 0 } ?: 0
    }
}

@Composable
fun InteractiveQuizQuestion(
    question: com.kreativekoala.scribeai.data.models.QuizQuestion,
    questionNumber: Int,
    totalQuestions: Int,
    selectedAnswer: Int?,
    showExplanation: Boolean,
    onAnswerSelected: (Int) -> Unit,
    onCheckAnswer: () -> Unit,
    onNext: () -> Unit
) {
    val correctIndex = getCorrectAnswerIndex(question.correctAnswer, question.options)

    Column(modifier = Modifier.fillMaxSize()) {
        // Progress header
        Column(modifier = Modifier.padding(bottom = 16.dp)) {
            Text(
                stringResource(R.string.question_count_format, questionNumber, totalQuestions),
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
                color = TextSecondary
            )
            Spacer(Modifier.height(8.dp))

            // Progress bar
            LinearProgressIndicator(
                progress = { questionNumber.toFloat() / totalQuestions.toFloat() },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(4.dp),
                color = Purple80,
                trackColor = DarkSurfaceVariant
            )
        }

        // Scrollable content
        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
        ) {
            // Question text
            Text(
                question.question,
                fontSize = 20.sp,
                fontWeight = FontWeight.SemiBold,
                color = TextPrimary,
                modifier = Modifier.padding(bottom = 24.dp)
            )

            // Answer options
            question.options.forEachIndexed { index, optionText ->
                QuizOptionButton(
                    text = optionText,
                    index = index,
                    isSelected = selectedAnswer == index,
                    isCorrect = if (showExplanation) index == correctIndex else null,
                    isUserAnswer = showExplanation && selectedAnswer == index,
                    onClick = { onAnswerSelected(index) },
                    enabled = !showExplanation
                )
                Spacer(Modifier.height(12.dp))
            }

            // Explanation
            if (showExplanation && question.explanation.isNotBlank()) {
                Spacer(Modifier.height(16.dp))
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(containerColor = CardBackground),
                    shape = RoundedCornerShape(20.dp)
                ) {
                    Column(modifier = Modifier.padding(16.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                Icons.Default.Lightbulb,
                                contentDescription = null,
                                tint = Purple80,
                                modifier = Modifier.size(20.dp)
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(
                                stringResource(R.string.ui_explanation),
                                fontSize = 16.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = TextPrimary
                            )
                        }
                        Spacer(Modifier.height(8.dp))
                        Text(
                            question.explanation,
                            fontSize = 14.sp,
                            color = TextSecondary,
                            lineHeight = 20.sp
                        )
                    }
                }
            }

            Spacer(Modifier.height(100.dp)) // Space for button
        }

        // Action button
        if (!showExplanation && selectedAnswer != null) {
            Button(
                onClick = onCheckAnswer,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(56.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Purple80),
                shape = RoundedCornerShape(20.dp)
            ) {
                Text(
                    stringResource(R.string.check_answer),
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }
        } else if (showExplanation) {
            Button(
                onClick = onNext,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(56.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Purple80),
                shape = RoundedCornerShape(20.dp)
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        if (questionNumber < totalQuestions) stringResource(R.string.next_question) else stringResource(R.string.quiz_complete),
                        fontSize = 16.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    Spacer(Modifier.width(8.dp))
                    Icon(Icons.AutoMirrored.Filled.ArrowForward, contentDescription = null)
                }
            }
        }
    }
}

@Composable
fun QuizOptionButton(
    text: String,
    index: Int,
    isSelected: Boolean,
    isCorrect: Boolean?,
    isUserAnswer: Boolean,
    onClick: () -> Unit,
    enabled: Boolean
) {
    val optionLabels = listOf("A", "B", "C", "D")

    val backgroundColor = when {
        isCorrect == true -> AccentGreen.copy(alpha = 0.2f)
        isUserAnswer && isCorrect == false -> AccentRed.copy(alpha = 0.2f)
        isSelected -> Purple80.copy(alpha = 0.2f)
        else -> CardBackground
    }

    val borderColor = when {
        isCorrect == true -> AccentGreen
        isUserAnswer && isCorrect == false -> AccentRed
        isSelected -> Purple80
        else -> DarkSurfaceVariant
    }

    Card(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = backgroundColor),
        shape = RoundedCornerShape(20.dp),
        border = androidx.compose.foundation.BorderStroke(2.dp, borderColor)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            // Option label (A, B, C, D)
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .background(DarkSurfaceVariant, RoundedCornerShape(8.dp)),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    optionLabels.getOrElse(index) { "${index + 1}" },
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = TextSecondary
                )
            }

            Spacer(Modifier.width(12.dp))

            // Option text
            Text(
                text,
                fontSize = 15.sp,
                color = TextPrimary,
                modifier = Modifier.weight(1f)
            )

            // Result icon
            if (isCorrect != null) {
                Icon(
                    imageVector = if (isCorrect) Icons.Default.CheckCircle else if (isUserAnswer) Icons.Default.Cancel else Icons.Default.RadioButtonUnchecked,
                    contentDescription = null,
                    tint = if (isCorrect) AccentGreen else if (isUserAnswer) AccentRed else DarkSurfaceVariant,
                    modifier = Modifier.size(24.dp)
                )
            }
        }
    }
}

@Composable
fun QuizResultsView(
    score: Int,
    total: Int,
    onRestart: () -> Unit,
    onGenerateNew: () -> Unit = {}
) {
    val percentage = if (total > 0) (score * 100) / total else 0

    val message = when {
        percentage >= 90 -> stringResource(R.string.quiz_result_outstanding)
        percentage >= 70 -> stringResource(R.string.quiz_result_great)
        percentage >= 50 -> stringResource(R.string.quiz_result_good)
        else -> stringResource(R.string.quiz_result_practice)
    }

    Column(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Text(
            message,
            fontSize = 28.sp,
            fontWeight = FontWeight.Bold,
            color = TextPrimary
        )

        Spacer(Modifier.height(32.dp))

        // Circular progress indicator
        Box(
            modifier = Modifier.size(150.dp),
            contentAlignment = Alignment.Center
        ) {
            CircularProgressIndicator(
                progress = { 1f },
                modifier = Modifier.fillMaxSize(),
                color = DarkSurfaceVariant,
                strokeWidth = 12.dp
            )
            CircularProgressIndicator(
                progress = { percentage / 100f },
                modifier = Modifier.fillMaxSize(),
                color = Purple80,
                strokeWidth = 12.dp
            )
            Text(
                "$percentage%",
                fontSize = 40.sp,
                fontWeight = FontWeight.Bold,
                color = TextPrimary
            )
        }

        Spacer(Modifier.height(16.dp))

        Text(
            stringResource(R.string.quiz_score_format, score, total),
            fontSize = 18.sp,
            color = TextSecondary
        )

        Spacer(Modifier.height(48.dp))

        // Restart same quiz
        Button(
            onClick = onRestart,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 32.dp)
                .height(56.dp),
            colors = ButtonDefaults.buttonColors(containerColor = Purple80),
            shape = RoundedCornerShape(20.dp)
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Default.Refresh, contentDescription = null)
                Spacer(Modifier.width(8.dp))
                Text(
                    stringResource(R.string.try_again),
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }
        }

        Spacer(Modifier.height(16.dp))

        // Generate new quiz
        OutlinedButton(
            onClick = onGenerateNew,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 32.dp)
                .height(56.dp),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = Purple80),
            border = androidx.compose.foundation.BorderStroke(2.dp, Purple80),
            shape = RoundedCornerShape(20.dp)
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Default.AutoAwesome, contentDescription = null)
                Spacer(Modifier.width(8.dp))
                Text(
                    stringResource(R.string.new_quiz),
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }
        }
    }
}

@Composable
fun FlashcardsTab(
    note: Note,
    aiViewModel: AIViewModel,
    authToken: String?,
    preferredLanguage: String
) {
    val flashcardsState by aiViewModel.flashcardsState.collectAsState()
    var timeElapsed by remember { mutableStateOf(0) }
    var selectedCount by remember { mutableStateOf(20) }
    var showCustomInstructions by remember { mutableStateOf(false) }
    var customInstructions by remember { mutableStateOf("") }

    // Flashcard count options (default 20 per iOS)
    val countOptions = listOf(5, 10, 15, 20, 25, 30)

    LaunchedEffect(flashcardsState) {
        if (flashcardsState is AIContentState.Loading) {
            while (true) {
                delay(1000)
                timeElapsed++
            }
        } else {
            timeElapsed = 0
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp)
    ) {
        when (val state = flashcardsState) {
            is AIContentState.Idle -> {
                Column(
                    modifier = Modifier.fillMaxSize(),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Icon(
                        Icons.Default.Style,
                        contentDescription = null,
                        modifier = Modifier.size(64.dp),
                        tint = Purple80
                    )
                    Spacer(Modifier.height(24.dp))
                    Text(
                        stringResource(R.string.generate_flashcards),
                        fontSize = 20.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = TextPrimary
                    )
                    Spacer(Modifier.height(8.dp))
                    Text(
                        stringResource(R.string.generate_flashcards_description),
                        fontSize = 14.sp,
                        color = TextSecondary
                    )

                    Spacer(Modifier.height(24.dp))

                    // Count selector
                    Text(
                        stringResource(R.string.ui_number_of_flashcards),
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Medium,
                        color = TextPrimary
                    )
                    Spacer(Modifier.height(12.dp))
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        countOptions.forEach { count ->
                            FilterChip(
                                selected = selectedCount == count,
                                onClick = { selectedCount = count },
                                label = { Text("$count") },
                                colors = FilterChipDefaults.filterChipColors(
                                    selectedContainerColor = Purple80,
                                    selectedLabelColor = DarkBackground
                                )
                            ,
                            shape = CircleShape
                            )
                        }
                    }

                    Spacer(Modifier.height(16.dp))

                    // Custom instructions (expandable)
                    TextButton(
                        onClick = { showCustomInstructions = !showCustomInstructions },
                        contentPadding = PaddingValues(0.dp)
                    ) {
                        Icon(
                            if (showCustomInstructions) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                            contentDescription = null,
                            tint = Purple80,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(Modifier.width(4.dp))
                        Text(
                            stringResource(R.string.ui_custom_instructions_optional),
                            fontSize = 13.sp,
                            color = Purple80
                        )
                    }

                    AnimatedVisibility(visible = showCustomInstructions, enter = expandVertically(), exit = shrinkVertically()) {
                        OutlinedTextField(
                            value = customInstructions,
                            onValueChange = { customInstructions = it },
                            modifier = Modifier.fillMaxWidth(),
                            placeholder = { Text(stringResource(R.string.ui_e_g_focus_on_definitions), color = TextTertiary, fontSize = 13.sp) },
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = Purple80,
                                unfocusedBorderColor = DarkSurfaceVariant,
                                focusedTextColor = TextPrimary,
                                unfocusedTextColor = TextPrimary,
                                cursorColor = Purple80
                            ),
                            minLines = 2,
                            maxLines = 4,
                            shape = RoundedCornerShape(20.dp)
                        )
                    }

                    Spacer(Modifier.height(24.dp))

                    Button(
                        onClick = {
                            if (authToken != null) {
                                aiViewModel.generateFlashcards(
                                    authToken,
                                    note.id,
                                    numCards = selectedCount,
                                    language = preferredLanguage
                                )
                            }
                        },
                        modifier = Modifier
                            .fillMaxWidth(0.8f)
                            .height(48.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Purple80),
                        shape = RoundedCornerShape(20.dp)
                    ) {
                        Icon(Icons.Default.AutoAwesome, contentDescription = null, modifier = Modifier.size(20.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(stringResource(R.string.generate_flashcards), fontSize = 16.sp)
                    }
                }
            }
            is AIContentState.Loading -> {
                Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        CircularProgressIndicator(color = Purple80, modifier = Modifier.size(64.dp))
                        Spacer(Modifier.height(24.dp))
                        Text(stringResource(R.string.generating_flashcards), fontSize = 18.sp, color = TextPrimary)
                        Spacer(Modifier.height(8.dp))
                        Text(stringResource(R.string.ui_this_may_take_20_40), fontSize = 14.sp, color = TextSecondary)
                        Spacer(Modifier.height(16.dp))
                        Text(stringResource(R.string.note_seconds_elapsed, timeElapsed), fontSize = 12.sp, color = TextTertiary)
                    }
                }
            }
            is AIContentState.Success<*> -> {
                val flashcards = (state.content as? AIContentData)?.flashcards
                if (flashcards.isNullOrEmpty()) {
                    Box(
                        modifier = Modifier.fillMaxSize(),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(stringResource(R.string.generate_flashcards_description), color = TextSecondary)
                    }
                } else {
                    Column(modifier = Modifier.fillMaxSize()) {
                        // Header with generate more button
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(bottom = 16.dp),
                            horizontalArrangement = Arrangement.End,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            TextButton(
                                onClick = {
                                    if (authToken != null) {
                                        aiViewModel.generateFlashcards(authToken, note.id, language = preferredLanguage)
                                    }
                                }
                            ) {
                                Icon(
                                    Icons.Default.AutoAwesome,
                                    contentDescription = null,
                                    tint = Purple80,
                                    modifier = Modifier.size(18.dp)
                                )
                                Spacer(Modifier.width(4.dp))
                                Text(stringResource(R.string.generate), color = Purple80, fontSize = 14.sp)
                            }
                        }

                        // Scrollable flashcards
                        Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                            flashcards.forEachIndexed { index, card ->
                                FlashcardItem(index + 1, flashcards.size, card.front, card.back)
                                Spacer(Modifier.height(12.dp))
                            }
                        }
                    }
                }
            }
            is AIContentState.Error -> {
                ErrorContent(state.message, dailyLimit = state.dailyLimit, onDismiss = { aiViewModel.resetState("flashcards") }) {
                    if (authToken != null) {
                        aiViewModel.generateFlashcards(authToken, note.id, language = preferredLanguage)
                    }
                }
            }
        }
    }
}


@Composable
fun GenerateContentPrompt(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    description: String,
    onGenerate: () -> Unit
) {
    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.padding(32.dp)
        ) {
            Icon(
                icon,
                contentDescription = null,
                modifier = Modifier.size(64.dp),
                tint = Purple80
            )
            Spacer(Modifier.height(24.dp))
            Text(
                title,
                fontSize = 20.sp,
                fontWeight = FontWeight.SemiBold,
                color = TextPrimary
            )
            Spacer(Modifier.height(8.dp))
            Text(
                description,
                fontSize = 14.sp,
                color = TextSecondary,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center
            )
            Spacer(Modifier.height(32.dp))
            Button(
                onClick = onGenerate,
                colors = ButtonDefaults.buttonColors(
                    containerColor = Purple80
                ),
                shape = RoundedCornerShape(20.dp),
                modifier = Modifier.height(48.dp)
            ) {
                Icon(Icons.Default.AutoAwesome, contentDescription = null)
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.generate), fontSize = 16.sp)
            }
        }
    }
}

@Composable
fun LoadingContent(message: String) {
    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.Center
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            CircularProgressIndicator(color = Purple80)
            Spacer(Modifier.height(16.dp))
            Text(message, color = TextSecondary)
        }
    }
}

/**
 * A failed generation. A daily limit ([dailyLimit]) is not a failure: its message is shown plainly with OK ([onDismiss],
 * back to the tab's start), without the red icon and without Retry, which cannot work until the limit resets.
 */
@Composable
fun ErrorContent(message: String, dailyLimit: Boolean = false, onDismiss: () -> Unit = {}, onRetry: () -> Unit) {
    if (dailyLimit) {
        com.kreativekoala.scribeai.ui.components.DailyLimitNotice(
            message = message,
            actionLabel = stringResource(R.string.ok),
            onAction = onDismiss
        )
        return
    }
    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.Center
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(
                Icons.Default.Error,
                contentDescription = null,
                modifier = Modifier.size(48.dp),
                tint = AccentRed
            )
            Spacer(Modifier.height(16.dp))
            Text(message, color = TextSecondary)
            Spacer(Modifier.height(16.dp))
            Button(onClick = onRetry) {
                Text(stringResource(R.string.retry))
            }
        }
    }
}

// Duration option card for podcast
@Composable
private fun DurationOptionCard(
    option: DurationOption,
    isSelected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Card(
        onClick = onClick,
        modifier = modifier,
        colors = CardDefaults.cardColors(
            containerColor = if (isSelected) Purple80.copy(alpha = 0.15f) else CardBackground
        ),
        shape = RoundedCornerShape(20.dp),
        border = if (isSelected) androidx.compose.foundation.BorderStroke(2.dp, Purple80) else null
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(
                option.label,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (isSelected) Purple80 else TextPrimary
            )
            Spacer(Modifier.height(4.dp))
            Text(
                option.description,
                fontSize = 12.sp,
                color = TextSecondary
            )
        }
    }
}

// Voice option card for podcast
@Composable
private fun VoiceOptionCard(
    voice: PodcastVoice,
    isSelected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Card(
        onClick = onClick,
        modifier = modifier,
        colors = CardDefaults.cardColors(
            containerColor = if (isSelected) Purple80.copy(alpha = 0.15f) else CardBackground
        ),
        shape = RoundedCornerShape(20.dp),
        border = if (isSelected) androidx.compose.foundation.BorderStroke(2.dp, Purple80) else null
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                voice.icon,
                contentDescription = null,
                tint = if (isSelected) Purple80 else TextSecondary,
                modifier = Modifier.size(20.dp)
            )
            Spacer(Modifier.width(8.dp))
            Text(
                voice.displayName,
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (isSelected) Purple80 else TextPrimary
            )
        }
    }
}

@Composable
fun FlashcardItem(number: Int, total: Int, front: String, back: String) {
    var flipped by remember { mutableStateOf(false) }

    // All cards are in one scrolling list, so each card says which one it is.
    Text(
        stringResource(R.string.flashcard_count_format, number, total),
        fontSize = 14.sp,
        color = TextSecondary,
        modifier = Modifier.padding(bottom = 8.dp)
    )
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .height(200.dp),
        colors = CardDefaults.cardColors(
            containerColor = if (flipped) Purple80.copy(alpha = 0.2f) else CardBackground
        ),
        shape = RoundedCornerShape(20.dp),
        onClick = { flipped = !flipped }
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(16.dp),
            contentAlignment = Alignment.Center
        ) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    stringResource(R.string.tap_to_flip),
                    fontSize = 12.sp,
                    color = if (flipped) Purple80 else TextTertiary
                )
                Spacer(Modifier.height(16.dp))
                Text(
                    if (flipped) back else front,
                    fontSize = 16.sp,
                    color = TextPrimary,
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center
                )
            }
        }
    }
}

// ============================================================
// MIND MAP TAB
// ============================================================

@Composable
fun MindMapTab(
    note: Note,
    aiViewModel: AIViewModel,
    authToken: String?,
    preferredLanguage: String
) {
    val mindMapState by aiViewModel.mindMapState.collectAsState()
    var includeExploration by remember { mutableStateOf(true) }
    var expandedNodes by remember { mutableStateOf(setOf<String>()) }

    // Load existing mind map on open
    LaunchedEffect(note.id) {
        if (authToken != null && mindMapState is AIContentState.Idle) {
            aiViewModel.loadMindMap(authToken, note.id)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp)
    ) {
        when (val state = mindMapState) {
            is AIContentState.Loading -> {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        CircularProgressIndicator(color = Purple80, modifier = Modifier.size(48.dp))
                        Spacer(Modifier.height(16.dp))
                        Text(stringResource(R.string.ui_creating_your_mind_map), fontSize = 16.sp, color = TextSecondary)
                        Spacer(Modifier.height(8.dp))
                        Text(stringResource(R.string.ui_analyzing_content_and_building_connections), fontSize = 13.sp, color = TextTertiary)
                    }
                }
            }

            is AIContentState.Success<*> -> {
                val data = state.content as? com.kreativekoala.scribeai.data.models.MindMapData
                val nodes = data?.nodes
                if (data != null && !nodes.isNullOrEmpty()) {
                    // Mind Map Display
                    LazyColumn(modifier = Modifier.fillMaxSize()) {
                        item {
                            // Header
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    data.title ?: stringResource(R.string.tab_mind_map),
                                    fontSize = 18.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = TextPrimary,
                                    modifier = Modifier.weight(1f)
                                )
                                TextButton(
                                    onClick = {
                                        if (authToken != null) {
                                            aiViewModel.generateMindMap(authToken, note.id, includeExploration, preferredLanguage)
                                        }
                                    }
                                ) {
                                    Icon(Icons.Default.Refresh, contentDescription = null, tint = Purple80, modifier = Modifier.size(14.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text(stringResource(R.string.regenerate), fontSize = 13.sp, fontWeight = FontWeight.Medium, color = Purple80)
                                }
                            }
                        }

                        // Main branch nodes (level 0, non-exploratory)
                        val mainBranches = nodes.filter { it.level == 0 && !it.isExploratory }
                        items(mainBranches) { branch ->
                            val children = nodes.filter { it.parentId == branch.id && !it.isExploratory }
                            val isExpanded = expandedNodes.contains(branch.id)
                            MindMapBranchCard(
                                branch = branch,
                                children = children,
                                isExpanded = isExpanded,
                                onToggle = {
                                    expandedNodes = if (isExpanded) {
                                        expandedNodes - branch.id
                                    } else {
                                        expandedNodes + branch.id
                                    }
                                }
                            )
                            Spacer(Modifier.height(8.dp))
                        }

                        // Exploratory nodes section
                        val exploratoryNodes = nodes.filter { it.isExploratory }
                        if (exploratoryNodes.isNotEmpty()) {
                            item {
                                Spacer(Modifier.height(16.dp))
                                Text(
                                    stringResource(R.string.ui_explore_further),
                                    fontSize = 16.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = Purple80,
                                    modifier = Modifier.padding(bottom = 8.dp)
                                )
                            }
                            items(exploratoryNodes) { node ->
                                ExploratoryNodeCard(node = node)
                                Spacer(Modifier.height(8.dp))
                            }
                        }

                        item { Spacer(Modifier.height(32.dp)) }
                    }
                } else {
                    MindMapGeneratePrompt(
                        includeExploration = includeExploration,
                        onIncludeExplorationChange = { includeExploration = it },
                        errorMessage = null,
                        onGenerate = {
                            if (authToken != null) {
                                aiViewModel.generateMindMap(authToken, note.id, includeExploration, preferredLanguage)
                            }
                        }
                    )
                }
            }

            is AIContentState.Error -> {
                MindMapGeneratePrompt(
                    includeExploration = includeExploration,
                    onIncludeExplorationChange = { includeExploration = it },
                    errorMessage = state.message,
                    errorIsDailyLimit = state.dailyLimit,
                    onGenerate = {
                        if (authToken != null) {
                            aiViewModel.generateMindMap(authToken, note.id, includeExploration, preferredLanguage)
                        }
                    }
                )
            }

            else -> {
                MindMapGeneratePrompt(
                    includeExploration = includeExploration,
                    onIncludeExplorationChange = { includeExploration = it },
                    errorMessage = null,
                    onGenerate = {
                        if (authToken != null) {
                            aiViewModel.generateMindMap(authToken, note.id, includeExploration, preferredLanguage)
                        }
                    }
                )
            }
        }
    }
}

@Composable
private fun MindMapGeneratePrompt(
    includeExploration: Boolean,
    onIncludeExplorationChange: (Boolean) -> Unit,
    errorMessage: String?,
    errorIsDailyLimit: Boolean = false,
    onGenerate: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState()),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Spacer(Modifier.height(40.dp))

        // Icon
        Box(
            modifier = Modifier
                .size(100.dp)
                .background(Purple80.copy(alpha = 0.2f), androidx.compose.foundation.shape.CircleShape),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                Icons.Default.AccountTree,
                contentDescription = null,
                tint = Purple80,
                modifier = Modifier.size(50.dp)
            )
        }

        Spacer(Modifier.height(16.dp))
        Text(stringResource(R.string.ui_generate_mind_map), fontSize = 22.sp, fontWeight = FontWeight.Bold, color = TextPrimary)
        Spacer(Modifier.height(8.dp))
        Text(
            stringResource(R.string.ui_visualize_concepts_and_their_connections),
            fontSize = 14.sp,
            color = TextSecondary,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )

        Spacer(Modifier.height(24.dp))

        // Options card
        Card(
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(containerColor = CardBackground),
            shape = RoundedCornerShape(20.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(16.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(stringResource(R.string.ui_include_exploration), fontSize = 15.sp, fontWeight = FontWeight.Medium, color = TextPrimary)
                    Text(stringResource(R.string.ui_add_suggested_topics_to_deepen), fontSize = 12.sp, color = TextSecondary)
                }
                Switch(
                    checked = includeExploration,
                    onCheckedChange = onIncludeExplorationChange,
                    colors = SwitchDefaults.colors(checkedThumbColor = Color.White, checkedTrackColor = Purple80)
                )
            }
        }

        Spacer(Modifier.height(16.dp))

        // Feature list
        listOf(
            stringResource(R.string.mindmap_feature_hierarchy),
            stringResource(R.string.mindmap_feature_expand),
            stringResource(R.string.mindmap_feature_topics),
            stringResource(R.string.mindmap_feature_colors)
        ).forEach { feature ->
            Row(
                modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(Icons.Default.CheckCircle, contentDescription = null, tint = Purple80, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(8.dp))
                Text(feature, fontSize = 14.sp, color = TextSecondary)
            }
        }

        if (errorMessage != null) {
            Spacer(Modifier.height(12.dp))
            Text(
                errorMessage,
                fontSize = 13.sp,
                // A daily limit is not an error: no red.
                color = if (errorIsDailyLimit) TextSecondary else AccentRed,
                modifier = Modifier
                    .fillMaxWidth()
                    .background((if (errorIsDailyLimit) TextSecondary else AccentRed).copy(alpha = 0.1f), RoundedCornerShape(8.dp))
                    .padding(12.dp)
            )
        }

        Spacer(Modifier.height(24.dp))

        Button(
            onClick = onGenerate,
            modifier = Modifier.fillMaxWidth().height(56.dp),
            colors = ButtonDefaults.buttonColors(containerColor = Purple80),
            shape = RoundedCornerShape(28.dp)
        ) {
            Icon(Icons.Default.AutoAwesome, contentDescription = null, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.ui_generate_mind_map), fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
        }

        Spacer(Modifier.height(32.dp))
    }
}

@Composable
private fun MindMapBranchCard(
    branch: com.kreativekoala.scribeai.data.models.MindMapNode,
    children: List<com.kreativekoala.scribeai.data.models.MindMapNode>,
    isExpanded: Boolean,
    onToggle: () -> Unit
) {
    val branchColors = listOf(Purple80, Color(0xFF3B82F6), Color(0xFF10B981), Color(0xFFEF4444), Color(0xFFF59E0B))
    val colorIndex = branch.id.hashCode().and(0x7FFFFFFF) % branchColors.size
    val branchColor = branchColors[colorIndex]

    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = CardBackground),
        shape = RoundedCornerShape(20.dp),
        border = androidx.compose.foundation.BorderStroke(2.dp, branchColor.copy(alpha = 0.6f))
    ) {
        Column {
            // Branch header
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(onClick = onToggle)
                    .padding(14.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .background(branchColor, androidx.compose.foundation.shape.CircleShape)
                )
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(branch.label, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = TextPrimary)
                    if (branch.content.isNotBlank()) {
                        Text(branch.content, fontSize = 12.sp, color = TextSecondary, maxLines = 2)
                    }
                }
                if (children.isNotEmpty()) {
                    Icon(
                        if (isExpanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                        contentDescription = null,
                        tint = TextSecondary,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }

            // Children nodes
            AnimatedVisibility(visible = isExpanded && children.isNotEmpty(), enter = expandVertically(), exit = shrinkVertically()) {
                Column(modifier = Modifier.padding(start = 24.dp, end = 12.dp, bottom = 12.dp)) {
                    children.forEach { child ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 6.dp),
                            verticalAlignment = Alignment.Top
                        ) {
                            Box(
                                modifier = Modifier.padding(top = 6.dp).size(6.dp).background(branchColor.copy(alpha = 0.5f), androidx.compose.foundation.shape.CircleShape)
                            )
                            Spacer(Modifier.width(8.dp))
                            Column {
                                Text(child.label, fontSize = 14.sp, fontWeight = FontWeight.Medium, color = TextPrimary)
                                if (child.content.isNotBlank()) {
                                    Text(child.content, fontSize = 12.sp, color = TextSecondary)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ExploratoryNodeCard(node: com.kreativekoala.scribeai.data.models.MindMapNode) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = Purple80.copy(alpha = 0.08f)),
        shape = RoundedCornerShape(20.dp),
        border = androidx.compose.foundation.BorderStroke(1.dp, Purple80.copy(alpha = 0.3f))
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(Icons.Default.Lightbulb, contentDescription = null, tint = Purple80, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(node.label, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = Purple80)
                if (node.content.isNotBlank()) {
                    Text(node.content, fontSize = 12.sp, color = TextSecondary)
                }
            }
            Icon(Icons.AutoMirrored.Filled.ArrowForward, contentDescription = null, tint = Purple80.copy(alpha = 0.5f), modifier = Modifier.size(16.dp))
        }
    }
}