package com.kreativekoala.scribeai.navigation

import com.kreativekoala.scribeai.R
import androidx.compose.ui.res.stringResource
import android.util.Log
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.kreativekoala.scribeai.lifecycle.LifecycleReporter
import com.kreativekoala.scribeai.ui.screens.*
import com.kreativekoala.scribeai.ui.meetings.MeetingsScreen
import com.kreativekoala.scribeai.phone.PhoneScreen
import com.kreativekoala.scribeai.utils.AuthManager
import com.kreativekoala.scribeai.viewmodel.AuthViewModel
import com.kreativekoala.scribeai.viewmodel.AuthState
import com.kreativekoala.scribeai.viewmodel.NoteViewModel
import com.kreativekoala.scribeai.viewmodel.NoteViewModelFactory
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Error
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.kreativekoala.scribeai.data.local.ScribeDatabase
import com.kreativekoala.scribeai.onboarding.OnboardingManager
import com.kreativekoala.scribeai.onboarding.OnboardingScreen
import com.kreativekoala.scribeai.utils.CreatedNote
import com.kreativekoala.scribeai.utils.InAppReviewHelper
import com.kreativekoala.scribeai.utils.IncomingYouTubeLink
import com.kreativekoala.scribeai.utils.UpgradePrompts
import com.kreativekoala.scribeai.data.models.isWelcomeNote
import com.kreativekoala.scribeai.viewmodel.NoteUiState
import kotlinx.coroutines.delay
import com.kreativekoala.scribeai.utils.SubscriptionManager
import com.kreativekoala.scribeai.viewmodel.NoteDetailState
import com.kreativekoala.scribeai.ui.components.InAppReviewLauncher
import com.kreativekoala.scribeai.data.local.NoteCacheRepository as LocalNoteRepository

sealed class Screen(val route: String) {
    object Onboarding : Screen("onboarding")
    object Login : Screen("login")
    object SignUp : Screen("signup")
    object Home : Screen("home")
    object NoteDetail : Screen("note/{noteId}") {
        fun createRoute(noteId: String) = "note/$noteId"

        /** Where "View Note" goes for a note that was just made. Null without a usable id: there is nothing to open. */
        fun routeForCreated(noteId: String?): String? = CreatedNote.usableId(noteId)?.let(::createRoute)
    }
    object Recording : Screen("recording")
    object YouTube : Screen("youtube")
    object PDFUpload : Screen("pdf-upload")
    object Scan : Screen("scan")
    object Meetings : Screen("meetings")
    object Phone : Screen("phone")
    object DebugToken : Screen("debug-token")
}

private const val REVIEW_PROMPT_DELAY_MS = 1_500L

@Composable
fun AppNavigation(
    authManager: AuthManager,
    authViewModel: AuthViewModel,
    subscriptionManager: SubscriptionManager,
    navController: NavHostController = rememberNavController()
) {
    val context = LocalContext.current
    val onboardingManager = remember { OnboardingManager.getInstance(context) }
    val hasCompletedOnboarding by onboardingManager.hasCompletedOnboarding.collectAsState()

    // Calculate start destination ONCE at initial composition
    // Show onboarding for new users who haven't completed it and aren't logged in yet
    val startDestination = remember {
        when {
            authManager.authToken.value != null -> Screen.Home.route
            !hasCompletedOnboarding -> Screen.Onboarding.route
            else -> Screen.Login.route
        }
    }

    // Observe auth state for reactive navigation (sign out handling)
    val authState by authViewModel.authState.collectAsState()

    // Handle sign out - navigate to login when auth becomes Idle AND we're not on login
    LaunchedEffect(authState) {
        if (authState is AuthState.Idle) {
            val currentRoute = navController.currentBackStackEntry?.destination?.route
            // Also exclude Onboarding: authState defaults to Idle before any sign-in attempt,
            // so without this a fresh install starting on Onboarding was redirected to Login
            // before the user ever saw it — onboarding was unreachable on a cold start.
            if (currentRoute != Screen.Login.route && currentRoute != Screen.SignUp.route && currentRoute != Screen.Onboarding.route) {
                Log.d("AppNavigation", "Auth is Idle, navigating to Login from $currentRoute")
                navController.navigate(Screen.Login.route) {
                    popUpTo(0) { inclusive = true }  // Clear entire back stack
                }
            }
        }

        // Sync onboarding preferences to backend after successful authentication
        if (authState is AuthState.Authenticated) {
            if (onboardingManager.needsSync()) {
                Log.d("AppNavigation", "Syncing onboarding preferences to backend")
                authManager.getFreshToken()?.let { onboardingManager.syncPreferencesToBackend(it) }
            }
        }
    }

    // A YouTube link waiting from the share sheet or the Home front door opens the YouTube screen, which starts the
    // summary. It waits while the person is signed out or still in onboarding, sign-up or a recording.
    val pendingLink by IncomingYouTubeLink.pending.collectAsState()
    val signedInToken by authManager.authToken.collectAsState()
    val currentRoute = navController.currentBackStackEntryAsState().value?.destination?.route
    // Last screen id for the install lifecycle record (route name only, never arguments). No-op while the feature is off.
    LaunchedEffect(currentRoute) { LifecycleReporter.onScreen(currentRoute) }
    LaunchedEffect(pendingLink, signedInToken, currentRoute) {
        val waiting = pendingLink
        val blocked = setOf(
            Screen.Onboarding.route, Screen.Login.route, Screen.SignUp.route, Screen.Recording.route, Screen.YouTube.route
        )
        if (waiting != null && signedInToken != null && currentRoute != null && currentRoute !in blocked) {
            navController.navigate(Screen.YouTube.route) { launchSingleTop = true }
        }
    }

    // A tap on "Your notes are ready" opens that note once signed in (not over sign-up, onboarding or a recording).
    val pendingNote by com.kreativekoala.scribeai.utils.NotesReady.pendingNote.collectAsState()
    LaunchedEffect(pendingNote, signedInToken, currentRoute) {
        val id = pendingNote ?: return@LaunchedEffect
        val blocked = setOf(Screen.Onboarding.route, Screen.Login.route, Screen.SignUp.route, Screen.Recording.route)
        if (signedInToken != null && currentRoute != null && currentRoute !in blocked) {
            com.kreativekoala.scribeai.utils.NotesReady.consumed()
            navController.navigate(Screen.NoteDetail.createRoute(id)) { launchSingleTop = true }
        }
    }

    // "Go to Home" and "View Note" on every "Your note is ready!" screen. Back from the note then leads to Home.
    fun goHome() { navController.popBackStack(Screen.Home.route, inclusive = false) }
    fun openCreatedNote(noteId: String?) {
        val route = Screen.NoteDetail.routeForCreated(noteId)
        if (route == null) goHome() else navController.navigate(route) { popUpTo(Screen.Home.route) }
    }

    // Initialize NoteViewModel with dependencies
    val localNoteRepository = remember {
        LocalNoteRepository(ScribeDatabase.getInstance(context).noteCacheDao())
    }

    // One per account: nothing of the previous account can show up, not even from a request that finishes late.
    val userId by authManager.userId.collectAsState()
    val noteViewModel: NoteViewModel = viewModel(
        key = "notes-$userId",
        factory = NoteViewModelFactory(
            localRepository = localNoteRepository,
            subscriptionManager = subscriptionManager
        )
    )

    // The review card is only considered a moment after the user is on Home; leaving Home within it cancels this.
    LaunchedEffect(currentRoute) {
        if (currentRoute != Screen.Home.route) {
            InAppReviewHelper.homeLeft()
            return@LaunchedEffect
        }
        delay(REVIEW_PROMPT_DELAY_MS)
        val notes = (noteViewModel.uiState.value as? NoteUiState.Success)?.notes.orEmpty()
        val somethingElseToShow = IncomingYouTubeLink.pending.value != null || UpgradePrompts.pending.value != null
        if (!somethingElseToShow) InAppReviewHelper.homeShown(ownNotes = notes.count { !it.isWelcomeNote })
        // "Update available / What's new" card (RatingKit-Android :whatsnew): same quiet-Home moment, never with the review card.
        if (!somethingElseToShow && !InAppReviewHelper.reviewPending.value) {
            (context as? android.app.Activity)?.let { com.kreativekoala.whatsnew.WhatsNew.maybeShow(it) }
        }
        // The Enjoy question on the same quiet Home after a finished note/quiz/flashcards/podcast/summary/diagram (the library
        // needs a success this session): never in the session that requested the review card, never with another prompt.
        if (!somethingElseToShow && !InAppReviewHelper.reviewPending.value && InAppReviewHelper.enjoyMayShow()) {
            (context as? android.app.Activity)?.let { com.kreativekoala.enjoy.Enjoy.maybeShow(it, placement = "home") }
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        NavHost(
            navController = navController,
            startDestination = startDestination
        ) {
        // Onboarding Screen
        composable(Screen.Onboarding.route) {
            OnboardingScreen(
                onboardingManager = onboardingManager,
                onComplete = {
                    navController.navigate(Screen.Login.route) {
                        popUpTo(Screen.Onboarding.route) { inclusive = true }
                    }
                }
            )
        }

        // Login Screen
        composable(Screen.Login.route) {
            LoginScreen(
                viewModel = authViewModel,
                onNavigateToHome = {
                    navController.navigate(Screen.Home.route) {
                        popUpTo(Screen.Login.route) { inclusive = true }
                    }
                },
                onNavigateToSignUp = {
                    navController.navigate(Screen.SignUp.route)
                }
            )
        }

        // Sign Up Screen
        composable(Screen.SignUp.route) {
            SignUpScreen(
                viewModel = authViewModel,
                onNavigateToHome = {
                    navController.navigate(Screen.Home.route) {
                        popUpTo(Screen.SignUp.route) { inclusive = true }
                    }
                },
                onNavigateToLogin = {
                    navController.popBackStack()
                }
            )
        }

        // Home Screen
        composable(Screen.Home.route) {
            HomeScreen(
                onNoteClick = { note ->
                    navController.navigate(Screen.NoteDetail.createRoute(note.id))
                },
                onRecordAudio = {
                    navController.navigate(Screen.Recording.route)
                },
                onYouTube = {
                    navController.navigate(Screen.YouTube.route)
                },
                onUploadDocument = {
                    navController.navigate(Screen.PDFUpload.route)
                },
                onScanDocument = {
                    navController.navigate(Screen.Scan.route)
                },
                onMeetings = {
                    navController.navigate(Screen.Meetings.route)
                },
                onPhone = {
                    navController.navigate(Screen.Phone.route)
                },
                onDebugToken = {
                    navController.navigate(Screen.DebugToken.route)
                },
                onSignOut = {
                    // Clear note cache before signing out to prevent stale data
                    val userId = authManager.getCurrentUserId()
                    if (userId != null) {
                        noteViewModel.clearCache(userId)
                    }
                    authViewModel.signOut()
                },
                viewModel = noteViewModel,
                authManager = authManager,
                subscriptionManager = subscriptionManager,
            )
        }

        // Note Detail Screen
        composable(
            route = Screen.NoteDetail.route,
            arguments = listOf(navArgument("noteId") { type = NavType.StringType })
        ) { backStackEntry ->
            val noteId = backStackEntry.arguments?.getString("noteId") ?: return@composable
            val authToken by authManager.authToken.collectAsState(initial = null)

            // Load the note when screen opens, not again when the token is renewed: that would close what the person is doing.
            LaunchedEffect(noteId, authToken != null) {
                if (authToken != null) {
                    noteViewModel.loadNoteById(authToken!!, noteId)
                }
            }

            // Observe the note state
            val noteState by noteViewModel.noteDetailState.collectAsState()

            Box(modifier = Modifier.fillMaxSize()) {
                when (val state = noteState) {
                    is NoteDetailState.Loading -> {
                        Box(
                            modifier = Modifier.fillMaxSize(),
                            contentAlignment = Alignment.Center
                        ) {
                            CircularProgressIndicator()
                        }
                    }
                    is NoteDetailState.Success -> {
                        LaunchedEffect(state.note.id) {
                            if (state.note.id == noteId && !state.note.isWelcomeNote) InAppReviewHelper.ownNoteOpened()
                        }
                        NoteDetailScreen(
                            authManager = authManager,
                            note = state.note,
                            noteViewModel = noteViewModel,
                            subscriptionManager = subscriptionManager,
                            onNavigateBack = { navController.popBackStack() },
                            onNoteDeleted = {
                                InAppReviewHelper.ownNoteDeleted()
                                navController.popBackStack()
                            }
                        )
                    }
                    is NoteDetailState.Error -> {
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
                                    tint = MaterialTheme.colorScheme.error
                                )
                                Spacer(modifier = Modifier.height(16.dp))
                                Text(
                                    stringResource(R.string.ui_error_loading_note),
                                    style = MaterialTheme.typography.titleMedium
                                )
                                Text(
                                    state.message,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                                Spacer(modifier = Modifier.height(16.dp))
                                Button(onClick = { navController.popBackStack() }) {
                                    Text(stringResource(R.string.go_back))
                                }
                            }
                        }
                    }
                }
            }
        }

        // Recording Screen
        composable(Screen.Recording.route) {
            RecordingScreen(
                subscriptionManager = subscriptionManager,
                onNavigateBack = { navController.navigateUp() },
                onNavigateToNote = ::openCreatedNote,
                onGoHome = ::goHome
            )
        }

        // YouTube Input Screen
        composable(Screen.YouTube.route) {
            YouTubeInputScreen(
                viewModel = noteViewModel,
                authManager = authManager,
                subscriptionManager = subscriptionManager,
                onNavigateBack = { navController.popBackStack() },
                onNavigateToLogin = {
                    navController.navigate(Screen.Login.route) {
                        popUpTo(Screen.Home.route) { inclusive = true }
                    }
                },
                onViewNote = ::openCreatedNote,
                onGoHome = ::goHome
            )
        }

        // PDF Upload Screen
        composable(Screen.PDFUpload.route) {
            PDFUploadScreen(
                viewModel = noteViewModel,
                authManager = authManager,
                subscriptionManager = subscriptionManager,
                onNavigateBack = { navController.popBackStack() },
                onNavigateToLogin = {
                    navController.navigate(Screen.Login.route) {
                        popUpTo(Screen.Home.route) { inclusive = true }
                    }
                },
                onViewNote = ::openCreatedNote
            )
        }

        // Scan Document Screen
        composable(Screen.Scan.route) {
            ScanDocumentScreen(
                viewModel = noteViewModel,
                authManager = authManager,
                subscriptionManager = subscriptionManager,
                onNavigateBack = { navController.popBackStack() },
                onNavigateToLogin = {
                    navController.navigate(Screen.Login.route) {
                        popUpTo(Screen.Home.route) { inclusive = true }
                    }
                },
                onSuccess = { navController.popBackStack() }
            )
        }

        // Meetings Screen
        composable(Screen.Meetings.route) {
            MeetingsScreen(
                authManager = authManager,
                subscriptionManager = subscriptionManager,
                onNavigateBack = { navController.popBackStack() },
                onNavigateToNote = { noteId ->
                    navController.navigate(Screen.NoteDetail.createRoute(noteId)) {
                        popUpTo(Screen.Home.route)
                    }
                }
            )
        }

        // Phone Screen (in-app VoIP calls)
        composable(Screen.Phone.route) {
            PhoneScreen(
                authManager = authManager,
                onNavigateBack = { navController.popBackStack() }
            )
        }

        // Debug Token Screen
        composable(Screen.DebugToken.route) {
            DebugTokenScreen(
                authManager = authManager,
                onNavigateBack = { navController.popBackStack() }
            )
        }
        }

        // Google Play's review card, opened directly when due (no question of ours first: Play policy)
        if (currentRoute == Screen.Home.route) InAppReviewLauncher()

        // Free daily allowance reached: the server's message with a Go Pro button, over whatever screen is open.
        com.kreativekoala.scribeai.ui.components.DailyAllowanceUpgradeHost(subscriptionManager)

        // Exit questions ("Why are you cancelling / leaving?"), over any screen so they survive the sign-out after a deletion.
        com.kreativekoala.scribeai.feedback.ExitFeedbackHost()
    }
}