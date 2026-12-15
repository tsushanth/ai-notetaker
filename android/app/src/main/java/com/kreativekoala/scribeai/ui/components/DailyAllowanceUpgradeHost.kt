package com.kreativekoala.scribeai.ui.components

import androidx.activity.compose.BackHandler
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.ui.screens.PaywallScreen
import com.kreativekoala.scribeai.utils.AnalyticsService
import com.kreativekoala.scribeai.utils.SubscriptionManager
import com.kreativekoala.scribeai.utils.UpgradePrompts

/**
 * Shown over the whole app when the server says a non-paying user has used the free daily allowance (see
 * FreeTierErrors.dailyLimitMessage): the server's message with "Go Pro" and "Not now". "Go Pro" opens the usual Go Pro
 * screen and records paywall_viewed with source "daily_allowance_<feature>". Any other daily limit never reaches here.
 */
@Composable
fun DailyAllowanceUpgradeHost(subscriptionManager: SubscriptionManager) {
    val offer by UpgradePrompts.pending.collectAsState()
    var paywallSource by remember { mutableStateOf<String?>(null) }

    val current = offer
    if (current != null) {
        if (subscriptionManager.hasProAccess()) {
            // The app already knows this user as Pro (for example a purchase the server has not seen yet): nothing to sell.
            LaunchedEffect(current) { UpgradePrompts.clear() }
        } else {
            LaunchedEffect(current) {
                AnalyticsService.trackEvent("daily_allowance_prompt_shown", mapOf("feature" to current.feature))
            }
            AlertDialog(
                onDismissRequest = { UpgradePrompts.clear() },
                text = { Text(current.message) },
                confirmButton = {
                    TextButton(onClick = {
                        UpgradePrompts.clear()
                        AnalyticsService.trackPaywallViewed(current.paywallSource)
                        paywallSource = current.paywallSource
                    }) { Text(stringResource(R.string.pro_go_pro)) }
                },
                dismissButton = {
                    TextButton(onClick = { UpgradePrompts.clear() }) { Text(stringResource(R.string.feedback_prompt_not_now)) }
                }
            )
        }
    }

    if (paywallSource != null) {
        BackHandler { paywallSource = null }
        PaywallScreen(
            subscriptionManager = subscriptionManager,
            onDismiss = { paywallSource = null },
            onSubscribe = { paywallSource = null }
        )
    }
}
