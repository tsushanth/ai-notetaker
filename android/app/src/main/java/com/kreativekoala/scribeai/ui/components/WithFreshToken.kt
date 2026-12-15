package com.kreativekoala.scribeai.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.ui.theme.TextSecondary
import com.kreativekoala.scribeai.utils.AuthManager

/**
 * For web pages that take the token in their address, which no interceptor can renew. [content] keeps the token it opened
 * with, so a later renewal does not reload the page under the person.
 */
@Composable
fun WithFreshToken(authManager: AuthManager, content: @Composable (token: String) -> Unit) {
    var token by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf(false) }
    var tries by remember { mutableIntStateOf(0) }
    LaunchedEffect(tries) {
        failed = false
        token = authManager.getFreshToken()
        failed = token == null
    }
    token?.let { content(it); return }
    Column(
        modifier = Modifier.fillMaxSize().padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically)
    ) {
        if (failed) {
            Text(stringResource(R.string.error_network), color = TextSecondary, textAlign = TextAlign.Center)
            Button(onClick = { tries++ }) { Text(stringResource(R.string.retry)) }
        } else {
            CircularProgressIndicator()
        }
    }
}
