package com.kreativekoala.scribeai.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.ui.theme.TextPrimary
import com.kreativekoala.scribeai.ui.theme.TextSecondary

/**
 * A daily limit shown in place of content. It is not a failure: no red icon, no "Something went wrong" and no retry
 * (trying again cannot work until the limit resets). Only the message and one way out ([actionLabel], [onAction]).
 */
@Composable
fun DailyLimitNotice(
    message: String,
    actionLabel: String,
    onAction: () -> Unit,
    modifier: Modifier = Modifier
) {
    Column(
        modifier = modifier.fillMaxSize().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Icon(Icons.Default.Schedule, contentDescription = null, modifier = Modifier.size(48.dp), tint = TextSecondary)
        Spacer(Modifier.height(16.dp))
        Text(message, fontSize = 16.sp, lineHeight = 22.sp, color = TextPrimary, textAlign = TextAlign.Center)
        Spacer(Modifier.height(24.dp))
        OutlinedButton(onClick = onAction) { Text(actionLabel) }
    }
}

/** A message over content that stays as it is (a regenerate that did not happen): the text and OK. */
@Composable
fun GenerationNoticeDialog(message: String, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        text = { Text(message) },
        confirmButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.ok)) } }
    )
}
