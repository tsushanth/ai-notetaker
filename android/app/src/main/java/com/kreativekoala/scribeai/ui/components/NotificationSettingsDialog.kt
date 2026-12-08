package com.kreativekoala.scribeai.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.retention.NotificationBudget
import com.kreativekoala.scribeai.retention.NotificationSource
import com.kreativekoala.scribeai.ui.theme.Purple80
import com.kreativekoala.scribeai.ui.theme.TextPrimary
import com.kreativekoala.scribeai.ui.theme.TextSecondary

private fun sourceLabel(s: NotificationSource): Int = when (s) {
    NotificationSource.FOLLOW -> R.string.rt_settings_source_follow
    NotificationSource.DIGEST -> R.string.rt_settings_source_digest
}

/**
 * Menu > Notifications and suggestions. Reached only through a menu entry that HomeScreen shows when at least one
 * retention feature that can notify is switched on; a row appears only for sources whose feature flag is on.
 * Choices are stored on the device by [NotificationBudget].
 */
@Composable
fun NotificationSettingsDialog(onDismiss: () -> Unit) {
    val context = LocalContext.current
    val sources = remember { NotificationBudget.visibleSources() }
    var master by remember { mutableStateOf(NotificationBudget.isMasterEnabled(context)) }
    val perSource = remember { mutableStateOf(sources.associateWith { NotificationBudget.isSourceEnabled(context, it) }) }
    val allowed = remember { NotificationBudget.notificationsAllowed(context) }

    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { Icon(Icons.Default.Notifications, contentDescription = null, tint = Purple80) },
        title = { Text(stringResource(R.string.menu_notifications_suggestions)) },
        text = {
            // scrolls: in landscape or with large text the rows do not fit
            Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                SwitchRow(
                    label = stringResource(R.string.rt_settings_master),
                    help = stringResource(R.string.rt_settings_master_help),
                    checked = master,
                    onChange = { master = it; NotificationBudget.setMasterEnabled(context, it) },
                )
                Spacer(Modifier.height(8.dp))
                sources.forEach { s ->
                    SwitchRow(
                        label = stringResource(sourceLabel(s)),
                        help = null,
                        checked = perSource.value[s] ?: true,
                        enabled = master,
                        onChange = { perSource.value = perSource.value + (s to it); NotificationBudget.setSourceEnabled(context, s, it) },
                    )
                }
                Spacer(Modifier.height(12.dp))
                Text(stringResource(R.string.rt_settings_limits), fontSize = 13.sp, color = TextSecondary)
                if (!allowed) {
                    Spacer(Modifier.height(8.dp))
                    Text(stringResource(R.string.rt_settings_permission_missing), fontSize = 13.sp, color = TextSecondary)
                }
            }
        },
        confirmButton = {
            Button(onClick = onDismiss, colors = ButtonDefaults.buttonColors(containerColor = Purple80)) {
                Text(stringResource(R.string.ok))
            }
        },
    )
}

@Composable
private fun SwitchRow(label: String, help: String?, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
            Text(label, fontSize = 16.sp, color = TextPrimary)
            if (help != null) Text(help, fontSize = 13.sp, color = TextSecondary)
        }
        Switch(
            checked = checked,
            onCheckedChange = onChange,
            enabled = enabled,
            colors = SwitchDefaults.colors(checkedTrackColor = Purple80),
        )
    }
}
