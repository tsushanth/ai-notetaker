package com.kreativekoala.scribeai.ui.screens

import androidx.compose.material.icons.automirrored.filled.Logout
import com.kreativekoala.scribeai.utils.AiLanguage
import android.util.Log
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.unit.sp
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.data.api.RetrofitClient
import com.kreativekoala.scribeai.data.models.DeletionReason
import com.kreativekoala.scribeai.data.models.Note
import com.kreativekoala.scribeai.data.models.UserStats
import com.kreativekoala.scribeai.data.models.notesCountLine
import com.kreativekoala.scribeai.data.repository.AccountRepository
import com.kreativekoala.scribeai.ui.components.DeleteAccountRetentionDialog
import com.kreativekoala.scribeai.ui.components.SignOutRetentionDialog
import com.kreativekoala.scribeai.ui.components.ThemeSelectionDialog
import com.kreativekoala.scribeai.utils.LegalLinks
import com.kreativekoala.scribeai.ui.components.TurboChip
import com.kreativekoala.scribeai.ui.components.turboLip
import com.kreativekoala.scribeai.ui.theme.*
import com.kreativekoala.scribeai.utils.AuthManager
import com.kreativekoala.scribeai.viewmodel.NoteUiState
import com.kreativekoala.scribeai.viewmodel.NoteViewModel
import java.util.*
import com.kreativekoala.scribeai.ui.components.YouTubeFrontDoor
import com.kreativekoala.scribeai.lifecycle.LifecycleReporter
import com.kreativekoala.scribeai.ui.lifecycle.LifecycleNoticeHost
import com.kreativekoala.scribeai.ui.lifecycle.LifecycleSwitchDialog
import com.kreativekoala.scribeai.utils.AnalyticsService
import com.kreativekoala.scribeai.utils.FeatureFlags
import com.kreativekoala.scribeai.utils.RecordingStore
import com.kreativekoala.scribeai.utils.ServerTime
import com.kreativekoala.scribeai.utils.SubscriptionManager
import kotlinx.coroutines.launch
import com.kreativekoala.crosspromokit.R as CrossPromoR
import com.kreativekoala.crosspromokit.analytics.CrossPromoEvent
import com.kreativekoala.crosspromokit.models.AppId
import com.kreativekoala.crosspromokit.view.CrossPromoSection
import com.kreativekoala.scribeai.utils.FirebaseAnalyticsHelper

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    viewModel: NoteViewModel,
    authManager: AuthManager,
    subscriptionManager: SubscriptionManager,
    onNoteClick: (Note) -> Unit,
    onRecordAudio: () -> Unit,
    onYouTube: () -> Unit,
    onUploadDocument: () -> Unit,
    onScanDocument: () -> Unit,
    onMeetings: () -> Unit = {},
    onPhone: () -> Unit = {},
    onDebugToken: () -> Unit = {},
    onSignOut: () -> Unit = {}
) {
    var showCreateSheet by remember { mutableStateOf(false) }
    // The Go Pro screen: shown only when the meeting bot (a Pro feature) is opened without Pro.
    var showPaywall by remember { mutableStateOf(false) }
    var showMenu by remember { mutableStateOf(false) }
    var showSignOutDialog by remember { mutableStateOf(false) }
    var showDeleteAccountDialog by remember { mutableStateOf(false) }
    var showLanguageDialog by remember { mutableStateOf(false) }
    var showThemeDialog by remember { mutableStateOf(false) }
    var showUsageData by remember { mutableStateOf(false) }
    var showMoreApps by remember { mutableStateOf(false) }
    val lifecycleAvailable by LifecycleReporter.featureOnFlow.collectAsState()

    // Retention dialog state
    var userStats by remember { mutableStateOf<UserStats?>(null) }
    var isLoadingStats by remember { mutableStateOf(false) }
    var isDeletingAccount by remember { mutableStateOf(false) }


    val context = LocalContext.current  // NEW: For Toast
    val sharedPrefs = context.getSharedPreferences("scribe_prefs", Context.MODE_PRIVATE)
    var selectedLanguage by remember { mutableStateOf(AiLanguage.preferred(context, sharedPrefs)) }

    // Get auth token
    val authToken by authManager.authToken.collectAsState(initial = null)

    // Observe states
    val uiState by viewModel.uiState.collectAsState()
    val isRefreshing by viewModel.isRefreshing.collectAsState()
    val subscriptionState by subscriptionManager.subscriptionState.collectAsState()

    val coroutineScope = rememberCoroutineScope()

    // Subscription status
    var isSubscribed by remember { mutableStateOf(false) }

    LaunchedEffect(subscriptionState) {
        isSubscribed = subscriptionState is SubscriptionManager.SubscriptionState.Subscribed
    }

    // Events saved while signed out (share-sheet opens, onboarding) are only sent once there is a token.
    LaunchedEffect(authToken != null) {
        if (authToken != null) AnalyticsService.flushPendingEvents()
    }

    // Load notes when the screen appears, and again on coming back to the app if that did not work. With an expired token the
    // saved notes are shown first, because renewing it can take a while or fail (FreshTokenInterceptor does that).
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(Unit) {
        var firstTime = true
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            val token = authManager.authToken.value
            if (token != null && (firstTime || viewModel.lastLoadFailed)) {
                viewModel.loadNotes(token, forceRefresh = !authManager.isTokenExpired(token))
                // Asked once at start-up, which failed too.
                if (!firstTime) subscriptionManager.refreshAccessStatus()
            }
            firstTime = false
        }
    }

    LaunchedEffect(Unit) {
        try {
            Log.d("HomeScreen", "=== HomeScreen Starting ===")
            Log.d("HomeScreen", "AuthManager OK: ${authManager != null}")
            Log.d("HomeScreen", "SubscriptionManager OK: ${subscriptionManager != null}")
            Log.d("HomeScreen", "ViewModel OK: ${viewModel != null}")

            val token = authManager.authToken.value
            Log.d("HomeScreen", "Token exists: ${token != null}")

            val subState = subscriptionManager.subscriptionState.value
            Log.d("HomeScreen", "Subscription state: $subState")

            Log.d("HomeScreen", "=== All checks passed ===")
        } catch (e: Exception) {
            Log.e("HomeScreen", "CRASH CAUGHT IN DIAGNOSTIC", e)
        }
    }

    // Creating notes is free for everyone: just require a signed-in user.
    // Every create entry point goes through this.
    val requestCreate: (() -> Unit) -> Unit = { action ->
        if (authToken != null) {
            action()
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            modifier = Modifier
                                .size(32.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(Purple40),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.Edit,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                                tint = Color.White
                            )
                        }
                        Spacer(modifier = Modifier.width(10.dp))
                        Text(
                            stringResource(R.string.app_title),
                            fontSize = 20.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }
                },
                actions = {
                    // Menu button with dropdown
                    IconButton(onClick = { showMenu = true }) {
                        Icon(Icons.Default.MoreVert, contentDescription = stringResource(R.string.menu))
                    }

                    DropdownMenu(
                        expanded = showMenu,
                        onDismissRequest = { showMenu = false }
                    ) {
                        // Only people who already have a subscription see this: it opens Google Play's
                        // subscription page. There is no "Upgrade" entry; Go Pro appears only when a Pro feature is opened.
                        if (isSubscribed) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.menu_manage_subscription)) },
                                onClick = {
                                    showMenu = false
                                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(MANAGE_SUBSCRIPTION_URL))
                                    // "Why are you cancelling?" waits until they come back from Play (never before the page).
                                    try { context.startActivity(intent); com.kreativekoala.scribeai.feedback.ExitFeedback.onSubscriptionPageOpened(context) } catch (_: Exception) {}
                                },
                                leadingIcon = {
                                    Icon(Icons.Default.WorkspacePremium, contentDescription = null, tint = Purple80)
                                }
                            )
                            HorizontalDivider()
                        }
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.menu_language)) },
                            onClick = {
                                showMenu = false
                                showLanguageDialog = true
                            },
                            leadingIcon = {
                                Icon(Icons.Default.Language, contentDescription = null, tint = Purple80)
                            }
                        )
                        HorizontalDivider()

                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.menu_appearance)) },
                            onClick = {
                                showMenu = false
                                showThemeDialog = true
                            },
                            leadingIcon = {
                                Icon(Icons.Default.Palette, contentDescription = null, tint = Purple80)
                            }
                        )
                        HorizontalDivider()

                        // Our other apps (CrossPromoKit): opens a sheet with the "More from us" list.
                        DropdownMenuItem(
                            text = { Text(stringResource(CrossPromoR.string.crosspromo_more_from_us)) },
                            onClick = {
                                showMenu = false
                                showMoreApps = true
                            },
                            leadingIcon = {
                                Icon(Icons.Default.Apps, contentDescription = null, tint = Purple80)
                            }
                        )
                        HorizontalDivider()

                        // "What is not working for you?" (feedback/ExitFeedback); an email to support when the question is not available.
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.menu_send_feedback)) },
                            onClick = {
                                showMenu = false
                                if (!com.kreativekoala.scribeai.feedback.ExitFeedback.onSettingsFeedback(context)) {
                                    val mail = Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:" + com.kreativekoala.scribeai.feedback.ExitFeedback.SUPPORT_EMAIL))
                                    try { context.startActivity(mail) } catch (_: Exception) {}
                                }
                            },
                            leadingIcon = {
                                Icon(Icons.Default.Feedback, contentDescription = null, tint = Purple80)
                            }
                        )
                        HorizontalDivider()

                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.menu_privacy_policy)) },
                            onClick = {
                                showMenu = false
                                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(LegalLinks.PRIVACY_URL))
                                try { context.startActivity(intent) } catch (_: Exception) {}
                            },
                            leadingIcon = {
                                Icon(Icons.Default.PrivacyTip, contentDescription = null, tint = Purple80)
                            }
                        )
                        HorizontalDivider()

                        // "Notes ready notice" on/off (owner 2026-12-25: every notice has an in-app off switch).
                        val notesReadyOn by com.kreativekoala.scribeai.utils.NotesReady.enabled.collectAsState()
                        LaunchedEffect(Unit) { com.kreativekoala.scribeai.utils.NotesReady.loadSwitch(context) }
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.notif_notes_ready_switch)) },
                            onClick = { com.kreativekoala.scribeai.utils.NotesReady.setEnabled(context, !notesReadyOn) },
                            trailingIcon = {
                                androidx.compose.material3.Switch(
                                    checked = notesReadyOn,
                                    onCheckedChange = { com.kreativekoala.scribeai.utils.NotesReady.setEnabled(context, it) }
                                )
                            }
                        )
                        HorizontalDivider()

                        // Only while the install lifecycle feature is switched on (OFF by default): see and change the anonymous usage record.
                        if (lifecycleAvailable) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.menu_usage_data)) },
                                onClick = {
                                    showMenu = false
                                    showUsageData = true
                                },
                                leadingIcon = {
                                    Icon(Icons.Default.PrivacyTip, contentDescription = null, tint = Purple80)
                                }
                            )
                            HorizontalDivider()
                        }

                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.pro_terms)) },
                            onClick = {
                                showMenu = false
                                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(LegalLinks.TERMS_URL))
                                try { context.startActivity(intent) } catch (_: Exception) {}
                            },
                            leadingIcon = {
                                Icon(Icons.Default.Description, contentDescription = null, tint = Purple80)
                            }
                        )
                        HorizontalDivider()

                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.menu_sign_out)) },
                            onClick = {
                                showMenu = false
                                // Load stats and show retention dialog
                                coroutineScope.launch {
                                    loadUserStats(authToken) { stats ->
                                        userStats = stats
                                    }
                                }
                                showSignOutDialog = true
                            },
                            leadingIcon = {
                                Icon(Icons.AutoMirrored.Filled.Logout, contentDescription = null)
                            }
                        )
                        HorizontalDivider()

                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.menu_delete_account), color = AccentRed) },
                            onClick = {
                                showMenu = false
                                // Load stats and show retention dialog
                                coroutineScope.launch {
                                    loadUserStats(authToken) { stats ->
                                        userStats = stats
                                    }
                                }
                                showDeleteAccountDialog = true
                            },
                            leadingIcon = {
                                Icon(Icons.Default.DeleteForever, contentDescription = null, tint = AccentRed)
                            }
                        )
                        HorizontalDivider()
                        DropdownMenuItem(
                            text = { Text("v${com.kreativekoala.scribeai.BuildConfig.VERSION_NAME}", color = Color.Gray) },
                            onClick = {},
                            leadingIcon = {
                                Icon(Icons.Default.Info, contentDescription = null, tint = Color.Gray)
                            }
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = DarkBackground,
                    titleContentColor = TextPrimary
                )
            )
        },
        floatingActionButton = {
            FloatingActionButton(
                onClick = { requestCreate { showCreateSheet = true } },
                containerColor = Purple40,
                contentColor = Color.White,
                shape = RoundedCornerShape(20.dp),
                modifier = Modifier.size(60.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.Add,
                    contentDescription = stringResource(R.string.add),
                    modifier = Modifier.size(32.dp)
                )
            }
        },
        containerColor = DarkBackground
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
        ) {
            // One-time notice about the anonymous usage record (only while the feature is switched on; never blocks).
            LifecycleNoticeHost()
            // Header
            Text(
                stringResource(R.string.home),
                fontSize = 30.sp,
                fontWeight = FontWeight.Bold,
                color = TextPrimary,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 16.dp)
            )

            // Front door: most people come to summarize a YouTube video, so that is the first thing on Home.
            YouTubeFrontDoor(
                notesCount = (uiState as? NoteUiState.Success)?.totalNotes,
                signedIn = authToken != null,
                onOpenYouTube = { requestCreate(onYouTube) }
            )
            Spacer(Modifier.height(14.dp))

            // Everything else is secondary: recording or upload, documents, scanning
            Text(
                stringResource(R.string.front_door_other_ways),
                fontSize = 13.sp,
                color = TextSecondary,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 2.dp)
            )
            QuickCreateRow(
                onRecord = { requestCreate(onRecordAudio) },
                onDocument = { requestCreate(onUploadDocument) },
                onScan = { requestCreate(onScanDocument) }
            )
            Spacer(Modifier.height(8.dp))

            // Notes List
            when (val state = uiState) {
                is NoteUiState.Loading -> {
                    Box(
                        modifier = Modifier.fillMaxSize(),
                        contentAlignment = Alignment.Center
                    ) {
                        CircularProgressIndicator(color = Purple80)
                    }
                }

                is NoteUiState.Success -> {
                    if (state.notes.isEmpty()) {
                        // Empty state
                        Box(
                            modifier = Modifier.fillMaxSize(),
                            contentAlignment = Alignment.Center
                        ) {
                            Column(
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.Center,
                                modifier = Modifier.padding(32.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Note,
                                    contentDescription = null,
                                    modifier = Modifier.size(64.dp),
                                    tint = TextTertiary
                                )
                                Spacer(Modifier.height(16.dp))
                                Text(
                                    stringResource(R.string.no_notes_yet),
                                    fontSize = 18.sp,
                                    color = TextSecondary
                                )
                                Text(
                                    stringResource(R.string.tap_to_create_first_note),
                                    fontSize = 14.sp,
                                    color = TextTertiary
                                )

                            }
                        }
                    } else {
                        // Pull to refresh
                        val pullRefreshState = rememberPullToRefreshState()
                        val isLoadingMore by viewModel.isLoadingMore.collectAsState()

                        Box(modifier = Modifier.fillMaxSize()) {
                            LazyColumn(
                                modifier = Modifier.fillMaxSize(),
                                contentPadding = PaddingValues(16.dp),
                                verticalArrangement = Arrangement.spacedBy(12.dp)
                            ) {
                                // Notes count header
                                notesCountLine(state.notes.size, state.totalNotes, state.hasMoreNotes)?.let { (listed, total) ->
                                    item {
                                        Text(
                                            stringResource(R.string.notes_count_format, listed, total),
                                            fontSize = 13.sp,
                                            color = TextSecondary,
                                            modifier = Modifier.padding(bottom = 4.dp)
                                        )
                                    }
                                }

                                items(state.notes) { note ->
                                    NoteCard(
                                        note = note,
                                        onClick = { onNoteClick(note) },
                                        onDelete = { noteToDelete ->
                                            if (authToken != null) {
                                                viewModel.deleteNote(
                                                    token = authToken!!,
                                                    noteId = noteToDelete.id,
                                                    onSuccess = {
                                                        Log.d("HomeScreen", "Note deleted")
                                                    },
                                                    onError = { error ->
                                                        Log.e("HomeScreen", "Delete failed: $error")
                                                    }
                                                )
                                            }
                                        },
                                        onEditTitle = { updatedNote ->
                                            if (authToken != null) {
                                                viewModel.updateNoteTitle(
                                                    token = authToken!!,
                                                    noteId = updatedNote.id,
                                                    newTitle = updatedNote.title,
                                                    onSuccess = {
                                                        Log.d("HomeScreen", "Note title updated")
                                                        viewModel.loadNotes(authToken!!)
                                                    },
                                                    onError = { error ->
                                                        Log.e("HomeScreen", "Update failed: $error")
                                                    }
                                                )
                                            }
                                        }
                                    )
                                }

                                // Load More button
                                if (state.hasMoreNotes) {
                                    item {
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(vertical = 16.dp),
                                            contentAlignment = Alignment.Center
                                        ) {
                                            if (isLoadingMore) {
                                                CircularProgressIndicator(
                                                    modifier = Modifier.size(32.dp),
                                                    color = Purple80,
                                                    strokeWidth = 2.dp
                                                )
                                            } else {
                                                OutlinedButton(
                                                    onClick = {
                                                        if (authToken != null) {
                                                            viewModel.loadMoreNotes(authToken!!)
                                                        }
                                                    },
                                                    colors = ButtonDefaults.outlinedButtonColors(
                                                        contentColor = Purple80
                                                    )
                                                ) {
                                                    Icon(
                                                        Icons.Default.KeyboardArrowDown,
                                                        contentDescription = null,
                                                        modifier = Modifier.size(18.dp)
                                                    )
                                                    Spacer(Modifier.width(8.dp))
                                                    Text(stringResource(R.string.load_more_notes))
                                                }
                                            }
                                        }
                                    }
                                }
                            }

                            // Pull to refresh indicator
                            if (isRefreshing) {
                                LinearProgressIndicator(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .align(Alignment.TopCenter),
                                    color = Purple80
                                )
                            }
                        }
                    }
                }

                is NoteUiState.Error -> {
                    Box(
                        modifier = Modifier.fillMaxSize(),
                        contentAlignment = Alignment.Center
                    ) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            modifier = Modifier.padding(16.dp)
                        ) {
                            Icon(
                                Icons.Default.Error,
                                contentDescription = null,
                                modifier = Modifier.size(48.dp),
                                tint = AccentRed
                            )
                            Spacer(Modifier.height(16.dp))
                            Text(
                                stringResource(R.string.error_loading_notes),
                                fontSize = 18.sp,
                                fontWeight = FontWeight.Medium,
                                color = TextPrimary
                            )
                            Text(
                                state.message,
                                fontSize = 14.sp,
                                color = TextSecondary,
                                modifier = Modifier.padding(top = 8.dp)
                            )
                            Spacer(Modifier.height(16.dp))
                            Button(
                                onClick = {
                                    if (authToken != null) {
                                        viewModel.loadNotes(authToken!!)
                                    }
                                },
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = Purple80
                                )
                            ) {
                                Text(stringResource(R.string.retry))
                            }
                        }
                    }
                }
            }
        }
    }

    // FIXED: Create Options Bottom Sheet - NO premature increment
    if (showCreateSheet) {
        CreateOptionsBottomSheet(
            onDismiss = { showCreateSheet = false },
            onRecordAudio = {
                showCreateSheet = false
                onRecordAudio()
            },
            onYouTube = {
                showCreateSheet = false
                onYouTube()
            },
            onUploadDocument = {
                showCreateSheet = false
                onUploadDocument()
            },
            onScanDocument = {
                showCreateSheet = false
                onScanDocument()
            },
            onMeetings = {
                showCreateSheet = false
                // Meeting bot is a Pro feature: without Pro, show the Go Pro screen instead of opening it.
                if (subscriptionManager.hasProAccess()) {
                    onMeetings()
                } else {
                    AnalyticsService.trackPaywallViewed("meeting_bot")
                    showPaywall = true
                }
            },
            onPhone = {
                showCreateSheet = false
                onPhone()
            }
        )
    }

    if (showPaywall) {
        PaywallScreen(
            subscriptionManager = subscriptionManager,
            feature = ProFeature.MEETING_BOT,
            onDismiss = { showPaywall = false },
            onSubscribe = {
                showPaywall = false
                onMeetings()
            }
        )
    }

    // Sign Out Retention Dialog
    if (showSignOutDialog) {
        SignOutRetentionDialog(
            stats = userStats,
            isLoading = isLoadingStats,
            onDismiss = { showSignOutDialog = false },
            onStaySignedIn = { showSignOutDialog = false },
            onSignOut = {
                showSignOutDialog = false
                onSignOut()
            }
        )
    }

    // Delete Account Retention Dialog
    if (showDeleteAccountDialog) {
        DeleteAccountRetentionDialog(
            stats = userStats,
            isLoading = isLoadingStats,
            isDeleting = isDeletingAccount,
            onDismiss = { showDeleteAccountDialog = false },
            onKeepAccount = { showDeleteAccountDialog = false },
            onDelete = { reason ->
                isDeletingAccount = true
                coroutineScope.launch {
                    // Delete on the server first; only sign out once the server confirms the account is gone.
                    val account = authManager.getCurrentUserId()
                    val token = authManager.getFreshToken()
                    val result: Result<Unit> = if (token == null) {
                        Result.failure(Exception(context.getString(R.string.error_network)))
                    } else {
                        AccountRepository().deleteAccount(token, reason)
                    }
                    isDeletingAccount = false
                    result.fold(
                        onSuccess = {
                            showDeleteAccountDialog = false
                            account?.let { RecordingStore.getInstance(context).deleteAll(it) }
                            Toast.makeText(context, context.getString(R.string.account_deletion_requested), Toast.LENGTH_LONG).show()
                            // "Why are you leaving?" only when no reason was picked in the dialog (never asked twice).
                            com.kreativekoala.scribeai.feedback.ExitFeedback.onAccountDeleted(context, reasonPicked = reason != null)
                            onSignOut()
                        },
                        onFailure = { e ->
                            Log.e("HomeScreen", "Delete account failed", e)
                            Toast.makeText(context, context.getString(R.string.error_delete_account, e.message ?: ""), Toast.LENGTH_LONG).show()
                        }
                    )
                }
            }
        )
    }

    // Language Selection Dialog
    if (showLanguageDialog) {
        val languages = remember { AiLanguage.ALL.map { (code, tag) -> code to AiLanguage.displayName(tag) } }
        var tempLanguage by remember { mutableStateOf(selectedLanguage) }

        AlertDialog(
            onDismissRequest = { showLanguageDialog = false },
            icon = {
                Icon(
                    Icons.Default.Language,
                    contentDescription = null,
                    tint = Purple80
                )
            },
            title = {
                Text(stringResource(R.string.select_language))
            },
            text = {
                Column(modifier = Modifier.heightIn(max = 400.dp)) {
                    Text(
                        stringResource(R.string.language_subtitle),
                        fontSize = 14.sp,
                        color = TextSecondary,
                        modifier = Modifier.padding(bottom = 16.dp)
                    )
                    LazyColumn {
                        items(languages) { (code, name) ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                RadioButton(
                                    selected = tempLanguage == code,
                                    onClick = { tempLanguage = code },
                                    colors = RadioButtonDefaults.colors(
                                        selectedColor = Purple80
                                    )
                                )
                                Spacer(Modifier.width(8.dp))
                                Text(
                                    name,
                                    fontSize = 16.sp,
                                    color = TextPrimary
                                )
                            }
                        }
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        selectedLanguage = tempLanguage
                        sharedPrefs.edit().putString(AiLanguage.PREF_KEY, tempLanguage).apply()
                        showLanguageDialog = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Purple80)
                ) {
                    Text(stringResource(R.string.ok))
                }
            },
            dismissButton = {
                TextButton(onClick = { showLanguageDialog = false }) {
                    Text(stringResource(R.string.cancel))
                }
            }
        )
    }

    // Theme Selection Dialog
    if (showThemeDialog) {
        ThemeSelectionDialog(
            onDismiss = { showThemeDialog = false }
        )
    }

    // Anonymous usage data: the switch behind the menu entry (the one-time notice is the card at the top of Home).
    if (showUsageData) LifecycleSwitchDialog(onClose = { showUsageData = false })

    if (showMoreApps) MoreFromUsSheet(onDismiss = { showMoreApps = false })
}

/** "More from us" (CrossPromoKit) in a bottom sheet, opened from the menu. A tap is logged as cross_promo_tap (placement "menu"). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MoreFromUsSheet(onDismiss: () -> Unit) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        CrossPromoSection(
            currentApp = AppId.SCRIBEAI,
            modifier = Modifier
                .navigationBarsPadding()
                .padding(bottom = 16.dp),
            onPromoTapped = { app ->
                FirebaseAnalyticsHelper.logCrossPromoTap(CrossPromoEvent.params(AppId.SCRIBEAI, app, placement = "menu"))
            },
            utmCampaign = "menu_morefromus",
        )
    }
}

private fun sourceAccent(sourceType: String?): Color = when (sourceType) {
    "recording" -> Purple80
    "video" -> AccentRed
    "pdf" -> AccentAmber
    "scan" -> AccentGreen
    else -> Purple80
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun QuickCreateRow(
    onRecord: () -> Unit,
    onDocument: () -> Unit,
    onScan: () -> Unit,
    modifier: Modifier = Modifier
) {
    FlowRow(
        modifier = modifier.padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        TurboChip(Icons.Default.Mic, stringResource(R.string.record_or_upload), Purple80, onRecord)
        TurboChip(Icons.Default.Description, stringResource(R.string.upload_document), Purple40, onDocument)
        TurboChip(Icons.Default.CameraAlt, stringResource(R.string.scan_text), AccentGreen, onScan)
    }
}

@Composable
fun NoteCard(
    note: Note,
    onClick: () -> Unit,
    onDelete: (Note) -> Unit = {},
    onEditTitle: (Note) -> Unit = {}
) {
    var showMenu by remember { mutableStateOf(false) }
    var showDeleteDialog by remember { mutableStateOf(false) }
    var showEditTitleDialog by remember { mutableStateOf(false) }
    var editedTitle by remember { mutableStateOf(note.title) }

    Card(
        onClick = onClick,
        modifier = Modifier
            .fillMaxWidth()
            .padding(bottom = 3.dp)
            .turboLip(RoundedCornerShape(20.dp)),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(
            containerColor = CardBackground
        )
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            // Icon
            Box(
                modifier = Modifier
                    .size(48.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(sourceAccent(note.sourceType).copy(alpha = 0.16f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = when(note.sourceType) {
                        "recording" -> Icons.Default.Mic
                        "video" -> Icons.Default.VideoLibrary
                        "pdf" -> Icons.Default.Description
                        "scan" -> Icons.Default.CameraAlt
                        else -> Icons.Default.Note
                    },
                    contentDescription = null,
                    tint = sourceAccent(note.sourceType),
                    modifier = Modifier.size(24.dp)
                )
            }

            Spacer(Modifier.width(12.dp))

            // Content
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    note.title,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = TextPrimary
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    formatDate(note.createdAt),
                    fontSize = 12.sp,
                    color = TextSecondary
                )
            }

            // More options with dropdown menu
            Box {
                IconButton(
                    onClick = { showMenu = true }
                ) {
                    Icon(
                        Icons.Default.MoreVert,
                        contentDescription = stringResource(R.string.more),
                        tint = TextSecondary
                    )
                }

                DropdownMenu(
                    expanded = showMenu,
                    onDismissRequest = { showMenu = false }
                ) {
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.edit_title)) },
                        onClick = {
                            showMenu = false
                            editedTitle = note.title
                            showEditTitleDialog = true
                        },
                        leadingIcon = {
                            Icon(
                                Icons.Default.Edit,
                                contentDescription = null,
                                tint = TextSecondary
                            )
                        }
                    )
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.delete)) },
                        onClick = {
                            showMenu = false
                            showDeleteDialog = true
                        },
                        leadingIcon = {
                            Icon(
                                Icons.Default.Delete,
                                contentDescription = null,
                                tint = AccentRed
                            )
                        },
                        colors = MenuDefaults.itemColors(
                            textColor = AccentRed
                        )
                    )
                }
            }
        }
    }

    // Delete confirmation dialog
    if (showDeleteDialog) {
        AlertDialog(
            onDismissRequest = { showDeleteDialog = false },
            icon = {
                Icon(
                    Icons.Default.Delete,
                    contentDescription = null,
                    tint = AccentRed
                )
            },
            title = {
                Text(stringResource(R.string.delete_note))
            },
            text = {
                Text(stringResource(R.string.delete_note_message, note.title))
            },
            confirmButton = {
                Button(
                    onClick = {
                        showDeleteDialog = false
                        onDelete(note)
                    },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = AccentRed
                    )
                ) {
                    Text(stringResource(R.string.delete))
                }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteDialog = false }) {
                    Text(stringResource(R.string.cancel))
                }
            }
        )
    }

    // Edit title dialog
    if (showEditTitleDialog) {
        AlertDialog(
            onDismissRequest = { showEditTitleDialog = false },
            icon = {
                Icon(
                    Icons.Default.Edit,
                    contentDescription = null,
                    tint = Purple80
                )
            },
            title = {
                Text(stringResource(R.string.edit_title))
            },
            text = {
                OutlinedTextField(
                    value = editedTitle,
                    onValueChange = { editedTitle = it },
                    label = { Text(stringResource(R.string.label_title)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        showEditTitleDialog = false
                        onEditTitle(note.copy(title = editedTitle))
                    },
                    enabled = editedTitle.isNotBlank() && editedTitle != note.title
                ) {
                    Text(stringResource(R.string.save))
                }
            },
            dismissButton = {
                TextButton(onClick = { showEditTitleDialog = false }) {
                    Text(stringResource(R.string.cancel))
                }
            }
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CreateOptionsBottomSheet(
    onDismiss: () -> Unit,
    onRecordAudio: () -> Unit,
    onYouTube: () -> Unit,
    onUploadDocument: () -> Unit,
    onScanDocument: () -> Unit,
    onMeetings: () -> Unit = {},
    onPhone: () -> Unit = {}
) {
    // The Phone Call option is hidden unless the server switches it on (utils/FeatureFlags.kt).
    val phoneCallsEnabled = FeatureFlags.flags.collectAsState().value.phoneCalls
    val sheetState = rememberModalBottomSheetState(
        skipPartiallyExpanded = true
    )

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = DarkBackground,
        contentColor = TextPrimary,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 16.dp)
        ) {
            CreateOption(
                icon = Icons.Default.Mic,
                title = stringResource(R.string.record_or_upload),
                onClick = onRecordAudio
            )
            Spacer(Modifier.height(12.dp))
            CreateOption(
                icon = Icons.Default.VideoLibrary,
                title = stringResource(R.string.youtube_video),
                onClick = onYouTube
            )
            Spacer(Modifier.height(12.dp))
            CreateOption(
                icon = Icons.Default.Description,
                title = stringResource(R.string.upload_document),
                subtitle = stringResource(R.string.upload_document_subtitle),
                onClick = onUploadDocument
            )
            Spacer(Modifier.height(12.dp))
            CreateOption(
                icon = Icons.Default.CameraAlt,
                title = stringResource(R.string.scan_text),
                subtitle = stringResource(R.string.scan_text_subtitle),
                onClick = onScanDocument
            )
            Spacer(Modifier.height(12.dp))
            CreateOption(
                icon = Icons.Default.Videocam,
                title = stringResource(R.string.join_meeting),
                subtitle = stringResource(R.string.join_meeting_subtitle),
                onClick = onMeetings
            )
            if (phoneCallsEnabled) {
                Spacer(Modifier.height(12.dp))
                CreateOption(
                    icon = Icons.Default.Phone,
                    title = stringResource(R.string.home_phone_call),
                    subtitle = stringResource(R.string.home_phone_call_subtitle),
                    onClick = onPhone
                )
            }
        }
    }
}

@Composable
fun CreateOption(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    subtitle: String? = null,
    onClick: () -> Unit
) {
    val accent = when (icon) {
        Icons.Default.Mic -> Purple80
        Icons.Default.VideoLibrary -> AccentRed
        Icons.Default.CameraAlt -> AccentGreen
        Icons.Default.Description -> AccentAmber
        else -> Purple40
    }
    val shape = RoundedCornerShape(20.dp)
    Box(modifier = Modifier.fillMaxWidth().padding(bottom = 3.dp)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .turboLip(shape)
                .clip(shape)
                .background(DarkSurfaceVariant)
                .clickable(onClick = onClick)
                .padding(14.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .clip(CircleShape)
                    .background(accent),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = Color.White,
                    modifier = Modifier.size(22.dp)
                )
            }

            Spacer(Modifier.width(14.dp))

            Column(modifier = Modifier.weight(1f)) {
                Text(
                    title,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = TextPrimary
                )
                if (subtitle != null) {
                    Text(
                        subtitle,
                        fontSize = 12.sp,
                        color = TextSecondary
                    )
                }
            }

            Icon(
                Icons.Default.ChevronRight,
                contentDescription = null,
                tint = TextTertiary
            )
        }
    }
}

/** Day label of a note ("Dec 14"), in the phone's time zone. */
internal fun formatDate(dateString: String, zone: TimeZone = TimeZone.getDefault()): String =
    ServerTime.format(dateString, "MMM d", zone)

/**
 * Load user stats for retention dialogs
 */
private suspend fun loadUserStats(token: String?, onResult: (UserStats?) -> Unit) {
    if (token == null) {
        onResult(null)
        return
    }

    try {
        val response = RetrofitClient.apiService.getUserStats("Bearer $token")
        if (response.isSuccessful && response.body()?.success == true) {
            onResult(response.body()?.data)
        } else {
            Log.e("HomeScreen", "Failed to load user stats: ${response.errorBody()?.string()}")
            onResult(null)
        }
    } catch (e: Exception) {
        Log.e("HomeScreen", "Error loading user stats", e)
        onResult(null)
    }
}

private const val MANAGE_SUBSCRIPTION_URL = "https://play.google.com/store/account/subscriptions?package=com.kreativekoala.scribeai"
