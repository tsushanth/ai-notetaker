package com.kreativekoala.scribeai.ui.components

import android.app.Activity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import com.kreativekoala.scribeai.utils.InAppReviewHelper

/** Opens Google Play's review card when one is due. Draws nothing: no question or dialog of ours comes before it. */
@Composable
fun InAppReviewLauncher() {
    val pending by InAppReviewHelper.reviewPending.collectAsState()
    val activity = LocalContext.current as? Activity
    LaunchedEffect(pending, activity) {
        if (pending && activity != null) InAppReviewHelper.launchPendingReview(activity)
    }
}
