package com.kreativekoala.scribeai.retention

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext

/**
 * Asks for the Android 13+ notification permission in context. The app never asks at first run: call the returned
 * function only from a tap the person made for a reason that needs notifications (for example "Notify me about new videos").
 *
 * - Below Android 13, or when notifications are already allowed, [onResult] gets `true` at once and nothing is shown.
 * - Otherwise the system prompt is shown. If the person said no before and Android no longer shows the prompt, [onResult]
 *   gets `false` straight away; the feature should then say how to enable notifications in the phone's settings.
 *
 * Events: `rt_notification_permission_asked`, `rt_notification_permission_granted`, `rt_notification_permission_denied`,
 * each with `source`.
 */
@Composable
fun rememberNotificationPermissionRequest(source: NotificationSource, onResult: (Boolean) -> Unit = {}): () -> Unit {
    val context = LocalContext.current
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        trackFeature("notification_permission", if (granted) "granted" else "denied", extra = mapOf("source" to source.id))
        onResult(granted)
    }
    return remember(launcher, source) {
        {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || NotificationBudget.notificationsAllowed(context)) {
                onResult(true)
            } else {
                trackFeature("notification_permission", "asked", extra = mapOf("source" to source.id))
                launcher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }
}
