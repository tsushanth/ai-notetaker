package com.kreativekoala.scribeai.ui.screens

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.VideoCall
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Podcasts
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import com.kreativekoala.paywallkit.models.PaywallProduct
import com.kreativekoala.scribeai.R
import com.kreativekoala.scribeai.ui.theme.Purple80
import com.kreativekoala.scribeai.utils.SubscriptionManager
import com.kreativekoala.scribeai.utils.WinbackOffer

// Turbo AI light-theme palette, observed on-device. Local to this screen only — the rest
// of the app is dark, so these are NOT added to ui/theme/Color.kt.
private val TurboLightBase = Color(0xFFF3F1F7)
private val TurboLightBlueWash = Color(0xFFDBE9FC)
private val TurboLightPinkWash = Color(0xFFFADBD8)
private val TurboLightTextPrimary = Color(0xFF26232F)
private val TurboLightTextSecondary = Color(0xFF6B6775)
private val TurboLightAccent = Color(0xFF8A5BD3)
private val TurboLightAccentLip = Color(0xFF7A4CC0)
/** The purchase button while the plans load. Material's default is see-through, which left white text on a pale page. */
internal val TurboLightAccentDisabled = Color(0xFF9F7DD2)
private val TurboLightCardBorder = Color(0xFFE4E0EC)
private val TurboLightIconTile = Color(0xFFEEE8FA)

/** The three Pro features: everything else in ScribeAI is free. */
enum class ProFeature { PODCAST, INFOGRAPHIC, MEETING_BOT }

private const val PLANS_TIMEOUT_MS = 8_000L

/** What the plan area of the Go Pro screen shows. The benefits are shown in every case. */
internal enum class PlansStatus { LOADING, READY, UNAVAILABLE }

internal fun plansStatus(planCount: Int, timedOut: Boolean): PlansStatus = when {
    planCount > 0 -> PlansStatus.READY
    timedOut -> PlansStatus.UNAVAILABLE
    else -> PlansStatus.LOADING
}

/**
 * The single "Go Pro" screen. It is only shown when someone opens a Pro feature (podcast, infographic,
 * meeting bot) without Pro; it is always dismissible. [feature] tells the user which feature they
 * opened. Prices come from Google Play Billing.
 */
@Composable
fun PaywallScreen(
    subscriptionManager: SubscriptionManager,
    onDismiss: () -> Unit,
    onSubscribe: () -> Unit,
    feature: ProFeature? = null
) {
    val context = LocalContext.current
    val activity = context as? Activity
    if (activity != null) DarkStatusBarIcons(activity)
    // The caller draws this over its own screen: without this, Back would leave that screen, or the app from Home.
    BackHandler(onBack = onDismiss)
    val products by subscriptionManager.products.collectAsState()
    val subscriptionState by subscriptionManager.subscriptionState.collectAsState()

    // Close by itself once a purchase (or restore) turns Pro on.
    LaunchedEffect(subscriptionState) {
        if (subscriptionState is SubscriptionManager.SubscriptionState.Subscribed) onSubscribe()
    }

    // Google Play can fail to return plans (no Play account, offline): say so and offer to ask again.
    var attempt by remember { mutableIntStateOf(0) }
    var timedOut by remember { mutableStateOf(false) }
    LaunchedEffect(products.isEmpty(), attempt) {
        timedOut = false
        if (products.isEmpty()) {
            // Reconnects to Google Play and asks for the plans again, as at app start.
            if (attempt > 0) subscriptionManager.initialize()
            kotlinx.coroutines.delay(PLANS_TIMEOUT_MS)
            timedOut = true
        }
    }

    val paywallProducts = products.map { details ->
        val productId = details.productId
        val offer = subscriptionManager.standardOffer(details)
        val phase = offer?.pricingPhases?.pricingPhaseList?.lastOrNull()
        val trialPhase = offer?.pricingPhases?.pricingPhaseList?.firstOrNull()
            ?.takeIf { it.priceAmountMicros == 0L }
        val trialDays = trialPhase?.billingCycleCount?.let {
            when {
                trialPhase.billingPeriod.contains("D") -> it
                trialPhase.billingPeriod.contains("W") -> it * 7
                else -> null
            }
        }
        PaywallProduct(
            id = productId,
            localizedPrice = phase?.formattedPrice ?: "",
            price = (phase?.priceAmountMicros ?: 0L) / 1_000_000.0,
            currencyCode = phase?.priceCurrencyCode ?: "USD",
            trialDays = trialDays,
            period = when {
                productId.contains("yearly") || productId.contains("annual") -> PaywallProduct.Period.YEARLY
                productId.contains("weekly") -> PaywallProduct.Period.WEEKLY
                else -> PaywallProduct.Period.MONTHLY
            }
        )
    }

    // Win-back offer: only when the server says this account is eligible now, and only if Google Play returned the offer here.
    var winback by remember { mutableStateOf<WinbackOffer.Terms?>(null) }
    LaunchedEffect(products) {
        if (winback == null && products.isNotEmpty() && subscriptionState !is SubscriptionManager.SubscriptionState.Subscribed) {
            val terms = subscriptionManager.winbackTerms()
            if (terms != null && subscriptionManager.isWinbackEligible()) {
                winback = terms
                subscriptionManager.reportWinback("offer_shown", mapOf("feature" to (feature?.name ?: "none")))
            }
        }
    }

    TurboPaywallContent(
        products = paywallProducts,
        winback = winback,
        onWinback = {
            if (activity != null) {
                subscriptionManager.reportWinback("offer_clicked")
                subscriptionManager.launchWinbackFlow(activity)
            }
        },
        plans = plansStatus(planCount = paywallProducts.size, timedOut = timedOut),
        feature = feature,
        onRetry = { attempt++ },
        onDismiss = onDismiss,
        onPurchase = { productId ->
            if (activity != null) {
                subscriptionManager.launchSubscriptionFlow(
                    activity = activity,
                    productId = productId,
                    onSuccess = { onSubscribe() },
                    onError = { /* handled by billing client listener */ }
                )
            }
        },
        onRestore = {
            subscriptionManager.restorePurchases(
                onSuccess = { onSubscribe() },
                onError = { message ->
                    Toast.makeText(context, message, Toast.LENGTH_LONG).show()
                }
            )
        }
    )
}

/** This screen is pale in every theme, so its status bar icons are dark; on leaving, they are put back as they were (Theme.kt). */
@Composable
private fun DarkStatusBarIcons(activity: Activity) {
    val view = LocalView.current
    DisposableEffect(activity, view) {
        val bars = WindowCompat.getInsetsController(activity.window, view)
        val before = bars.isAppearanceLightStatusBars
        bars.isAppearanceLightStatusBars = true
        onDispose { bars.isAppearanceLightStatusBars = before }
    }
}

/**
 * Benefits and plans scroll; the purchase button stays below them, always on screen. At the default font size on a 360 x 780 dp
 * phone everything down to the plans fits without scrolling. Line heights are set because the theme's default is 24 sp.
 */
@Composable
internal fun TurboPaywallContent(
    products: List<PaywallProduct>,
    winback: WinbackOffer.Terms? = null,
    onWinback: () -> Unit = {},
    plans: PlansStatus,
    feature: ProFeature?,
    onDismiss: () -> Unit,
    onPurchase: (String) -> Unit,
    onRestore: () -> Unit,
    onRetry: () -> Unit
) {
    val yearlyProduct = products.firstOrNull { it.period == PaywallProduct.Period.YEARLY }
    var selectedProductId by remember(products) {
        mutableStateOf(yearlyProduct?.id ?: products.firstOrNull()?.id ?: "")
    }

    val backgroundBrush = Brush.linearGradient(
        colors = listOf(TurboLightBlueWash, TurboLightBase, TurboLightPinkWash)
    )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(TurboLightBase)
            .background(backgroundBrush)
            // Status bar, navigation bar and cutout: text under them cannot be read, and taps there never reach the app.
            .windowInsetsPadding(WindowInsets.safeDrawing)
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
        ) {
            Spacer(modifier = Modifier.height(8.dp))

            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(Color.White)
                        .clickable { onDismiss() },
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Filled.Close,
                        contentDescription = stringResource(R.string.close),
                        tint = TurboLightTextPrimary,
                        modifier = Modifier.size(18.dp)
                    )
                }
                Text(
                    text = stringResource(R.string.pro_title),
                    color = TurboLightTextPrimary,
                    fontSize = 24.sp,
                    lineHeight = 30.sp,
                    fontWeight = FontWeight.Bold,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.weight(1f)
                )
                // As wide as the close button, so the title is centred on the screen.
                Spacer(modifier = Modifier.width(36.dp))
            }

            Spacer(modifier = Modifier.height(8.dp))

            if (feature != null) {
                Text(
                    text = stringResource(
                        when (feature) {
                            ProFeature.PODCAST -> R.string.pro_needed_podcast
                            ProFeature.INFOGRAPHIC -> R.string.pro_needed_infographic
                            ProFeature.MEETING_BOT -> R.string.pro_needed_meeting
                        }
                    ),
                    color = TurboLightTextPrimary,
                    fontSize = 15.sp,
                    lineHeight = 20.sp,
                    fontWeight = FontWeight.SemiBold,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(modifier = Modifier.height(4.dp))
            }

            Text(
                text = stringResource(R.string.pro_intro),
                color = TurboLightTextSecondary,
                fontSize = 13.sp,
                lineHeight = 18.sp,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth()
            )

            Spacer(modifier = Modifier.height(12.dp))

            if (winback != null) {
                WinbackCard(terms = winback, onStart = onWinback)
                Spacer(modifier = Modifier.height(12.dp))
            }

            Column(
                verticalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(20.dp))
                    .background(Color.White)
                    .border(BorderStroke(1.dp, TurboLightCardBorder), RoundedCornerShape(20.dp))
                    .padding(12.dp)
            ) {
                TurboFeatureRow(
                    icon = Icons.Filled.Podcasts,
                    title = stringResource(R.string.pro_feature_podcast),
                    subtitle = stringResource(R.string.pro_feature_podcast_desc)
                )
                TurboFeatureRow(
                    icon = Icons.Filled.Image,
                    title = stringResource(R.string.pro_feature_infographic),
                    subtitle = stringResource(R.string.pro_feature_infographic_desc)
                )
                TurboFeatureRow(
                    icon = Icons.Filled.VideoCall,
                    title = stringResource(R.string.pro_feature_meeting),
                    subtitle = stringResource(R.string.pro_feature_meeting_desc)
                )
                // What a free user who reached the daily allowance is promised ("Upgrade to Pro for more").
                TurboFeatureRow(
                    icon = Icons.Filled.Speed,
                    title = stringResource(R.string.pro_feature_limits),
                    subtitle = stringResource(R.string.pro_feature_limits_desc)
                )
            }

            Spacer(modifier = Modifier.height(12.dp))

            when (plans) {
                PlansStatus.LOADING -> CircularProgressIndicator(
                    color = Purple80,
                    modifier = Modifier
                        .align(Alignment.CenterHorizontally)
                        .padding(16.dp)
                )
                PlansStatus.UNAVAILABLE -> Text(
                    text = stringResource(R.string.pro_plans_unavailable),
                    color = TurboLightTextPrimary,
                    fontSize = 15.sp,
                    lineHeight = 20.sp,
                    textAlign = TextAlign.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 12.dp)
                )
                PlansStatus.READY -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    products.forEach { product ->
                        TurboPlanCard(
                            product = product,
                            monthlyEquivalent = if (product.period == PaywallProduct.Period.YEARLY) {
                                computeYearlyPerMonth(product)
                            } else null,
                            selected = product.id == selectedProductId,
                            onClick = { selectedProductId = product.id }
                        )
                    }
                }
            }

            val termsContext = LocalContext.current
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.Center
            ) {
                TextButton(onClick = onRestore) {
                    Text(stringResource(R.string.restore_purchases), color = TurboLightTextSecondary, fontSize = 13.sp)
                }
                TextButton(onClick = {
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(com.kreativekoala.scribeai.utils.LegalLinks.TERMS_URL))
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    try { termsContext.startActivity(intent) } catch (_: Exception) {}
                }) {
                    Text(stringResource(R.string.pro_terms), color = TurboLightTextSecondary, fontSize = 13.sp)
                }
            }
        }

        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 8.dp)
        ) {
            // The renewal terms stay next to the button that starts the subscription.
            if (plans == PlansStatus.READY) {
                Text(
                    text = stringResource(R.string.pro_cancel_anytime),
                    color = TurboLightTextSecondary,
                    fontSize = 12.sp,
                    lineHeight = 16.sp,
                    textAlign = TextAlign.Center
                )
                Spacer(modifier = Modifier.height(8.dp))
            }
            val retry = plans == PlansStatus.UNAVAILABLE
            Button(
                onClick = { if (retry) onRetry() else if (selectedProductId.isNotEmpty()) onPurchase(selectedProductId) },
                enabled = retry || selectedProductId.isNotEmpty(),
                shape = RoundedCornerShape(28.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = TurboLightAccent,
                    contentColor = Color.White,
                    disabledContainerColor = TurboLightAccentDisabled,
                    disabledContentColor = Color.White
                ),
                border = BorderStroke(3.dp, TurboLightAccentLip),
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 52.dp)
            ) {
                Text(
                    text = stringResource(if (retry) R.string.try_again else R.string.pro_go_pro),
                    fontSize = 17.sp,
                    fontWeight = FontWeight.Bold
                )
            }
        }
    }
}

/**
 * The win-back card: free days, the price charged after them, and that Google Play charges unless cancelled, next to the
 * button that opens Google Play's purchase screen for that offer. No question is asked before it.
 */
@Composable
internal fun WinbackCard(terms: WinbackOffer.Terms, onStart: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(TurboLightIconTile)
            .border(BorderStroke(2.dp, TurboLightAccent), RoundedCornerShape(20.dp))
            .padding(14.dp)
    ) {
        Text(
            text = stringResource(R.string.winback_title, terms.freeDays),
            color = TurboLightTextPrimary,
            fontSize = 16.sp,
            lineHeight = 20.sp,
            fontWeight = FontWeight.Bold
        )
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = stringResource(R.string.winback_terms, terms.freeDays, terms.price),
            color = TurboLightTextSecondary,
            fontSize = 12.sp,
            lineHeight = 16.sp
        )
        Spacer(modifier = Modifier.height(10.dp))
        Button(
            onClick = onStart,
            shape = RoundedCornerShape(24.dp),
            colors = ButtonDefaults.buttonColors(containerColor = TurboLightAccent, contentColor = Color.White),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 44.dp)
        ) {
            Text(text = stringResource(R.string.winback_start, terms.freeDays), fontSize = 15.sp, fontWeight = FontWeight.Bold)
        }
    }
}

@Composable
private fun TurboFeatureRow(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    subtitle: String
) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .size(32.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(TurboLightIconTile),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = TurboLightAccent,
                modifier = Modifier.size(18.dp)
            )
        }
        Spacer(modifier = Modifier.width(12.dp))
        Column {
            Text(
                text = title,
                color = TurboLightTextPrimary,
                fontSize = 14.sp,
                lineHeight = 18.sp,
                fontWeight = FontWeight.Bold
            )
            Text(
                text = subtitle,
                color = TurboLightTextSecondary,
                fontSize = 12.sp,
                lineHeight = 16.sp
            )
        }
    }
}

@Composable
private fun TurboPlanCard(
    product: PaywallProduct,
    monthlyEquivalent: String?,
    selected: Boolean,
    onClick: () -> Unit
) {
    // Only the monthly and yearly Play subscriptions exist.
    val periodLabel = stringResource(
        if (product.period == PaywallProduct.Period.YEARLY) R.string.plan_yearly else R.string.plan_monthly
    )

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(28.dp))
            .background(Color.White)
            .border(
                BorderStroke(if (selected) 2.dp else 1.dp, if (selected) TurboLightAccent else TurboLightCardBorder),
                RoundedCornerShape(28.dp)
            )
            .clickable { onClick() }
            .padding(horizontal = 18.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = periodLabel,
                color = TurboLightTextPrimary,
                fontSize = 16.sp,
                lineHeight = 20.sp,
                fontWeight = FontWeight.Bold
            )
            Text(
                text = product.localizedPrice + (monthlyEquivalent?.let { " (" + stringResource(R.string.per_month_format, it) + ")" } ?: ""),
                color = TurboLightTextSecondary,
                fontSize = 13.sp,
                lineHeight = 18.sp
            )
            product.trialDays?.let { days ->
                Text(
                    text = stringResource(R.string.pro_trial_format, days),
                    color = TurboLightAccent,
                    fontSize = 12.sp,
                    lineHeight = 16.sp,
                    fontWeight = FontWeight.Medium
                )
            }
        }
        Box(
            modifier = Modifier
                .size(22.dp)
                .clip(CircleShape)
                .background(if (selected) TurboLightAccent else Color.White)
                .border(BorderStroke(1.dp, TurboLightCardBorder), CircleShape),
            contentAlignment = Alignment.Center
        ) {
            if (selected) {
                Icon(
                    imageVector = Icons.Filled.Check,
                    contentDescription = null,
                    tint = Color.White,
                    modifier = Modifier.size(14.dp)
                )
            }
        }
    }
}

private fun computeYearlyPerMonth(product: PaywallProduct): String {
    if (product.price <= 0.0) return ""
    val perMonth = product.price / 12.0
    return try {
        val fmt = java.text.NumberFormat.getCurrencyInstance()
        fmt.currency = java.util.Currency.getInstance(product.currencyCode)
        fmt.format(perMonth)
    } catch (_: Exception) {
        String.format("%.2f", perMonth)
    }
}
