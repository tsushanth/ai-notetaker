package com.kreativekoala.scribeai.ui.lifecycle

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.lifecycle.ConsentPrompt
import com.kreativekoala.scribeai.lifecycle.FeedbackLimits
import com.kreativekoala.scribeai.lifecycle.FeedbackPrompts
import com.kreativekoala.scribeai.lifecycle.LifecycleReporter
import com.kreativekoala.scribeai.ui.theme.DarkSurfaceVariant
import com.kreativekoala.scribeai.ui.theme.TextPrimary
import com.kreativekoala.scribeai.ui.theme.TextSecondary
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalContext
import com.kreativekoala.scribeai.lifecycle.DeleteOutcome
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Pause between a failure and the question, so the person sees the app's own error first. */
private const val QUESTION_DELAY_MS = 1_500L

/**
 * The one-time notice, drawn as a card at the top of Home. It never blocks: nothing is covered and the app is usable around it.
 * Outside the EEA, UK and Switzerland it is information only (OK, or Turn off) and is shown once. Inside them, or when the country is
 * unknown, it asks (Allow / Not now), stays until the person chooses, and nothing is sent before Allow. Draws nothing while the
 * feature is off.
 */
@Composable
fun LifecycleNoticeHost(modifier: Modifier = Modifier) {
    val due by LifecycleReporter.consentPrompt.collectAsState()
    // The information-only notice stays until the person taps OK / Turn off, even though it counts as shown the moment it appears.
    // The latch lives in LifecycleReporter, not in composable state, so recomposing or recreating Home does not make it vanish.
    val open by LifecycleReporter.noticeOpen.collectAsState()
    val asking = due == ConsentPrompt.ASK || due == ConsentPrompt.REASK
    val informing = due == ConsentPrompt.NOTICE || open
    if (!asking && !informing) return
    if (!asking) LaunchedEffect(Unit) { LifecycleReporter.noticeShown() }

    Card(
        modifier = modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        colors = CardDefaults.cardColors(containerColor = DarkSurfaceVariant),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.lifecycle_notice_title), fontWeight = FontWeight.Bold, color = TextPrimary)
            Column(Modifier.heightIn(max = 220.dp).verticalScroll(rememberScrollState())) {
                Text(
                    stringResource(if (asking) R.string.lifecycle_notice_body_optin else R.string.lifecycle_notice_body),
                    style = MaterialTheme.typography.bodySmall, color = TextSecondary,
                )
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                if (asking) {
                    TextButton(onClick = { LifecycleReporter.setConsent(false) }) { Text(stringResource(R.string.feedback_prompt_not_now)) }
                    TextButton(onClick = { LifecycleReporter.setConsent(true) }) { Text(stringResource(R.string.lifecycle_consent_allow)) }
                } else {
                    TextButton(onClick = { LifecycleReporter.setConsent(false) }) { Text(stringResource(R.string.lifecycle_consent_turn_off)) }
                    TextButton(onClick = { LifecycleReporter.dismissNotice() }) { Text(stringResource(R.string.ok)) }
                }
            }
        }
    }
}

/** The menu entry "Anonymous usage data": the same text and a switch. Turning it off stops sending and deletes the on-phone record. */
@Composable
fun LifecycleSwitchDialog(onClose: () -> Unit) {
    val on by LifecycleReporter.granted.collectAsState()
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(R.string.menu_usage_data)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(stringResource(if (LifecycleReporter.optInRequired) R.string.lifecycle_notice_body_optin else R.string.lifecycle_notice_body))
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(stringResource(R.string.menu_usage_data), Modifier.weight(1f))
                    Switch(checked = on, onCheckedChange = { LifecycleReporter.setConsent(it) })
                }
                if (on) LifecycleDeleteSection()
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.close)) } },
    )
}

/**
 * "Delete my usage data": the install id (selectable, to copy or email us), a button, and a confirm step. On confirm the server deletes
 * everything held for that id and capture switches off on this phone (the switch above turns off with it). A failure changes nothing.
 * Shown only while capture is on, so it is hidden while the feature is off.
 */
@Composable
private fun LifecycleDeleteSection() {
    val installId = remember { LifecycleReporter.installId() } ?: return
    var confirm by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(stringResource(R.string.lifecycle_delete_subtitle), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
        SelectionContainer { Text(stringResource(R.string.lifecycle_delete_id, installId), style = MaterialTheme.typography.bodySmall, color = TextSecondary) }
        TextButton(onClick = { confirm = true }) { Text(stringResource(R.string.lifecycle_delete_title), color = MaterialTheme.colorScheme.error) }
    }
    if (confirm) {
        AlertDialog(
            onDismissRequest = { if (!busy) confirm = false },
            title = { Text(stringResource(R.string.lifecycle_delete_confirm_title)) },
            text = { SelectionContainer { Text(stringResource(R.string.lifecycle_delete_confirm_body, installId)) } },
            confirmButton = {
                TextButton(enabled = !busy, onClick = {
                    busy = true
                    // The toast is posted from this coroutine, not from composition: on success the section leaves the screen (capture is off).
                    scope.launch(Dispatchers.IO) {
                        val out = LifecycleReporter.deleteMyData()
                        val msg = if (out == DeleteOutcome.DELETED) R.string.lifecycle_delete_done else R.string.lifecycle_delete_failed
                        val app = context.applicationContext
                        Handler(Looper.getMainLooper()).post { Toast.makeText(app, app.getString(msg), Toast.LENGTH_LONG).show() }
                        busy = false
                        confirm = false
                    }
                }) { Text(stringResource(R.string.lifecycle_delete_confirm_ok)) }
            },
            dismissButton = { TextButton(enabled = !busy, onClick = { confirm = false }) { Text(stringResource(R.string.lifecycle_delete_cancel)) } },
        )
    }
}

/** Shows the pending question, if any: one question, an optional note, "Not now" and "Don't ask again". Draws nothing while the feature is off. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FeedbackPromptHost() {
    val handle by FeedbackPrompts.pending.collectAsState()
    val h = handle ?: return
    var visible by remember(h) { mutableStateOf(false) }
    LaunchedEffect(h) { delay(QUESTION_DELAY_MS); visible = true }
    if (!visible) return
    var chosen by remember(h) { mutableStateOf<String?>(null) }
    var note by remember(h) { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = { h.dismiss(); FeedbackPrompts.finished(h) },
        title = { Text(stringResource(h.form.question)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    h.form.options.forEach { o ->
                        FilterChip(selected = chosen == o.id, onClick = { chosen = o.id }, label = { Text(stringResource(o.label)) })
                    }
                }
                OutlinedTextField(
                    value = note, onValueChange = { note = it.take(FeedbackLimits.NOTE_MAX_CHARS) }, modifier = Modifier,
                    label = { Text(stringResource(R.string.feedback_prompt_note_hint)) },
                )
            }
        },
        confirmButton = {
            TextButton(enabled = chosen != null, onClick = {
                chosen?.let { h.answer(it, note.ifBlank { null }) }
                FeedbackPrompts.finished(h)
            }) { Text(stringResource(R.string.feedback_prompt_send)) }
        },
        dismissButton = {
            Column {
                TextButton(onClick = { h.dismiss(); FeedbackPrompts.finished(h) }) { Text(stringResource(R.string.feedback_prompt_not_now)) }
                TextButton(onClick = { h.dontAskAgain(); FeedbackPrompts.finished(h) }) { Text(stringResource(R.string.feedback_prompt_never)) }
            }
        },
    )
}
