package com.kreativekoala.scribeai.utils

import android.app.Activity
import com.kreativekoala.paywallkit.manager.PromoCodeManager
import android.content.Context
import android.util.Log
import android.widget.Toast
import com.kreativekoala.scribeai.R
import com.android.billingclient.api.*
import com.kreativekoala.scribeai.data.api.RetrofitClient
import com.kreativekoala.scribeai.data.models.AccessStatusData
import com.kreativekoala.scribeai.data.models.SubscriptionEventRequest
import com.kreativekoala.scribeai.data.models.SubscriptionSyncRequest
import com.kreativekoala.scribeai.data.models.WinbackEventRequest
import com.kreativekoala.scribeai.service.FacebookSDKHelper
import com.kreativekoala.scribeai.service.TikTokHelper
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.*

/** The server's answer about Pro is for one account. False before the first sign-in of this run, when nothing is known yet. */
internal fun isOtherAccount(before: String?, now: String?): Boolean = before != null && before != now

/** What the server said about a purchase this phone presented (POST /api/subscriptions/sync). */
enum class SyncOutcome { OK, LINKED_TO_OTHER_ACCOUNT, NOT_VERIFIED, FAILED, NOT_SIGNED_IN }

/** Server error code -> outcome. 409 PURCHASE_LINKED_TO_OTHER_ACCOUNT: one Play purchase belongs to one ScribeAI account. */
internal fun syncOutcomeFor(httpCode: Int, errorBody: String?): SyncOutcome = when {
    httpCode in 200..299 -> SyncOutcome.OK
    httpCode == 409 && errorBody?.contains("PURCHASE_LINKED_TO_OTHER_ACCOUNT") == true -> SyncOutcome.LINKED_TO_OTHER_ACCOUNT
    httpCode == 403 -> SyncOutcome.NOT_VERIFIED
    else -> SyncOutcome.FAILED
}

/** Play's obfuscatedAccountId: the account id, when it is one Play accepts (at most 64 characters). */
internal fun obfuscatedAccountIdFor(userId: String?): String? = userId?.takeIf { it.isNotBlank() && it.length <= 64 }

class SubscriptionManager(private val context: Context) {

    companion object {
        private const val TAG = "SubscriptionManager"

        const val MONTHLY_SUB_ID = "scribe_ai_monthly"
        const val YEARLY_SUB_ID = "scribe_ai_yearly"

        private const val PREFS_NAME = "scribe_ai_prefs"
        private const val KEY_LIFETIME_NOTEBOOKS = "lifetime_notebooks_created"
        // Old versions stored a device id derived from the Android ID here; it is no longer used or sent. Removed on startup.
        private const val LEGACY_KEY_DEVICE_ID = "device_id"
        private const val KEY_IS_SUBSCRIBED = "is_subscribed"
        // Set true whenever the server confirms ANY active access (subscription,
        // trial, server-granted). Used by the Retrofit interceptor to decide
        // whether to send the rate-limit bypass header.
        private const val KEY_HAS_ACCESS = "has_access"
    }

    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).also {
        if (it.contains(LEGACY_KEY_DEVICE_ID)) it.edit().remove(LEGACY_KEY_DEVICE_ID).apply()
    }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var authManager: AuthManager? = null
    private var account: String? = null
    @Volatile private var lastPurchaseToken: String? = null

    private val isoFormatter = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
        timeZone = TimeZone.getTimeZone("UTC")
    }

    // ── Public state ──────────────────────────────────────────────────────────

    private val _subscriptionState = MutableStateFlow<SubscriptionState>(SubscriptionState.Unknown)
    val subscriptionState: StateFlow<SubscriptionState> = _subscriptionState.asStateFlow()

    /** ProductDetails for each subscription (replaces RC Package list) */
    private val _products = MutableStateFlow<List<ProductDetails>>(emptyList())
    val products: StateFlow<List<ProductDetails>> = _products.asStateFlow()

    private val _serverAccessStatus = MutableStateFlow<AccessStatusData?>(null)
    val serverAccessStatus: StateFlow<AccessStatusData?> = _serverAccessStatus.asStateFlow()

    // ── Sealed states ─────────────────────────────────────────────────────────

    sealed class SubscriptionState {
        object Unknown : SubscriptionState()
        object Free : SubscriptionState()
        data class Subscribed(val type: SubscriptionType, val expiryDate: Long?) : SubscriptionState()
        object Loading : SubscriptionState()
    }

    enum class SubscriptionType { MONTHLY, YEARLY }

    // ── BillingClient ─────────────────────────────────────────────────────────

    private val purchasesUpdatedListener = PurchasesUpdatedListener { billingResult, purchases ->
        if (billingResult.responseCode == BillingClient.BillingResponseCode.OK && purchases != null) {
            scope.launch {
                for (purchase in purchases) {
                    handlePurchase(purchase)
                }
            }
        } else if (billingResult.responseCode != BillingClient.BillingResponseCode.USER_CANCELED) {
            if (winbackPending) { winbackPending = false; reportWinback("purchase_failed", mapOf("code" to billingResult.responseCode.toString())) }
            Log.e(TAG, "Purchase failed: ${billingResult.debugMessage}")
            reportBillingFailure("Purchase failed", billingResult.responseCode) // i18n-ok
        } else if (winbackPending) {
            // Closed Google Play's sheet without buying.
            winbackPending = false
            reportWinback("offer_dismissed", mapOf("where" to "play_sheet"))
        }
    }

    private val billingClient: BillingClient = BillingClient.newBuilder(context)
        .setListener(purchasesUpdatedListener)
        .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
        .build()

    // ── Init ──────────────────────────────────────────────────────────────────

    fun setAuthManager(am: AuthManager) { authManager = am }

    fun initialize(onReady: () -> Unit = {}) {
        if (prefs.getBoolean(KEY_IS_SUBSCRIBED, false)) {
            _subscriptionState.value = SubscriptionState.Subscribed(SubscriptionType.MONTHLY, null)
        } else {
            _subscriptionState.value = SubscriptionState.Loading
        }

        billingClient.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {
                if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                    scope.launch {
                        queryProducts()
                        checkExistingSubscriptions()
                        withContext(Dispatchers.Main) { onReady() }
                    }
                } else {
                    Log.e(TAG, "Billing setup failed: ${result.debugMessage}")
                    withContext(scope, Dispatchers.Main) { onReady() }
                }
            }
            override fun onBillingServiceDisconnected() {
                Log.w(TAG, "Billing service disconnected")
            }
        })
    }

    private fun withContext(scope: CoroutineScope, dispatcher: CoroutineDispatcher, block: () -> Unit) {
        scope.launch(dispatcher) { block() }
    }

    private suspend fun queryProducts() {
        val params = QueryProductDetailsParams.newBuilder()
            .setProductList(
                listOf(MONTHLY_SUB_ID, YEARLY_SUB_ID).map { id ->
                    QueryProductDetailsParams.Product.newBuilder()
                        .setProductId(id)
                        .setProductType(BillingClient.ProductType.SUBS)
                        .build()
                }
            ).build()

        val result = billingClient.queryProductDetails(params)
        if (result.billingResult.responseCode == BillingClient.BillingResponseCode.OK) {
            _products.value = result.productDetailsList ?: emptyList()
            Log.d(TAG, "Products loaded: ${_products.value.size}")
        } else {
            Log.e(TAG, "queryProductDetails failed: ${result.billingResult.debugMessage}")
        }
    }

    fun checkExistingSubscriptions() {
        scope.launch {
            val params = QueryPurchasesParams.newBuilder()
                .setProductType(BillingClient.ProductType.SUBS)
                .build()
            val result = billingClient.queryPurchasesAsync(params)
            val activePurchases = result.purchasesList.filter {
                it.purchaseState == Purchase.PurchaseState.PURCHASED
            }
            if (activePurchases.isNotEmpty()) {
                val purchase = activePurchases.first()
                val productId = purchase.products.firstOrNull() ?: ""
                lastPurchaseToken = purchase.purchaseToken
                updateSubscriptionState(productId, purchase.purchaseTime)
                acknowledgePurchaseIfNeeded(purchase)
            } else {
                _subscriptionState.value = SubscriptionState.Free
                prefs.edit().putBoolean(KEY_IS_SUBSCRIBED, false).apply()
            }
        }
    }

    private suspend fun handlePurchase(purchase: Purchase) {
        if (purchase.purchaseState != Purchase.PurchaseState.PURCHASED) return
        val productId = purchase.products.firstOrNull() ?: return
        acknowledgePurchaseIfNeeded(purchase)
        lastPurchaseToken = purchase.purchaseToken
        updateSubscriptionState(productId, purchase.purchaseTime, sync = false)

        if (winbackPending) {
            winbackPending = false
            reportWinback("offer_accepted", mapOf("product" to productId))
        }
        val price = getFormattedPrice(productId)
        val currency = getPriceCurrencyCode(productId)
        AnalyticsService.trackSubscriptionBilled(productId, price, currency)
        FirebaseAnalyticsHelper.logPurchaseCompleted(productId, getRawPrice(productId))
        TikTokHelper.trackEvent("purchase_success")
        FacebookSDKHelper.logPurchase(getRawPrice(productId), getPriceCurrencyCode(productId), productId)
        // Trial-start is a distinct Meta event used for funnel-stage optimization
        // and LTV cohorting. Both SKUs ship with a 3-day free trial. The dedupe
        // inside the helper ensures we only fire once per (install, product) —
        // Google Play sends Purchase events for both trial accept AND renewals.
        FacebookSDKHelper.logTrialStartedOnce(productId)
        // PaywallKit conversion telemetry — mirrors VibeBuild Android. Lets the
        // PaywallKit-API/Supabase paywall_events table see real Android purchases
        // (not just button-taps), so we can reconcile against ASC/Play sales.
        com.kreativekoala.paywallkit.manager.PaywallManager.trackEvent(
            appId = "scribeai",
            placement = "play_billing_confirmed",
            templateId = "default",
            event = "purchased",
            productId = productId,
        )
        // Rating peak — Apple/Google guidance is to ask after success moments.
        // The helper dedupes (1 prompt every 7d, never if user already rated).
        InAppReviewHelper.recordSuccessfulAction()
        scope.launch {
            kotlinx.coroutines.delay(1500)
            InAppReviewHelper.checkAndShowPromptIfEligible()
        }
        PromoCodeManager.clearAfterConversion()
        val outcome = syncNow(productId, purchase.orderId, purchase.purchaseTime, purchase.purchaseToken)
        if (outcome == SyncOutcome.LINKED_TO_OTHER_ACCOUNT) {
            withContext(Dispatchers.Main) {
                Toast.makeText(context, context.getString(R.string.pro_linked_other_account), Toast.LENGTH_LONG).show()
            }
        }
    }

    private suspend fun acknowledgePurchaseIfNeeded(purchase: Purchase) {
        if (!purchase.isAcknowledged) {
            val ackParams = AcknowledgePurchaseParams.newBuilder()
                .setPurchaseToken(purchase.purchaseToken)
                .build()
            val result = billingClient.acknowledgePurchase(ackParams)
            if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                Log.d(TAG, "Purchase acknowledged: ${purchase.orderId}")
            } else {
                // Google refunds a purchase that is never acknowledged.
                reportBillingFailure("Purchase acknowledge failed", result.responseCode) // i18n-ok
            }
        }
    }

    private fun updateSubscriptionState(productId: String, purchaseTimeMs: Long? = null, sync: Boolean = true) {
        val type = when {
            productId.contains("yearly") || productId.contains("annual") -> SubscriptionType.YEARLY
            else -> SubscriptionType.MONTHLY
        }
        _subscriptionState.value = SubscriptionState.Subscribed(type, purchaseTimeMs)
        prefs.edit()
            .putBoolean(KEY_IS_SUBSCRIBED, true)
            .putBoolean(KEY_HAS_ACCESS, true)
            .apply()
        Log.d(TAG, "Subscription active: $productId, type=$type")
        if (sync) syncWithServer(productId)
    }

    private fun reportBillingFailure(what: String, responseCode: Int) {
        if (ReportRules.shouldReportBilling(responseCode)) {
            ErrorReportingService.reportError(ErrorReportingService.UserFlow.PURCHASE, "$what: billing response $responseCode") // i18n-ok
        }
    }

    // ── Purchase flow ─────────────────────────────────────────────────────────

    fun launchSubscriptionFlow(
        activity: Activity,
        productId: String,
        onSuccess: () -> Unit = {},
        onError: (String) -> Unit = {}
    ) {
        val productDetails = _products.value.find { it.productId == productId }
        if (productDetails == null) {
            Log.e(TAG, "ProductDetails not found for $productId")
            ErrorReportingService.reportError(ErrorReportingService.UserFlow.PURCHASE, "Product not loaded: $productId") // i18n-ok
            onError("Product not found")
            return
        }

        val offerToken = standardOffer(productDetails)?.offerToken
        if (offerToken == null) {
            Log.e(TAG, "No base plan or trial offer returned for $productId")
            ErrorReportingService.reportError(ErrorReportingService.UserFlow.PURCHASE, "No standard offer: $productId") // i18n-ok
            onError("Product not found")
            return
        }
        val productDetailsParams = BillingFlowParams.ProductDetailsParams.newBuilder()
            .setProductDetails(productDetails)
            .setOfferToken(offerToken)
            .build()

        val builder = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(listOf(productDetailsParams))
        // The purchase carries the buyer's account id, so the server can tell which account bought it (and refuse any other).
        obfuscatedAccountIdFor(authManager?.getCurrentUserId() ?: account)?.let { builder.setObfuscatedAccountId(it) }
        val params = builder.build()

        val result = billingClient.launchBillingFlow(activity, params)
        if (result.responseCode != BillingClient.BillingResponseCode.OK) {
            Log.e(TAG, "launchBillingFlow failed: ${result.debugMessage}")
            reportBillingFailure("Billing screen did not open", result.responseCode) // i18n-ok
            onError(result.debugMessage)
        }
        // Success is handled by PurchasesUpdatedListener → handlePurchase → updateSubscriptionState
        // onSuccess called after state update would need a listener; for now paywall dismisses via state
    }

    fun restorePurchases(onSuccess: () -> Unit = {}, onError: (String) -> Unit = {}) {
        scope.launch {
            val params = QueryPurchasesParams.newBuilder()
                .setProductType(BillingClient.ProductType.SUBS)
                .build()
            val result = billingClient.queryPurchasesAsync(params)
            val activePurchases = result.purchasesList.filter {
                it.purchaseState == Purchase.PurchaseState.PURCHASED
            }
            if (activePurchases.isNotEmpty()) {
                val purchase = activePurchases.first()
                val productId = purchase.products.firstOrNull() ?: ""
                acknowledgePurchaseIfNeeded(purchase)
                lastPurchaseToken = purchase.purchaseToken
                updateSubscriptionState(productId, purchase.purchaseTime, sync = false)
                // Wait for the server: it decides whether this account gets Pro from this purchase.
                val outcome = syncNow(productId, purchase.orderId, purchase.purchaseTime, purchase.purchaseToken)
                withContext(Dispatchers.Main) {
                    if (outcome == SyncOutcome.LINKED_TO_OTHER_ACCOUNT) onError(context.getString(R.string.pro_linked_other_account))
                    else onSuccess()
                }
            } else {
                withContext(Dispatchers.Main) { onError(context.getString(R.string.pro_nothing_to_restore)) }
            }
        }
    }

    // ── State helpers ─────────────────────────────────────────────────────────

    fun isSubscribed(): Boolean =
        _subscriptionState.value is SubscriptionState.Subscribed ||
                prefs.getBoolean(KEY_IS_SUBSCRIBED, false)

    /** The account that is signed in now, or null. Called on the main thread. */
    fun identify(userId: String?) {
        if (isOtherAccount(account, userId)) {
            // Drop what the server said about the previous account. A Google Play subscription on this phone stays.
            _serverAccessStatus.value = null
            val playSubscription = prefs.getBoolean(KEY_IS_SUBSCRIBED, false)
            if (!playSubscription) _subscriptionState.value = SubscriptionState.Free
            prefs.edit().putBoolean(KEY_HAS_ACCESS, playSubscription).apply()
        }
        account = userId
        if (userId != null) refreshAccessStatus()
    }

    fun cleanup() {
        billingClient.endConnection()
        scope.cancel()
    }

    // ── Offers ────────────────────────────────────────────────────────────────

    /**
     * The offer the normal Go Pro screen sells: the plan's intended trial, else its base plan ([StandardOffer]). Never a
     * promo, win-back or retention offer, whatever order Google Play returns them in.
     */
    fun standardOffer(details: ProductDetails): ProductDetails.SubscriptionOfferDetails? =
        StandardOffer.pick(details.productId, details.subscriptionOfferDetails.orEmpty(), { it.basePlanId }, { it.offerId })

    private fun candidates(details: ProductDetails): List<WinbackOffer.Candidate> =
        details.subscriptionOfferDetails.orEmpty().map { o ->
            WinbackOffer.Candidate(
                offerId = o.offerId,
                offerToken = o.offerToken,
                tags = o.offerTags,
                phases = o.pricingPhases.pricingPhaseList.map { WinbackOffer.Phase(it.priceAmountMicros, it.billingPeriod, it.formattedPrice) }
            )
        }

    /** The win-back offer's free days and later price, or null when Google Play did not return it here. */
    fun winbackTerms(): WinbackOffer.Terms? =
        _products.value.find { it.productId == WinbackOffer.PRODUCT_ID }?.let { WinbackOffer.pick(candidates(it)) }

    /** Whether the server offers this account the win-back offer now. False when signed out, offline or on any error. */
    suspend fun isWinbackEligible(): Boolean = try {
        val token = authManager?.getFreshToken()
        if (token == null) false
        else RetrofitClient.apiService.getWinbackEligibility("Bearer $token").body()?.let { it.success && it.eligible && it.offerTag == WinbackOffer.TAG } == true
    } catch (e: Exception) {
        Log.w(TAG, "Win-back eligibility check failed", e)
        false
    }

    /** Tells the server a step of the win-back offer (offer_shown, offer_clicked, offer_accepted, offer_dismissed, purchase_failed). */
    fun reportWinback(event: String, props: Map<String, String>? = null) {
        scope.launch {
            try {
                val token = authManager?.getFreshToken() ?: return@launch
                RetrofitClient.apiService.recordWinbackEvent("Bearer $token", WinbackEventRequest(event, props))
            } catch (e: Exception) { Log.w(TAG, "Win-back event not sent", e) }
        }
    }

    @Volatile private var winbackPending = false

    /**
     * Opens Google Play's purchase screen for the win-back offer. The offer was chosen for this account by our server, so it
     * is marked personalized (EU consumer law: Google Play then tells the buyer the price was personalized). False when it
     * could not be opened.
     */
    fun launchWinbackFlow(activity: Activity): Boolean {
        val details = _products.value.find { it.productId == WinbackOffer.PRODUCT_ID } ?: return false
        val terms = WinbackOffer.pick(candidates(details)) ?: return false
        val builder = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(
                listOf(BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(details).setOfferToken(terms.offerToken).build())
            )
            .setIsOfferPersonalized(true)
        obfuscatedAccountIdFor(authManager?.getCurrentUserId() ?: account)?.let { builder.setObfuscatedAccountId(it) }
        winbackPending = true
        val result = billingClient.launchBillingFlow(activity, builder.build())
        if (result.responseCode != BillingClient.BillingResponseCode.OK) {
            winbackPending = false
            reportBillingFailure("Billing screen did not open", result.responseCode) // i18n-ok
            reportWinback("purchase_failed", mapOf("code" to result.responseCode.toString()))
            return false
        }
        return true
    }

    // ── Price helpers ─────────────────────────────────────────────────────────

    fun getFormattedPrice(productId: String): String =
        _products.value.find { it.productId == productId }
            ?.let(::standardOffer)
            ?.pricingPhases?.pricingPhaseList?.lastOrNull()
            ?.formattedPrice ?: ""

    fun getPriceAmountMicros(productId: String): Long =
        _products.value.find { it.productId == productId }
            ?.let(::standardOffer)
            ?.pricingPhases?.pricingPhaseList?.lastOrNull()
            ?.priceAmountMicros ?: 0L

    fun getPriceCurrencyCode(productId: String): String =
        _products.value.find { it.productId == productId }
            ?.let(::standardOffer)
            ?.pricingPhases?.pricingPhaseList?.lastOrNull()
            ?.priceCurrencyCode ?: "USD"

    fun getRawPrice(productId: String): Double = getPriceAmountMicros(productId) / 1_000_000.0

    fun formatPrice(amount: Double, productId: String): String {
        val code = getPriceCurrencyCode(productId)
        return try {
            val fmt = NumberFormat.getCurrencyInstance()
            fmt.currency = Currency.getInstance(code)
            fmt.format(amount)
        } catch (e: Exception) { String.format("%.2f", amount) }
    }

    fun getYearlyPricePerMonth(): String {
        val micros = getPriceAmountMicros(YEARLY_SUB_ID)
        if (micros == 0L) return ""
        return formatPrice(micros / 12 / 1_000_000.0, YEARLY_SUB_ID)
    }

    fun getYearlyPricePerWeek(): String {
        val micros = getPriceAmountMicros(YEARLY_SUB_ID)
        if (micros == 0L) return ""
        return formatPrice(micros / 52 / 1_000_000.0, YEARLY_SUB_ID)
    }

    fun getSavingsPercentage(): Int {
        val monthly = getPriceAmountMicros(MONTHLY_SUB_ID)
        val yearly = getPriceAmountMicros(YEARLY_SUB_ID)
        if (monthly == 0L || yearly == 0L) return 0
        val yearlyIfMonthly = monthly * 12
        return ((yearlyIfMonthly - yearly).toDouble() / yearlyIfMonthly * 100).toInt()
    }

    fun arePricesLoaded(): Boolean =
        _products.value.isNotEmpty() &&
                getPriceAmountMicros(MONTHLY_SUB_ID) > 0 &&
                getPriceAmountMicros(YEARLY_SUB_ID) > 0

    // ── Usage counters ────────────────────────────────────────────────────────
    // ScribeAI is free for everyone except three Pro features (podcasts, infographics, meeting bot):
    // nothing here gates the rest of the app. The counter is kept only as a stored stat.

    fun getLifetimeNotebooksCreated(): Int = prefs.getInt(KEY_LIFETIME_NOTEBOOKS, 0)
    fun incrementLifetimeNotebooks() {
        prefs.edit().putInt(KEY_LIFETIME_NOTEBOOKS, getLifetimeNotebooksCreated() + 1).apply()
    }

    // ── Feature gates ─────────────────────────────────────────────────────────

    /**
     * True when the user may open the three Pro features (podcasts, infographics, meeting bot): an
     * active Play subscription on this device, or access the server reports for this account
     * (subscription bought elsewhere, or a server grant). The server stays the source of truth: it
     * still answers 402/403 if this is wrong, and the UI then shows the Go Pro screen.
     */
    fun hasProAccess(): Boolean {
        if (isSubscribed()) return true
        val s = _serverAccessStatus.value ?: return false
        return s.isSubscribed || s.isInTrial || s.features?.canGeneratePodcasts == true
    }

    // ── Server sync ───────────────────────────────────────────────────────────

    fun syncWithServer(productId: String? = null, orderId: String? = null, purchaseTimeMs: Long? = null) {
        scope.launch { syncNow(productId, orderId, purchaseTimeMs, lastPurchaseToken) }
    }

    /**
     * Present the Play purchase to the server, which asks Google and alone decides Pro. Older servers ignored the token;
     * this one refuses a purchase that belongs to another account (409): then this phone does not show Pro either.
     */
    suspend fun syncNow(productId: String? = null, orderId: String? = null, purchaseTimeMs: Long? = null, purchaseToken: String? = lastPurchaseToken): SyncOutcome {
        try {
            val token = authManager?.getFreshToken() ?: return SyncOutcome.NOT_SIGNED_IN
            val resolvedProductId = productId ?: when ((_subscriptionState.value as? SubscriptionState.Subscribed)?.type) {
                SubscriptionType.YEARLY -> YEARLY_SUB_ID
                SubscriptionType.MONTHLY -> MONTHLY_SUB_ID
                else -> return SyncOutcome.FAILED
            }
            val request = SubscriptionSyncRequest(
                productId = resolvedProductId,
                platform = "android",
                status = if (isSubscribed()) "active" else "cancelled",
                transactionId = orderId,
                originalTransactionId = orderId,
                purchaseDate = purchaseTimeMs?.let { isoFormatter.format(Date(it)) },
                isTrial = false,
                autoRenewEnabled = true,
                priceAmount = getFormattedPrice(resolvedProductId).replace(Regex("[^0-9.]"), ""),
                priceCurrency = getPriceCurrencyCode(resolvedProductId),
                purchaseToken = purchaseToken
            )
            val response = RetrofitClient.apiService.syncSubscription("Bearer $token", request)
            val outcome = syncOutcomeFor(response.code(), if (response.isSuccessful) null else response.errorBody()?.string())
            when (outcome) {
                SyncOutcome.OK -> {
                    Log.d(TAG, "Subscription synced with server")
                    refreshAccessStatus()
                }
                SyncOutcome.LINKED_TO_OTHER_ACCOUNT -> {
                    // Pro from this purchase belongs to the account that bought it, not to the one signed in now.
                    Log.w(TAG, "Play purchase is linked to another account")
                    _subscriptionState.value = SubscriptionState.Free
                    prefs.edit().putBoolean(KEY_IS_SUBSCRIBED, false).apply()
                    refreshAccessStatus()
                }
                else -> if (response.code() != 401 && response.code() < 500) { // 5xx: the interceptor reports it
                    // 403 here means the server could not confirm a purchase the phone believes in.
                    ErrorReportingService.reportError(ErrorReportingService.UserFlow.PURCHASE, "Subscription sync refused: HTTP ${response.code()}") // i18n-ok
                }
            }
            return outcome
        } catch (e: Exception) {
            Log.e(TAG, "Error syncing subscription", e)
            ErrorReportingService.reportException(ErrorReportingService.UserFlow.PURCHASE, e)
            return SyncOutcome.FAILED
        }
    }

    fun refreshAccessStatus() {
        scope.launch {
            try {
                val askedFor = authManager?.getCurrentUserId()
                val token = authManager?.getFreshToken() ?: return@launch
                val response = RetrofitClient.apiService.getAccessStatus("Bearer $token")
                // A late answer about someone who has signed out is not for the person who is here now.
                if (isOtherAccount(askedFor, authManager?.getCurrentUserId())) return@launch
                if (response.isSuccessful) {
                    val accessData = response.body()?.data
                    _serverAccessStatus.value = accessData
                    val hasAccess = accessData?.isSubscribed == true ||
                            accessData?.isInTrial == true ||
                            accessData?.hasAccess == true
                    // Persist for cross-process readers (Retrofit interceptor reads
                    // this to decide whether to send the rate-limit bypass header).
                    prefs.edit().putBoolean(KEY_HAS_ACCESS, hasAccess).apply()
                    if (accessData?.isSubscribed == true || accessData?.isInTrial == true) {
                        val type = if (accessData.productId?.contains("yearly") == true) SubscriptionType.YEARLY else SubscriptionType.MONTHLY
                        _subscriptionState.value = SubscriptionState.Subscribed(type, null)
                    }
                }
            } catch (e: Exception) { Log.e(TAG, "Error refreshing access status", e) }
        }
    }

    fun recordSubscriptionEvent(eventType: String, productId: String? = null, reason: String? = null) {
        scope.launch {
            try {
                val token = authManager?.getFreshToken() ?: return@launch
                val request = SubscriptionEventRequest(
                    eventType = eventType, platform = "android", productId = productId,
                    priceAmount = productId?.let { getFormattedPrice(it).replace(Regex("[^0-9.]"), "") },
                    priceCurrency = productId?.let { getPriceCurrencyCode(it) }, reason = reason
                )
                RetrofitClient.apiService.recordSubscriptionEvent("Bearer $token", request)
            } catch (e: Exception) { Log.e(TAG, "Error recording subscription event", e) }
        }
    }
}
