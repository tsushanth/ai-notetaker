package com.kreativekoala.scribeai.update

import android.app.Activity
import android.content.Context
import android.os.Build
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability
import com.google.android.play.core.ktx.requestAppUpdateInfo
import com.kreativekoala.scribeai.BuildConfig
import com.kreativekoala.scribeai.utils.AnalyticsService
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Google Play in-app update (flexible). Create one per [ComponentActivity] in onCreate (the result launcher must be registered
 * before the activity starts), call [onResume] from the activity's onResume, and show [restartReady] as a Restart snackbar.
 *
 * Does nothing unless the app was installed by Google Play, so debug and sideloaded builds are unaffected.
 * Play shows its own consent dialog; nothing downloads unless the user taps Update.
 */
class InAppUpdateController(
    private val activity: ComponentActivity,
    private val canInterrupt: () -> Boolean = { true },
    private val appUpdateManager: AppUpdateManager = AppUpdateManagerFactory.create(activity),
    private val clock: () -> Long = System::currentTimeMillis
) {
    private val prefs = activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val _restartReady = MutableStateFlow(false)

    /** True once a flexible update is fully downloaded and only needs a restart. */
    val restartReady: StateFlow<Boolean> = _restartReady.asStateFlow()

    private val launcher = activity.registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            // Flexible flow: RESULT_OK means the user tapped Update on Play's dialog and the download has begun.
            prefs.edit().putInt(KEY_ACCEPTED_VERSION, prefs.getInt(KEY_PENDING_VERSION, 0)).apply()
            track("update_accepted")
        }
        // RESULT_CANCELED (declined) or any other code (flow failed): nothing to record, the 7-day throttle already applies.
        prefs.edit().putInt(KEY_PENDING_VERSION, 0).apply()
    }

    private val installListener = InstallStateUpdatedListener { state ->
        when (state.installStatus()) {
            InstallStatus.DOWNLOADED -> {
                _restartReady.value = true
                track("update_downloaded")
            }
            InstallStatus.FAILED, InstallStatus.CANCELED -> _restartReady.value = false
            else -> Unit
        }
    }

    init {
        appUpdateManager.registerListener(installListener)
        activity.lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onDestroy(owner: LifecycleOwner) {
                appUpdateManager.unregisterListener(installListener)
            }
        })
        reportCompletionIfInstalled()
    }

    /** Call from the activity's onResume. Safe to call often: the policy throttles the prompt. */
    fun onResume() {
        if (!UpdatePromptPolicy.isPlayInstaller(installerPackage())) return
        activity.lifecycleScope.launch {
            val info = try {
                appUpdateManager.requestAppUpdateInfo()
            } catch (e: Exception) {
                Log.d(TAG, "Update check skipped: ${e.message}")
                return@launch
            }
            handle(info)
        }
    }

    /** Restart action of the snackbar. Installs the downloaded update and restarts the app. */
    fun completeUpdate() {
        appUpdateManager.completeUpdate()
    }

    private fun handle(info: AppUpdateInfo) {
        val action = UpdatePromptPolicy.decide(
            UpdatePromptPolicy.Input(
                installerPackage = installerPackage(),
                updateAvailable = info.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE,
                downloaded = info.installStatus() == InstallStatus.DOWNLOADED,
                flexibleAllowed = info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE),
                immediateAllowed = info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE),
                priority = info.updatePriority(),
                stalenessDays = info.clientVersionStalenessDays(),
                availableVersionCode = info.availableVersionCode(),
                lastPromptedVersion = prefs.getInt(KEY_LAST_VERSION, 0),
                lastPromptedAtMillis = prefs.getLong(KEY_LAST_AT, 0L),
                nowMillis = clock(),
                canInterrupt = canInterrupt()
            )
        )
        when (action) {
            UpdatePromptPolicy.Action.SHOW_RESTART -> _restartReady.value = true
            UpdatePromptPolicy.Action.START_FLEXIBLE -> start(info, AppUpdateType.FLEXIBLE)
            UpdatePromptPolicy.Action.START_IMMEDIATE -> start(info, AppUpdateType.IMMEDIATE)
            UpdatePromptPolicy.Action.NONE -> Unit
        }
    }

    private fun start(info: AppUpdateInfo, type: Int) {
        prefs.edit()
            .putInt(KEY_LAST_VERSION, info.availableVersionCode())
            .putLong(KEY_LAST_AT, clock())
            .putInt(KEY_PENDING_VERSION, info.availableVersionCode())
            .apply()
        track("update_prompt_shown")
        try {
            appUpdateManager.startUpdateFlowForResult(
                info,
                launcher,
                AppUpdateOptions.newBuilder(type).build()
            )
        } catch (e: Exception) {
            Log.w(TAG, "Could not start update flow: ${e.message}")
        }
    }

    /** After an accepted update the app restarts as the new version; report that once. */
    private fun reportCompletionIfInstalled() {
        val accepted = prefs.getInt(KEY_ACCEPTED_VERSION, 0)
        if (UpdatePromptPolicy.updateCompleted(accepted, BuildConfig.VERSION_CODE)) {
            prefs.edit().putInt(KEY_ACCEPTED_VERSION, 0).apply()
            track("update_completed")
        }
    }

    private fun installerPackage(): String? = try {
        if (Build.VERSION.SDK_INT >= 30) {
            activity.packageManager.getInstallSourceInfo(activity.packageName).installingPackageName
        } else {
            @Suppress("DEPRECATION")
            activity.packageManager.getInstallerPackageName(activity.packageName)
        }
    } catch (e: Exception) {
        null
    }

    /** Local analytics only: event name and the version code involved, nothing about the person. */
    private fun track(name: String) {
        AnalyticsService.trackEvent(name, mapOf("version_code" to BuildConfig.VERSION_CODE))
    }

    companion object {
        private const val TAG = "InAppUpdate"
        private const val PREFS_NAME = "inapp_update_prefs"
        private const val KEY_LAST_VERSION = "last_prompted_version"
        private const val KEY_LAST_AT = "last_prompted_at"
        private const val KEY_PENDING_VERSION = "pending_version"
        private const val KEY_ACCEPTED_VERSION = "accepted_version"
    }
}
