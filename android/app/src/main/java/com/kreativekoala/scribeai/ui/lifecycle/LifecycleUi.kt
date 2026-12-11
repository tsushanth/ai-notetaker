package com.kreativekoala.scribeai.ui.lifecycle

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.lifecycle.ConsentPrompt
import com.kreativekoala.scribeai.lifecycle.FeedbackLimits
import com.kreativekoala.scribeai.lifecycle.FeedbackPrompts
import com.kreativekoala.scribeai.lifecycle.LifecycleReporter
import kotlinx.coroutines.delay

/** Pause between a failure and the question, so the person sees the app's own error first. */
private const val QUESTION_DELAY_MS = 1_500L

/**
 * The consent screen, or (when [manage] is true) the same text opened from the menu so the person can turn the record on or off.
 * Both buttons have equal weight. Nothing is stored or sent before Allow. Draws nothing while the feature is off.
 */
@Composable
fun LifecycleConsentHost(manage: Boolean, onManageClosed: () -> Unit) {
    val due by LifecycleReporter.consentPrompt.collectAsState()
    val granted by LifecycleReporter.granted.collectAsState()
    val featureOn by LifecycleReporter.featureOnFlow.collectAsState()
    if (!featureOn) return
    val asking = due != ConsentPrompt.NONE
    if (!asking && !manage) return

    AlertDialog(
        // The first-run question cannot be dismissed by tapping outside: it needs an answer. The menu copy can be closed.
        onDismissRequest = { if (!asking) onManageClosed() },
        properties = DialogProperties(dismissOnBackPress = !asking, dismissOnClickOutside = !asking),
        title = { Text(stringResource(R.string.lifecycle_consent_title)) },
        text = { Column(Modifier.verticalScroll(rememberScrollState())) { Text(stringResource(R.string.lifecycle_consent_body)) } },
        confirmButton = {
            if (!asking && granted) {
                TextButton(onClick = { LifecycleReporter.setConsent(false); onManageClosed() }) { Text(stringResource(R.string.lifecycle_consent_turn_off)) }
            } else {
                TextButton(onClick = { LifecycleReporter.setConsent(true); onManageClosed() }) { Text(stringResource(R.string.lifecycle_consent_allow)) }
            }
        },
        dismissButton = {
            if (!asking && granted) {
                TextButton(onClick = onManageClosed) { Text(stringResource(R.string.close)) }
            } else {
                TextButton(onClick = { LifecycleReporter.setConsent(false); onManageClosed() }) { Text(stringResource(R.string.lifecycle_consent_decline)) }
            }
        },
    )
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
