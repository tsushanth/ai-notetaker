package com.kreativekoala.scribeai

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import com.kreativekoala.paywallkit.manager.PromoCodeManager
import androidx.activity.compose.setContent
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import com.kreativekoala.scribeai.data.local.NoteCacheRepository
import com.kreativekoala.scribeai.data.local.ScribeDatabase
import com.kreativekoala.scribeai.navigation.AppNavigation
import com.kreativekoala.scribeai.ui.theme.AINotetakerTheme
import com.kreativekoala.scribeai.utils.AnalyticsService
import com.kreativekoala.scribeai.utils.AuthManager
import com.kreativekoala.scribeai.utils.ErrorReportingService
import com.kreativekoala.scribeai.utils.FirebaseAnalyticsHelper
import com.kreativekoala.scribeai.utils.InAppReviewHelper
import com.kreativekoala.scribeai.utils.IncomingYouTubeLink
import com.kreativekoala.scribeai.utils.YouTubeLink
import com.kreativekoala.scribeai.utils.SubscriptionManager
import com.kreativekoala.scribeai.utils.ThemeManager
import com.kreativekoala.scribeai.utils.TutorialManager
import com.kreativekoala.scribeai.viewmodel.AuthViewModel
import com.kreativekoala.scribeai.viewmodel.AuthViewModelFactory
import com.kreativekoala.scribeai.onboarding.OnboardingManager
import com.kreativekoala.scribeai.update.InAppUpdateController
import com.kreativekoala.scribeai.update.UpdateInterruptGuard
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp

class MainActivity : AppCompatActivity() {

    // Create AuthManager at class level so it's a single instance
    private lateinit var authManager: AuthManager
    private lateinit var subscriptionManager: SubscriptionManager
    private lateinit var updateController: InAppUpdateController

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        PromoCodeManager.handleIntent(intent)

        // Initialize managers ONCE - these are the single instances
        authManager = AuthManager(applicationContext)
        subscriptionManager = SubscriptionManager(applicationContext)

        // Initialize error reporting service
        ErrorReportingService.initialize(applicationContext, authManager)

        // Initialize analytics service and track app launch
        AnalyticsService.initialize(applicationContext, authManager)
        AnalyticsService.trackAppLaunch()

        // A YouTube link saved before the app was killed (shared by someone still signing up) is picked up again here;
        // a link in the Intent that started us is read once, never again after a rotation or from Recents.
        IncomingYouTubeLink.restore(applicationContext)
        if (savedInstanceState == null && (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) {
            handleSharedText(intent)
        }

        // Initialize in-app review helper
        InAppReviewHelper.initialize(applicationContext)

        // Initialize theme manager
        ThemeManager.initialize(applicationContext)

        // Google Play in-app update (flexible). No-op unless installed by Play. Never prompts during onboarding,
        // or recording/processing (the recording screen holds UpdateInterruptGuard). Needs AnalyticsService initialised above.
        updateController = InAppUpdateController(
            activity = this,
            canInterrupt = {
                OnboardingManager.getInstance(applicationContext).hasCompletedOnboarding.value &&
                    UpdateInterruptGuard.canInterrupt()
            }
        )

        // Initialize Firebase Analytics (free, unlimited)
        FirebaseAnalyticsHelper.initialize(applicationContext)
        FirebaseAnalyticsHelper.logAppOpen()

        // Initialize TutorialManager
        val database = ScribeDatabase.getInstance(applicationContext)
        val localNoteRepository = NoteCacheRepository(database.noteCacheDao())
        val tutorialManager = TutorialManager(
            context = applicationContext,
            localRepository = localNoteRepository,
            authManager = authManager
        )

        // Initialize billing with auth manager for server sync
        subscriptionManager.setAuthManager(authManager)
        subscriptionManager.initialize {
            subscriptionManager.refreshAccessStatus()
        }

        // Identify RC user when auth is available
        lifecycleScope.launch {
            authManager.userId.filterNotNull().first().let { userId ->
                subscriptionManager.identify(userId)
            }
        }

        setContent {
            AINotetakerTheme {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background
                ) {
                    // FIXED: Pass the SAME authManager instance to the factory
                    val authViewModel: AuthViewModel = ViewModelProvider(
                        this,
                        AuthViewModelFactory(
                            application = application,
                            authManager = authManager,  // FIXED: Pass the same instance
                            tutorialManager = tutorialManager
                        )
                    ).get(AuthViewModel::class.java)

                    // Clean up when composition leaves
                    DisposableEffect(Unit) {
                        onDispose {
                            subscriptionManager.cleanup()
                        }
                    }

                    // FIXED: Pass the SAME authManager to AppNavigation
                    AppNavigation(
                        authManager = authManager,  // Same instance
                        authViewModel = authViewModel,
                        subscriptionManager = subscriptionManager
                    )

                    // "Update ready" snackbar once a flexible Play update has downloaded. Hidden while a screen holds the guard.
                    val restartReady by updateController.restartReady.collectAsState()
                    val updateBusy by UpdateInterruptGuard.busy.collectAsState()
                    val updateSnackbarHost = remember { SnackbarHostState() }
                    val updateMessage = stringResource(R.string.update_ready_message)
                    val updateAction = stringResource(R.string.update_restart_action)
                    LaunchedEffect(restartReady, updateBusy) {
                        if (restartReady && !updateBusy) {
                            val result = updateSnackbarHost.showSnackbar(
                                message = updateMessage,
                                actionLabel = updateAction,
                                duration = SnackbarDuration.Indefinite
                            )
                            if (result == SnackbarResult.ActionPerformed) updateController.completeUpdate()
                        }
                    }
                    Box(
                        modifier = Modifier.fillMaxSize(),
                        contentAlignment = Alignment.BottomCenter
                    ) {
                        SnackbarHost(
                            hostState = updateSnackbarHost,
                            modifier = Modifier.navigationBarsPadding().padding(bottom = 72.dp)
                        )
                    }
                }
            }
        }
    }

    // The app is already open (singleTop) and the YouTube app shared another link into it.
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleSharedText(intent)
    }

    /**
     * Android share-sheet target: the YouTube app's Share sends the link as text/plain (youtu.be, watch and
     * shorts links, usually with the title in front). A YouTube link is queued for the YouTube screen, which starts
     * the summary once the person is signed in; any other text just gets a short explanation.
     */
    private fun handleSharedText(intent: Intent?) {
        if (intent?.action != Intent.ACTION_SEND || intent.type?.startsWith("text/") != true) return
        val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)
        val match = YouTubeLink.find(text)
        // referrer is android-app://<package> when the sharing app is known; only the package name is sent.
        val fromApp = runCatching { referrer?.takeIf { it.scheme == "android-app" }?.host }.getOrNull()
        AnalyticsService.trackYoutubeShareTargetOpen(match?.kind, fromApp, signedIn = authManager.authToken.value != null)
        if (match == null) AnalyticsService.trackYoutubeLinkRejected("share_target", YouTubeLink.classifyRejection(text), text)
        // Handled: a second delivery of the same Intent (for example from Recents) must not start it again.
        intent.action = null
        if (match != null) {
            IncomingYouTubeLink.offer(applicationContext, match.url, IncomingYouTubeLink.SOURCE_SHARE)
        } else {
            Toast.makeText(this, R.string.youtube_share_not_a_link, Toast.LENGTH_LONG).show()
        }
    }

    override fun onResume() {
        super.onResume()
        updateController.onResume()
    }

    override fun onStart() {
        super.onStart()
        AnalyticsService.startSession()
    }

    override fun onStop() {
        super.onStop()
        AnalyticsService.endSession()
    }
}