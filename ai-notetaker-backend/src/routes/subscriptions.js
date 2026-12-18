const { verifyStripeWebhook, mapStripeStatus, stripePeriod, invoiceSubscriptionId, caseTag, isOwnScribeSubscription, STRIPE_PRICES } = require('../utils/stripeWebhook');
const express = require('express');
const { adminSecretMatches: secretsMatch } = require('../middleware/adminSecret');
const router = express.Router();
const { authenticate, optionalAuth } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errorHandler');
const { createClient } = require('@supabase/supabase-js');
const { logger } = require('../utils/logger');
const { reportFailure, reportCounted } = require('../utils/failureReporter');
const playVerify = require('../utils/playVerify');
const playPurchases = require('../services/playPurchases');
const { verifyPushRequest } = require('../utils/pubsubPushAuth');
const { decide, effectiveConfig, wouldRefuse, trustConfig, tokenHash, alreadyHas, PLATFORMS } = require('../utils/subscriptionTrust');
const { verifyAppleJws, AppleSignatureError } = require('../utils/appleJws');
const { cronAuth } = require('../middleware/cronAuth');
const { adminOnly } = require('../middleware/adminOnly');

// Stripe errors that are our/Stripe's fault (not a declined card or bad input): these page the owner.
function reportStripeFailure(flow, error) {
  const t = String(error && error.type || '');
  const userCaused = t === 'StripeCardError' || t === 'StripeInvalidRequestError' || t === 'StripeIdempotencyError';
  if (userCaused) return;
  reportFailure(flow, new Error(`Stripe ${flow === 'stripe_checkout' ? 'checkout' : 'sync'} failed`), { stripe_error_type: t || 'unknown', status: String(error && error.statusCode || 'unknown') });
}
const crypto = require('crypto');
const Stripe = require('stripe');
const { trackSubscriptionMetric, getServerTrialStatus } = require('../middleware/subscription');
const { getUserActiveRedemption } = require('../services/creatorService');
const { getOrCreateCustomer, findOpenSession, createSession, hasRunningSubscription, resolvePriceId, planForPriceId, listPlanPrices, cleanSource } = require('../utils/stripeCheckout');

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

// Initialize Stripe
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// Stripe Price IDs (STRIPE_PRICES) live in utils/stripeWebhook.js, next to the product check that uses them.

const SYNC_STATUSES = ['active', 'grace_period', 'cancelled', 'expired'];
const GRANTING = ['active', 'grace_period'];

/** Count what happened to a client's claim. Fixed messages, so the reporter groups them; no ids, tokens or amounts. */
function countTrust(outcome, platform, reason) {
  reportCounted('subscription_verify', `Subscription ${outcome}`, { platform: String(platform), reason: String(reason) });
}

/** A request for access that could not be verified: it may be a real buyer, so the owner is told each time. */
function reportRefused(platform, reason) {
  void reportFailure('subscription_verify', new Error('Subscription claim not verified (no access granted)'), { platform: String(platform), reason: String(reason) });
}

/**
 * Keep an unverifiable claim as 'pending' (grants nothing) when the account has no subscription worth keeping, so the
 * store's own signed message can activate it and a real buyer is not lost. Never touches a row that gives access.
 */
async function holdAsPending(userId, existing, claim) {
  const ended = !existing || ['pending', 'expired'].includes(existing.status)
    || (existing.status === 'cancelled' && !(Date.parse(existing.current_period_end) > Date.now()));
  if (!ended) return false;
  const row = {
    user_id: userId,
    product_id: String(claim.productId).slice(0, 200),
    platform: claim.platform,
    status: 'pending',
    original_transaction_id: claim.originalTransactionId ? String(claim.originalTransactionId).slice(0, 200) : null,
    current_period_end: null,
    updated_at: new Date().toISOString()
  };
  const { error } = existing
    ? await supabase.from('subscriptions').update(row).eq('user_id', userId)
    : await supabase.from('subscriptions').insert({ ...row, created_at: row.updated_at });
  if (error) logger.warn('Could not hold a subscription claim', { userId, error: error.message });
  return !error;
}

// ============================================
// Subscription Sync Endpoint (from iOS/Android client)
// ============================================
router.post('/sync', authenticate, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const {
    productId,
    platform,
    status,
    originalTransactionId,
    transactionId,
    expirationDate,
    purchaseDate,
    isTrial,
    trialEndDate,
    autoRenewEnabled,
    priceAmount,
    priceCurrency,
    purchaseToken: rawToken
  } = req.body;
  const purchaseToken = typeof rawToken === 'string' && rawToken && rawToken.length <= 4096 ? rawToken : null;

  logger.info('Subscription sync received', { userId, productId, status, platform });

  // Validate required fields
  if (!productId || !platform || !status) {
    return res.status(400).json({
      success: false,
      error: 'Missing required fields: productId, platform, status'
    });
  }

  if (!PLATFORMS.includes(platform) || !SYNC_STATUSES.includes(status)) {
    return res.status(400).json({ success: false, error: 'Unsupported platform or status' });
  }

  try {
    // Check if subscription exists for this user
    const { data: existingSubscription, error: fetchError } = await supabase
      .from('subscriptions')
      .select('*')
      .eq('user_id', userId)
      .single();

    const existing = existingSubscription && !fetchError ? existingSubscription : null;
    const grants = GRANTING.includes(status);
    const refuseLinked = (reason) => {
      // One purchase, one account: nothing is moved, and the other account keeps what it has.
      logger.warn('Play purchase belongs to another account', { userId, reason });
      countTrust('refused', platform, reason);
      return res.status(409).json({
        success: false,
        code: 'PURCHASE_LINKED_TO_OTHER_ACCOUNT',
        error: 'This Google Play subscription is linked to another ScribeAI account. Sign in with that account to use Pro.'
      });
    };
    const android = platform === 'android' && purchaseToken;
    if (android) {
      const owner = await playPurchases.ownerOf(supabase, tokenHash(purchaseToken));
      if (owner && owner !== userId) return refuseLinked('token_linked_other_account');
    }
    // Google is asked whatever the app says (a "cancelled" from the app does not outrank Google either).
    const verification = android ? await playVerify.verifySubscription({ purchaseToken, productId }) : null;
    if (verification && playPurchases.isAccountId(verification.accountId) && verification.accountId !== userId) {
      return refuseLinked('bought_by_other_account');
    }
    if (verification && ['entitled', 'not_entitled'].includes(verification.result)) {
      const { conflict } = await playPurchases.remember(supabase, { token: purchaseToken, userId, verification, source: 'sync' });
      if (conflict) return refuseLinked('token_linked_other_account');
      await playPurchases.ensureAcknowledged(supabase, purchaseToken, verification, { acknowledge: playVerify.acknowledge });
    } else if (verification?.result === 'unavailable' && playVerify.isConfigured()) {
      // Google could not be asked now: keep the token so the re-check and notifications can settle it.
      await playPurchases.remember(supabase, { token: purchaseToken, userId, verification, source: 'sync' }).catch((e) => logger.warn('Could not keep a Play token', { error: e.message }));
    }
    const config = effectiveConfig(trustConfig(), { playConfigured: playVerify.isConfigured() });
    if (config.downgraded && grants && platform === 'android') countTrust('enforcement waiting for the Play key', platform, config.downgraded);
    const trust = decide({ platform, status, productId, existing, verification, config });
    // Log mode: remember, on the account's own row, that enforcement would have refused this claim (read-only report; no effect on access).
    const preview = trust.action === 'accept' && !trust.verified && grants && wouldRefuse({ platform, status, productId, existing, verification });
    if (trust.action === 'refuse') {
      logger.warn('Subscription sync refused', { userId, productId, platform, reason: trust.reason });
      reportRefused(platform, trust.reason);
      // A token the store calls false is not kept.
      const pending = verification?.result === 'invalid' ? false : await holdAsPending(userId, existing, {
        productId, platform, originalTransactionId: originalTransactionId || transactionId
      });
      return res.status(403).json({
        success: false,
        code: 'PURCHASE_NOT_VERIFIED',
        pending,
        error: 'This purchase could not be verified with the store yet.'
      });
    }
    const isNewActivation = grants && !alreadyHas(existing, { productId, platform }); // true here only if verified or in log mode
    if (grants && !trust.verified && isNewActivation) countTrust('activated without store verification', platform, trust.reason);

    const subscriptionData = {
      user_id: userId,
      product_id: productId,
      platform: platform,
      status: status,
      original_transaction_id: originalTransactionId || transactionId,
      current_period_start: purchaseDate ? new Date(purchaseDate).toISOString() : new Date().toISOString(),
      current_period_end: expirationDate ? new Date(expirationDate).toISOString() : null,
      is_trial: isTrial || false,
      trial_end: trialEndDate ? new Date(trialEndDate).toISOString() : null,
      auto_renew_enabled: autoRenewEnabled !== false,
      price_amount: priceAmount || null,
      price_currency: priceCurrency || 'USD',
      updated_at: new Date().toISOString(),
      ...trust.patch
    };
    if (trust.verified) {
      if (verification.productId) subscriptionData.product_id = verification.productId; // Google's product, not the app's guess
      subscriptionData.metadata = {
        ...existing?.metadata,
        verified: true,
        verified_at: new Date().toISOString(),
        purchase_token_sha256: tokenHash(purchaseToken),
        play_state: verification.state,
        play_expires_at: verification.expiresAt
      };
      delete subscriptionData.metadata.would_refuse;
      delete subscriptionData.metadata.would_refuse_at;
      delete subscriptionData.metadata.would_refuse_reason;
    } else if (preview) {
      subscriptionData.metadata = { ...existing?.metadata, would_refuse: true, would_refuse_at: new Date().toISOString(), would_refuse_reason: String(trust.reason).slice(0, 40) };
    }
    if (!trust.verified && grants && existing?.metadata?.verified && !expirationDate) {
      // An unverified refresh must not erase an end date the store gave us.
      subscriptionData.current_period_end = existing.current_period_end ?? null;
    }

    let subscription;
    if (existingSubscription && !fetchError) {
      // Update existing subscription
      const { data, error } = await supabase
        .from('subscriptions')
        .update(subscriptionData)
        .eq('user_id', userId)
        .select()
        .single();

      if (error) throw error;
      subscription = data;
      logger.info('Subscription updated', { userId, subscriptionId: subscription.id });
    } else {
      // Insert new subscription
      subscriptionData.created_at = new Date().toISOString();
      const { data, error } = await supabase
        .from('subscriptions')
        .insert(subscriptionData)
        .select()
        .single();

      if (error) throw error;
      subscription = data;
      logger.info('Subscription created', { userId, subscriptionId: subscription.id });
    }

    // Log subscription event: only when something changed (the apps sync on every start)
    const eventType = isNewActivation && subscription.status === 'active'
      ? (isTrial ? 'trial_started' : 'subscription_started')
      : (status === 'cancelled' && existing?.status === 'active' ? 'subscription_cancelled' : null);
    if (eventType) await logSubscriptionEvent(userId, subscription.id, {
      eventType,
      platform,
      productId,
      transactionId,
      originalTransactionId: originalTransactionId || transactionId,
      priceAmount,
      priceCurrency,
      environment: process.env.NODE_ENV === 'production' ? 'production' : 'sandbox',
      metadata: { verified: trust.verified }
    });

    res.json({
      success: true,
      data: {
        subscriptionId: subscription.id,
        status: subscription.status,
        expiresAt: subscription.current_period_end
      }
    });
  } catch (error) {
    logger.error('Subscription sync failed', { error: error.message, userId });
    throw error;
  }
}));

// ============================================
// Get current subscription status
// ============================================
router.get('/status', authenticate, asyncHandler(async (req, res) => {
  const userId = req.userId;

  const { data: subscription, error } = await supabase
    .from('subscriptions')
    .select('*')
    .eq('user_id', userId)
    .single();

  if (error && error.code !== 'PGRST116') { // PGRST116 = not found
    throw error;
  }

  if (!subscription) {
    return res.json({
      success: true,
      data: {
        isSubscribed: false,
        status: 'none'
      }
    });
  }

  // Check if subscription is still valid
  const now = new Date();
  const expirationDate = subscription.current_period_end ? new Date(subscription.current_period_end) : null;
  const isActive = subscription.status === 'active' && (!expirationDate || expirationDate > now);

  res.json({
    success: true,
    data: {
      isSubscribed: isActive,
      status: subscription.status,
      productId: subscription.product_id,
      platform: subscription.platform,
      expiresAt: subscription.current_period_end,
      isTrial: subscription.is_trial,
      trialEndsAt: subscription.trial_end,
      autoRenewEnabled: subscription.auto_renew_enabled
    }
  });
}));

// ============================================
// Get full access status (subscription + trial + usage)
// This is the main endpoint clients should use to check access
// ============================================
router.get('/access', authenticate, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const { getSubscriptionStatus, linkCreatorByEmail, FREE_TIER_LIMITS } = require('../middleware/subscription');
  const { creatorLinkProof } = require('../utils/emailProof');
  const { legacyLimitsEnabled, getFreeTierConfig, freeExceptCostly, PRO_FEATURES } = require('../utils/freeTierPolicy');
  const legacyLimits = legacyLimitsEnabled();
  // Real subscription state stays in hasAccess/isSubscribed/isInTrial above; only the feature flags below follow FREE_EXCEPT_COSTLY.
  const freeExceptCostlyOn = freeExceptCostly();

  // A creator who registered on the website and then signed in with the same email gets linked here,
  // so the complimentary creator access below applies without a visit to the creator dashboard.
  // Only when this sign-in proves the address (Google, Apple, an emailed code or link): no proof, no link.
  await linkCreatorByEmail(userId, req.userEmail || (req.user && req.user.email), { proof: creatorLinkProof(req) });

  // Get comprehensive subscription status
  const status = await getSubscriptionStatus(userId);
  const paid = status.isSubscribed || status.isInTrial;
  // Pro = what the meeting bot / podcast / infographic gates accept (creator premium counts); with the flag off, today's paid-only rule
  const pro = freeExceptCostlyOn ? (paid || !!status.isCreator || !!status.isPaidThroughPeriod) : paid;

  // Get usage for current month
  const now = new Date();
  const monthYear = now.toISOString().slice(0, 7);

  const { data: usageRecords } = await supabase
    .from('usage_tracking')
    .select('feature_type')
    .eq('user_id', userId)
    .eq('month_year', monthYear);

  // Calculate usage counts
  const usage = {
    notes: 0,
    aiGenerations: 0,
    podcasts: 0
  };

  if (usageRecords) {
    usageRecords.forEach(record => {
      if (record.feature_type === 'note_created') usage.notes++;
      if (['summary', 'quiz', 'flashcards', 'chat', 'diagram'].includes(record.feature_type)) {
        usage.aiGenerations++;
      }
      if (record.feature_type === 'podcast') usage.podcasts++;
    });
  }

  // Calculate remaining usage for free tier
  const limits = {
    notesPerMonth: FREE_TIER_LIMITS.notesPerMonth,
    aiGenerationsPerMonth: FREE_TIER_LIMITS.aiGenerationsPerMonth,
    podcastsPerMonth: FREE_TIER_LIMITS.podcastsPerMonth
  };

  const remaining = {
    notes: Math.max(0, limits.notesPerMonth - usage.notes),
    aiGenerations: Math.max(0, limits.aiGenerationsPerMonth - usage.aiGenerations),
    podcasts: Math.max(0, limits.podcastsPerMonth - usage.podcasts)
  };

  res.json({
    success: true,
    data: {
      // Access status
      hasAccess: status.hasAccess,
      isSubscribed: status.isSubscribed,
      isInTrial: status.isInTrial,
      reason: status.reason,

      // Complimentary creator access (additive fields; older clients ignore them)
      isCreator: !!status.isCreator,
      creatorGracePeriodEnds: status.creatorGracePeriodEnds || null,

      // Trial info
      trialDaysRemaining: status.trialDaysRemaining || 0,
      trialExpiresAt: status.trialExpiresAt || null,
      trialExpired: status.trialExpired || false,

      // Subscription info (if subscribed)
      productId: status.productId || null,
      expiresAt: status.expiresAt || null,
      platform: status.platform || null,

      // Usage (for free tier)
      usage: {
        current: usage,
        limits: limits,
        remaining: remaining
      },

      // Free-tier policy in force (additive field; older clients ignore it)
      freeTier: {
        legacyLimits,
        freeExceptCostly: freeExceptCostlyOn,
        proFeatures: freeExceptCostlyOn ? Object.keys(PRO_FEATURES) : [],
        transcriptionsPerDay: getFreeTierConfig().transcriptionsPerDay,
        aiGenerationsPerDay: getFreeTierConfig().aiGenerationsPerDay
      },

      // Feature access
      features: {
        // Free for everyone (STT, summaries and note-based AI generation); the old monthly caps apply only
        // when FREE_TIER_LEGACY_LIMITS=true.
        canCreateNotes: legacyLimits ? (status.hasAccess || remaining.notes > 0) : true,
        canUseAI: legacyLimits ? (status.hasAccess || remaining.aiGenerations > 0) : true,
        // Pro features (meeting bot, podcasts, infographics): Pro users only while FREE_EXCEPT_COSTLY is on.
        canGeneratePodcasts: pro,
        canGenerateInfographics: pro,
        canUseMeetingBot: pro,
        // Everything else is free while FREE_EXCEPT_COSTLY is on.
        canExportNotes: freeExceptCostlyOn || paid,
        canShareNotes: true,  // FREE_EXCEPT_COSTLY=false: free 3/month, premium unlimited; always a daily cap (enforced server-side)
        canUseIntegrations: freeExceptCostlyOn || paid,
        unlimitedAccess: paid
      }
    }
  });
}));

// ============================================
// Track subscription funnel metric (from client)
// ============================================
router.post('/track', authenticate, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const { eventType, deviceId, platform, source, metadata } = req.body;

  logger.info('Subscription metric received', { userId, eventType, deviceId, source });

  // Validate event type
  const validEventTypes = [
    'app_install', 'onboarding_started', 'onboarding_completed',
    'paywall_viewed', 'trial_screen_viewed', 'trial_started', 'trial_skipped',
    'purchase_initiated', 'purchase_completed', 'purchase_failed', 'purchase_cancelled',
    'trial_reminder_sent', 'trial_expired', 'subscription_renewed', 'subscription_cancelled', 'churn'
  ];

  if (!validEventTypes.includes(eventType)) {
    return res.status(400).json({
      success: false,
      error: `Invalid event type. Must be one of: ${validEventTypes.join(', ')}`
    });
  }

  await trackSubscriptionMetric(userId, deviceId, eventType, platform || 'ios', source, metadata || {});

  res.json({ success: true });
}));

// ============================================
// Get trial status with device tracking
// ============================================
router.post('/trial/check', authenticate, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const { deviceId } = req.body;

  logger.info('Trial check with device ID', { userId, deviceId: deviceId ? 'provided' : 'not provided' });

  const trialStatus = await getServerTrialStatus(userId, deviceId);

  res.json({
    success: true,
    data: trialStatus
  });
}));

// ============================================
// Record subscription event (from client)
// ============================================
router.post('/event', authenticate, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const {
    eventType,
    platform,
    productId,
    transactionId,
    originalTransactionId,
    priceAmount,
    priceCurrency,
    reason,
    metadata
  } = req.body;

  logger.info('Subscription event received', { userId, eventType, productId });

  // Validate event type
  const validEventTypes = [
    'trial_started', 'trial_converted', 'trial_cancelled', 'trial_expired',
    'subscription_started', 'subscription_renewed', 'subscription_cancelled',
    'subscription_expired', 'subscription_grace_period', 'subscription_reactivated',
    'refund_issued', 'billing_issue', 'price_change'
  ];

  if (!validEventTypes.includes(eventType)) {
    return res.status(400).json({
      success: false,
      error: `Invalid event type. Must be one of: ${validEventTypes.join(', ')}`
    });
  }

  // Get subscription ID if exists
  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('id, status, platform, product_id, current_period_end')
    .eq('user_id', userId)
    .single();

  await logSubscriptionEvent(userId, subscription?.id, {
    eventType,
    platform: platform || 'ios',
    productId,
    transactionId,
    originalTransactionId,
    priceAmount,
    priceCurrency,
    environment: process.env.NODE_ENV === 'production' ? 'production' : 'sandbox',
    metadata: { ...metadata, reason }
  });

  // Update subscription status based on event type
  if (subscription) {
    let statusUpdate = null;
    switch (eventType) {
      case 'trial_cancelled':
      case 'subscription_cancelled':
        statusUpdate = {
          status: 'cancelled',
          cancellation_date: new Date().toISOString(),
          cancellation_reason: reason || 'user_cancelled'
        };
        break;
      case 'trial_expired':
      case 'subscription_expired':
        statusUpdate = { status: 'expired' };
        break;
      case 'subscription_grace_period':
        statusUpdate = { status: 'grace_period' };
        break;
      case 'subscription_reactivated':
      case 'trial_converted':
        statusUpdate = { status: 'active', is_trial: false };
        break;
    }

    // A client event may end access; giving it back on the client's word follows the same rule as /sync.
    if (statusUpdate?.status === 'active' && subscription.status !== 'active') {
      const trust = decide({ platform: subscription.platform, status: 'active', productId: subscription.product_id, existing: subscription, verification: null, config: trustConfig() });
      if (trust.action === 'refuse') {
        reportRefused(subscription.platform, 'client_event');
        statusUpdate = null;
      } else if (!alreadyHas(subscription, { productId: subscription.product_id, platform: subscription.platform })) {
        countTrust('activated without store verification', subscription.platform, 'client_event');
      }
    }

    if (statusUpdate) {
      await supabase
        .from('subscriptions')
        .update({ ...statusUpdate, updated_at: new Date().toISOString() })
        .eq('id', subscription.id);
    }
  }

  res.json({ success: true });
}));

// ============================================
// Reconcile iOS subscription with client-reported status
// Called when iOS app detects subscription status from StoreKit
// ============================================
router.post('/reconcile', authenticate, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const {
    productId,
    originalTransactionId,
    transactionId,
    expirationDate,
    purchaseDate,
    isSubscribed,
    offerType, // 'introductory', 'promotional', 'code', or null
    autoRenewEnabled,
    priceAmount,
    priceCurrency
  } = req.body;

  logger.info('Subscription reconciliation request', {
    userId,
    productId,
    originalTransactionId,
    isSubscribed,
    offerType
  });

  if (!originalTransactionId) {
    return res.status(400).json({
      success: false,
      error: 'Missing originalTransactionId'
    });
  }

  try {
    // Find existing subscription
    const { data: existingSubscription, error: fetchError } = await supabase
      .from('subscriptions')
      .select('*')
      .eq('user_id', userId)
      .single();

    if (fetchError && fetchError.code !== 'PGRST116') {
      throw fetchError;
    }

    const now = new Date();
    const expDate = expirationDate ? new Date(expirationDate) : null;
    const isActive = isSubscribed && expDate && expDate > now;
    const isInTrial = offerType === 'introductory';

    // Determine if this is a trial conversion
    // If we had is_trial=true and now offerType is not introductory, trial converted
    const wasInTrial = existingSubscription?.is_trial === true;
    const trialConverted = wasInTrial && !isInTrial && isActive;

    if (trialConverted) {
      logger.info('Reconciliation detected trial conversion', {
        userId,
        productId,
        originalTransactionId
      });

      // Log the trial_converted event
      await logSubscriptionEvent(userId, existingSubscription?.id, {
        eventType: 'trial_converted',
        platform: 'ios',
        productId,
        transactionId,
        originalTransactionId,
        priceAmount,
        priceCurrency,
        environment: 'production',
        metadata: { source: 'client_reconciliation' }
      });
    }

    // The client's word again (iOS only; see utils/subscriptionTrust.js). It grants nothing; ending access is accepted.
    let reconcileTrust = null;
    if (isActive || isSubscribed) {
      reconcileTrust = decide({ platform: 'ios', status: isActive ? 'active' : 'grace_period', productId, existing: existingSubscription, verification: null, config: trustConfig() });
      if (reconcileTrust.action === 'refuse') {
        reportRefused('ios', 'client_reconcile');
        const pending = await holdAsPending(userId, existingSubscription, { productId, platform: 'ios', originalTransactionId });
        return res.status(403).json({ success: false, code: 'PURCHASE_NOT_VERIFIED', pending, error: 'This purchase could not be verified with the store yet.' });
      }
      if (!alreadyHas(existingSubscription, { productId, platform: 'ios' })) countTrust('activated without store verification', 'ios', 'client_reconcile');
    }

    // Update subscription record
    const subscriptionData = {
      user_id: userId,
      product_id: productId,
      platform: 'ios',
      status: isActive ? 'active' : (isSubscribed ? 'grace_period' : 'expired'),
      original_transaction_id: originalTransactionId,
      current_period_start: purchaseDate ? new Date(purchaseDate).toISOString() : null,
      current_period_end: expDate ? expDate.toISOString() : null,
      is_trial: isInTrial,
      trial_end: isInTrial && expDate ? expDate.toISOString() : existingSubscription?.trial_end,
      auto_renew_enabled: autoRenewEnabled !== false,
      price_amount: priceAmount || existingSubscription?.price_amount,
      price_currency: priceCurrency || existingSubscription?.price_currency || 'USD',
      updated_at: now.toISOString(),
      ...reconcileTrust?.patch
    };

    let subscription;
    if (existingSubscription) {
      const { data, error } = await supabase
        .from('subscriptions')
        .update(subscriptionData)
        .eq('user_id', userId)
        .select()
        .single();

      if (error) throw error;
      subscription = data;
    } else {
      subscriptionData.created_at = now.toISOString();
      const { data, error } = await supabase
        .from('subscriptions')
        .insert(subscriptionData)
        .select()
        .single();

      if (error) throw error;
      subscription = data;
    }

    logger.info('Subscription reconciled', {
      userId,
      subscriptionId: subscription.id,
      status: subscription.status,
      trialConverted
    });

    res.json({
      success: true,
      data: {
        subscriptionId: subscription.id,
        status: subscription.status,
        isActive,
        trialConverted
      }
    });
  } catch (error) {
    logger.error('Subscription reconciliation failed', { error: error.message, userId });
    throw error;
  }
}));

// ============================================
// Stripe Checkout - Create checkout session
// ============================================

// Stripe coupon ID for 10% off promo code discount
// This needs to be created once in Stripe Dashboard or via API
const PROMO_CODE_STRIPE_COUPON_ID = process.env.STRIPE_PROMO_COUPON_ID || 'PROMO10';

// Helper to get or create the 10% promo coupon in Stripe
async function getOrCreatePromoCoupon() {
  try {
    // Try to retrieve existing coupon
    const coupon = await stripe.coupons.retrieve(PROMO_CODE_STRIPE_COUPON_ID);
    return coupon.id;
  } catch (error) {
    if (error.code === 'resource_missing') {
      // Create the coupon if it doesn't exist
      logger.info('Creating Stripe promo coupon', { couponId: PROMO_CODE_STRIPE_COUPON_ID });
      const coupon = await stripe.coupons.create({
        id: PROMO_CODE_STRIPE_COUPON_ID,
        percent_off: 10,
        duration: 'once', // Only applies to first payment
        name: 'Creator Promo Code - 10% Off First Subscription',
        metadata: {
          type: 'creator_promo',
          description: 'One-time 10% discount for users who applied a creator promo code'
        }
      });
      logger.info('Created Stripe promo coupon', { couponId: coupon.id });
      return coupon.id;
    }
    throw error;
  }
}

router.post('/stripe/checkout', authenticate, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const { priceId, plan } = req.body;
  // Where the visitor came from (?src= on the /upgrade link), kept on the funnel rows and on the Stripe subscription.
  const source = cleanSource(req.body.source);

  logger.info('Creating Stripe checkout session', { userId, plan, priceId, source });

  try {
    // Get user email from auth middleware (already authenticated)
    const userEmail = req.userEmail || req.user?.email;
    const userName = req.user?.user_metadata?.name || req.user?.user_metadata?.full_name;

    if (!userEmail) {
      logger.error('User email not found for checkout', { userId, hasUser: !!req.user });
      return res.status(400).json({
        success: false,
        error: 'User email not found'
      });
    }

    logger.info('Found user for checkout', { userId, email: userEmail, name: userName });

    // Check if user already has a Stripe customer ID
    let { data: existingSubscription } = await supabase
      .from('subscriptions')
      .select('stripe_customer_id, status, platform, current_period_end')
      .eq('user_id', userId)
      .single();

    // An account with a running subscription (from a store or the web) is not sold a second one.
    if (hasRunningSubscription(existingSubscription)) {
      return res.status(409).json({
        success: false,
        code: 'ALREADY_SUBSCRIBED',
        error: 'This account already has an active subscription.'
      });
    }

    let customerId = existingSubscription?.stripe_customer_id;
    logger.info('Existing subscription check', { userId, hasExistingCustomerId: !!customerId });

    // Reuse the user's Stripe customer (stored id, else found in Stripe) so abandoned checkouts do not pile up duplicates
    const found = await getOrCreateCustomer({
      stripe,
      userId,
      email: userEmail,
      name: userName,
      storedCustomerId: customerId,
      log: (msg, meta) => logger.warn(msg, meta),
    });
    customerId = found.customerId;
    logger.info('Stripe customer for checkout', { userId, customerId, source: found.source });

    // Determine price ID
    const selectedPriceId = resolvePriceId({ plan, priceId, prices: STRIPE_PRICES });
    const selectedPlan = planForPriceId(selectedPriceId, STRIPE_PRICES);
    logger.info('Selected price ID', { userId, selectedPriceId, plan });

    // Check if user has an active promo code with discount eligibility
    let discountCouponId = null;
    try {
      const redemption = await getUserActiveRedemption(userId);
      if (redemption && redemption.discount_applied) {
        // User has a promo code that grants them 10% off
        discountCouponId = await getOrCreatePromoCoupon();
        logger.info('Applying promo code discount to checkout', {
          userId,
          redemptionId: redemption.id,
          couponId: discountCouponId,
          promoCode: redemption.code_used
        });
      }
    } catch (promoError) {
      // Don't fail checkout if promo check fails - just log and continue
      logger.warn('Error checking promo code for checkout', {
        userId,
        error: promoError.message
      });
    }

    // Build checkout session config
    const sessionConfig = {
      customer: customerId,
      mode: 'subscription',
      line_items: [{
        price: selectedPriceId,
        quantity: 1,
      }],
      success_url: `${process.env.WEB_APP_URL || 'https://scribeai.online'}/subscription/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.WEB_APP_URL || 'https://scribeai.online'}/subscription?cancelled=true`,
      subscription_data: {
        metadata: { userId, platform: 'web', ...(source && { source }) },
        trial_period_days: 7, // 7-day trial
      },
      billing_address_collection: 'auto',
      customer_update: {
        address: 'auto',
        name: 'auto',
      },
      // Lets a repeat tap return the still-open session instead of minting another one.
      metadata: { userId, priceId: selectedPriceId, discount: discountCouponId ? '1' : '0', ...(source && { source }) },
    };

    // Apply promo discount coupon if user has one
    if (discountCouponId) {
      sessionConfig.discounts = [{
        coupon: discountCouponId,
      }];
      // Don't allow additional promotion codes if we're already applying one
      sessionConfig.allow_promotion_codes = false;
    } else {
      // Allow users without our promo code to enter Stripe promotion codes
      sessionConfig.allow_promotion_codes = true;
    }

    // Return the user's still-open session for this plan if there is one, else create it
    const openSession = await findOpenSession({
      stripe, customerId, userId, priceId: selectedPriceId, discount: !!discountCouponId,
    });
    const session = openSession || await createSession({ stripe, sessionConfig, userId });

    logger.info(openSession ? 'Stripe checkout session reused' : 'Stripe checkout session created', {
      userId,
      sessionId: session.id,
      hasPromoCoupon: !!discountCouponId
    });

    // Funnel: one row per checkout start (same table and event name the apps use), with the link's source tag.
    await trackSubscriptionMetric(userId, null, 'purchase_initiated', 'web', source, { plan: selectedPlan, reused_session: !!openSession });

    res.json({
      success: true,
      data: {
        sessionId: session.id,
        url: session.url,
        discountApplied: !!discountCouponId
      }
    });
  } catch (error) {
    logger.error('Stripe checkout error', {
      userId,
      error: error.message,
      type: error.type,
      code: error.code,
      statusCode: error.statusCode,
      stack: error.stack
    });
    reportStripeFailure('stripe_checkout', error);
    return res.status(400).json({
      success: false,
      error: error.message || 'Failed to create checkout session'
    });
  }
}));

// ============================================
// Stripe Checkout - Get available plans/prices
// ============================================
router.get('/stripe/prices', asyncHandler(async (req, res) => {
  // The two configured prices, read by id (see listPlanPrices for why the account-wide list was dropped).
  const plans = await listPlanPrices({ stripe, prices: STRIPE_PRICES, log: (msg, meta) => logger.error(msg, meta) });
  res.json({
    success: true,
    // trialDays: the trial every web checkout gets (trial_period_days in POST /stripe/checkout)
    data: plans.map((p) => ({ ...p, trialDays: 7 }))
  });
}));

// ============================================
// Web funnel: a visit to the public /upgrade page
// Signed-out visitors are counted too (user_id stays empty), so the route takes a token when there is one but does not
// need it. Only this one event, platform fixed to 'web'; checkout starts and completed checkouts are recorded by the server.
// ============================================
router.post('/track/web', optionalAuth, asyncHandler(async (req, res) => {
  const body = req.body || {};
  if (body.eventType !== 'paywall_viewed') {
    return res.status(400).json({ success: false, error: 'Unsupported event type' });
  }
  const deviceId = typeof body.deviceId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.deviceId) ? body.deviceId : null;
  const plan = body.plan === 'yearly' || body.plan === 'monthly' ? body.plan : null;
  await trackSubscriptionMetric(req.userId || null, deviceId, 'paywall_viewed', 'web', cleanSource(body.source), { plan, page: 'upgrade' });
  res.json({ success: true });
}));

// ============================================
// Stripe Customer Portal - Manage subscription
// ============================================
router.post('/stripe/portal', authenticate, asyncHandler(async (req, res) => {
  const userId = req.userId;

  // Get user's Stripe customer ID
  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('stripe_customer_id')
    .eq('user_id', userId)
    .single();

  if (!subscription?.stripe_customer_id) {
    return res.status(400).json({
      success: false,
      error: 'No subscription found'
    });
  }

  // Create portal session
  const session = await stripe.billingPortal.sessions.create({
    customer: subscription.stripe_customer_id,
    return_url: `${process.env.WEB_APP_URL || 'https://scribe-ai-web.fly.dev'}/settings`,
  });

  res.json({
    success: true,
    data: { url: session.url }
  });
}));

// ============================================
// Manual Stripe Sync - Pull subscription from Stripe
// Use this when webhooks fail
// ============================================
router.post('/stripe/sync', authenticate, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const userEmail = req.userEmail || req.user?.email;

  logger.info('Manual Stripe sync requested', { userId, email: userEmail });

  try {
    // Find customer by email in Stripe
    const customers = await stripe.customers.list({
      email: userEmail,
      limit: 1
    });

    if (customers.data.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'No Stripe customer found for this email'
      });
    }

    const customer = customers.data[0];
    logger.info('Found Stripe customer', { customerId: customer.id });

    // Get active subscriptions for this customer
    const subscriptions = await stripe.subscriptions.list({
      customer: customer.id,
      status: 'all',
      limit: 1
    });

    if (subscriptions.data.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'No subscription found for this customer'
      });
    }

    const stripeSubscription = subscriptions.data[0];
    logger.info('Found Stripe subscription', {
      subscriptionId: stripeSubscription.id,
      status: stripeSubscription.status
    });

    // Update our database
    const syncPeriod = stripePeriod(stripeSubscription);
    const currentPeriodEnd = syncPeriod.end ? new Date(syncPeriod.end * 1000).toISOString() : null;

    const subscriptionData = {
      user_id: userId,
      stripe_subscription_id: stripeSubscription.id,
      stripe_customer_id: customer.id,
      product_id: stripeSubscription.items?.data?.[0]?.price?.id || 'stripe_subscription',
      platform: 'web',
      status: mapStripeStatus(stripeSubscription.status),
      current_period_start: syncPeriod.start ? new Date(syncPeriod.start * 1000).toISOString() : null,
      current_period_end: currentPeriodEnd,
      is_trial: stripeSubscription.status === 'trialing',
      trial_end: stripeSubscription.trial_end
        ? new Date(stripeSubscription.trial_end * 1000).toISOString()
        : null,
      auto_renew_enabled: !stripeSubscription.cancel_at_period_end,
      updated_at: new Date().toISOString()
    };

    // Upsert subscription
    const { data, error } = await supabase
      .from('subscriptions')
      .upsert(subscriptionData, { onConflict: 'user_id' })
      .select()
      .single();

    if (error) {
      logger.error('Failed to upsert subscription', { error: error.message });
      throw error;
    }

    logger.info('Subscription synced successfully', { userId, subscriptionId: data.id });

    res.json({
      success: true,
      message: 'Subscription synced from Stripe',
      data: {
        status: subscriptionData.status,
        expiresAt: subscriptionData.current_period_end,
        isTrial: subscriptionData.is_trial,
        productId: subscriptionData.product_id
      }
    });
  } catch (error) {
    logger.error('Stripe sync error', { error: error.message, userId });
    reportStripeFailure('stripe_sync', error);
    return res.status(400).json({
      success: false,
      error: error.message || 'Failed to sync subscription'
    });
  }
}));

// ============================================
// Stripe Webhook - Handle subscription events
// ============================================
router.post('/webhook/stripe', express.raw({ type: 'application/json' }), asyncHandler(async (req, res) => {
  const verified = verifyStripeWebhook({
    stripe,
    rawBody: req.body,
    signature: req.headers['stripe-signature'],
    secret: process.env.STRIPE_WEBHOOK_SECRET,
  });
  if (!verified.ok) {
    logger.error('Stripe webhook rejected', { code: verified.code, error: verified.message });
    require('../services/signals').count('webhook_stripe_rejected', [verified.code]);
    if (verified.code !== 'MISSING_SIGNATURE') {
      reportFailure('webhook_stripe', new Error(`Stripe webhook rejected: ${verified.code}`), { code: verified.code });
    }
    return res.status(verified.status).send(`Webhook Error: ${verified.message}`);
  }
  const event = verified.event;

  logger.info('Stripe webhook received', { type: event.type, id: event.id });

  const subscription = event.data.object;

  switch (event.type) {
    case 'checkout.session.completed': {
      // New subscription created via checkout
      const session = event.data.object;
      if (session.mode === 'subscription' && session.subscription) {
        const stripeSubscription = await stripe.subscriptions.retrieve(session.subscription);
        // Same product check as handleStripeWebhook (one Stripe account serves every app).
        if (ownSubscription(stripeSubscription, event.type)) await handleStripeSubscriptionUpdate(stripeSubscription, 'checkout_completed');
      }
      break;
    }

    case 'customer.subscription.created':
    case 'customer.subscription.updated':
      if (ownSubscription(subscription, event.type)) await handleStripeSubscriptionUpdate(subscription, event.type);
      break;

    case 'customer.subscription.deleted':
      if (ownSubscription(subscription, event.type)) await handleStripeSubscriptionDeleted(subscription);
      break;

    case 'invoice.payment_succeeded':
      // Renewal successful
      if (subscription.subscription) {
        const sub = await stripe.subscriptions.retrieve(subscription.subscription);
        if (!ownSubscription(sub, event.type)) break;
        await handleStripeSubscriptionUpdate(sub, 'invoice_paid');
      }
      break;

    case 'invoice.payment_failed':
      // Payment failed - subscription may go to past_due
      logger.info('Stripe payment failed', {
        customerId: subscription.customer,
        subscriptionId: subscription.subscription
      });
      break;
  }

  res.json({ received: true });
}));

// Helper: Handle Stripe subscription updates
async function handleStripeSubscriptionUpdate(subscription, eventType) {
  const userId = subscription.metadata?.userId;
  const customerId = subscription.customer;

  if (!userId) {
    // Try to find user by customer ID
    const { data: existingSub } = await supabase
      .from('subscriptions')
      .select('user_id')
      .eq('stripe_customer_id', customerId)
      .single();

    if (!existingSub) {
      logger.warn('Stripe subscription update: No user found', { customerId, subscriptionId: subscription.id });
      // A paid or trialing subscription nobody here owns: the customer has no access. Ended ones are not worth a report.
      if (['active', 'trialing', 'past_due'].includes(subscription.status)) {
        // The first line names the subscription (not a secret, no email or card detail): one open item per customer at the failure reporter.
        reportCounted('web_checkout', `Stripe subscription event has no user to attach to${caseTag(subscription.id)}`, { event_type: String(eventType), stripe_status: String(subscription.status) });
      }
      return;
    }
  }

  const period = stripePeriod(subscription);
  const currentPeriodEnd = period.end ? new Date(period.end * 1000).toISOString() : null;

  const subscriptionData = {
    user_id: userId || undefined,
    stripe_subscription_id: subscription.id,
    stripe_customer_id: customerId,
    product_id: subscription.items?.data?.[0]?.price?.id || 'stripe_subscription',
    platform: 'web',
    status: mapStripeStatus(subscription.status),
    current_period_start: period.start ? new Date(period.start * 1000).toISOString() : null,
    current_period_end: currentPeriodEnd,
    is_trial: subscription.status === 'trialing',
    trial_end: subscription.trial_end
      ? new Date(subscription.trial_end * 1000).toISOString()
      : null,
    auto_renew_enabled: !subscription.cancel_at_period_end,
    updated_at: new Date().toISOString()
  };

  // Upsert subscription
  const { error } = await supabase
    .from('subscriptions')
    .upsert(subscriptionData, {
      onConflict: userId ? 'user_id' : 'stripe_subscription_id'
    });

  if (error) {
    logger.error('Failed to update subscription from Stripe webhook', { error: error.message });
    // The event was acknowledged, so Stripe will not send it again: without this report a paid customer silently had no access.
    reportFailure('web_checkout', new Error(`Stripe subscription could not be saved${caseTag(subscription.id)}`), { event_type: String(eventType), db_code: String(error.code || 'unknown'), stripe_status: String(subscription.status) });
  } else {
    logger.info('Subscription updated from Stripe', {
      userId,
      status: subscriptionData.status,
      eventType
    });
    // Funnel: a finished web checkout, with the source tag the checkout carried (same table and event name the apps use).
    // With the 7-day trial this is the moment the card is saved, not the first charge: see 'subscription_renewed' below.
    if (eventType === 'checkout_completed' && userId) {
      await trackSubscriptionMetric(userId, null, 'purchase_completed', 'web', cleanSource(subscription.metadata?.source), {
        plan: planForPriceId(subscriptionData.product_id, STRIPE_PRICES),
        trial: subscriptionData.is_trial
      });
    }
  }
}

// Funnel: money actually collected on a web subscription (the first charge after the trial and every renewal).
async function trackStripeInvoicePaid(invoice, sub) {
  const userId = sub?.metadata?.userId;
  if (!userId || !(invoice.amount_paid > 0)) return;
  await trackSubscriptionMetric(userId, null, 'subscription_renewed', 'web', cleanSource(sub.metadata?.source), {
    plan: planForPriceId(sub.items?.data?.[0]?.price?.id, STRIPE_PRICES),
    amount_paid: invoice.amount_paid,
    currency: invoice.currency,
    billing_reason: invoice.billing_reason || null
  });
}

// Helper: Handle Stripe subscription deletion
async function handleStripeSubscriptionDeleted(subscription) {
  const { error } = await supabase
    .from('subscriptions')
    .update({
      status: 'cancelled',
      cancellation_date: new Date().toISOString(),
      cancellation_reason: 'stripe_deleted',
      updated_at: new Date().toISOString()
    })
    .eq('stripe_subscription_id', subscription.id);

  if (error) {
    logger.error('Failed to mark subscription as cancelled', { error: error.message });
  } else {
    logger.info('Subscription marked as cancelled', { subscriptionId: subscription.id });
  }
}

// ============================================
// Google Play Real-time developer notifications (Pub/Sub push). See services/playPurchases.js.
// 2xx acknowledges the message; 503 makes Pub/Sub deliver it again (Google could not be asked, or our write failed).
// ============================================
router.post('/webhook/play', asyncHandler(async (req, res) => {
  const auth = await verifyPushRequest(req.headers.authorization);
  if (!auth.ok) {
    logger.warn('Play notification rejected', { code: auth.code });
    if (auth.code !== 'MISSING_TOKEN') reportFailure('webhook_play', new Error(`Play notification rejected: ${auth.code}`), { code: auth.code });
    return res.status(auth.status).json({ received: false, code: auth.code });
  }
  const message = req.body?.message;
  let data = null;
  try {
    data = JSON.parse(Buffer.from(String(message?.data || ''), 'base64').toString('utf8'));
  } catch {
    logger.warn('Play notification with unreadable data', { messageId: message?.messageId });
    return res.status(204).end(); // redelivery would not make it readable
  }
  try {
    const out = await playPurchases.handleNotification(supabase, { messageId: message?.messageId, data });
    return res.status(200).json({ received: true, ...out });
  } catch (e) {
    const retry = e instanceof playPurchases.RetryLater;
    logger.error('Play notification not processed', { error: e.message, retry });
    reportCounted('webhook_play', 'Play notification not processed (Pub/Sub will retry)', { retry: String(retry) });
    return res.status(503).json({ received: false });
  }
}));

// Backstop for missed notifications: re-verify linked Play purchases now (also runs every 6 h in process).
router.post('/play/recheck', cronAuth, asyncHandler(async (req, res) => {
  if (!playVerify.isConfigured()) return res.status(503).json({ success: false, error: 'GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is not configured' });
  res.json({ success: true, data: await playPurchases.recheck(supabase) });
}));

// ============================================
// Apple App Store Server Notifications v2
// ============================================
router.post('/webhook/apple', asyncHandler(async (req, res) => {
  const { signedPayload } = req.body;

  if (!signedPayload) {
    logger.warn('Apple webhook: Missing signedPayload');
    return res.status(400).json({ success: false, error: 'Missing signedPayload' });
  }

  // Verify Apple's signature on the notification and on everything inside it before reading any of it. This route takes
  // no login, so an unsigned or forged body must change nothing.
  let verified;
  try {
    const notification = verifyAppleJws(signedPayload);
    const bundle = process.env.APPLE_BUNDLE_ID || 'KreativeKoala.scribeai';
    if (notification.data && String(notification.data.bundleId || '').toLowerCase() !== bundle.toLowerCase()) {
      throw new AppleSignatureError('other_app');
    }
    verified = {
      notification,
      transaction: notification.data?.signedTransactionInfo ? verifyAppleJws(notification.data.signedTransactionInfo) : null,
      renewal: notification.data?.signedRenewalInfo ? verifyAppleJws(notification.data.signedRenewalInfo) : null
    };
  } catch (error) {
    const reason = error instanceof AppleSignatureError ? error.reason : 'unreadable';
    logger.warn('Apple webhook rejected', { reason });
    reportCounted('webhook_apple', 'Apple webhook rejected: signature not verified', { reason });
    return res.status(401).json({ success: false, error: 'Signature not verified' });
  }

  try {
    const payload = verified.notification;

    logger.info('Apple webhook received', {
      notificationType: payload.notificationType,
      subtype: payload.subtype
    });

    const transactionInfo = verified.transaction;
    const renewalInfo = verified.renewal;

    if (!transactionInfo) {
      logger.warn('Apple webhook: No transaction info found');
      return res.json({ success: true }); // Acknowledge receipt
    }

    // Log full transaction info for debugging
    logger.info('Apple webhook transaction info', {
      originalTransactionId: transactionInfo.originalTransactionId,
      transactionId: transactionInfo.transactionId,
      productId: transactionInfo.productId,
      expiresDate: transactionInfo.expiresDate,
      offerType: transactionInfo.offerType
    });

    // Find user by original transaction ID
    let subscription = null;

    // First try exact match on original_transaction_id
    if (transactionInfo.originalTransactionId && transactionInfo.originalTransactionId !== '0') {
      const { data } = await supabase
        .from('subscriptions')
        .select('*, user_id')
        .eq('original_transaction_id', transactionInfo.originalTransactionId)
        .single();
      subscription = data;
    }

    if (!subscription) {
      logger.warn('Apple webhook: No subscription found for transaction', {
        originalTransactionId: transactionInfo.originalTransactionId,
        productId: transactionInfo.productId,
        notificationType: payload.notificationType
      });
      // A purchase can be announced before the app has told us about it: ask Apple to send it again later.
      if (['SUBSCRIBED', 'DID_RENEW', 'OFFER_REDEEMED'].includes(payload.notificationType)) {
        return res.status(503).json({ success: false, error: 'Subscription not known yet' });
      }
      return res.json({ success: true }); // Acknowledge receipt
    }

    const userId = subscription.user_id;

    // Map Apple notification types to our event types
    // Note: DID_RENEW can mean trial converted (first payment) or regular renewal
    // We determine this by checking if subscription was previously in trial
    let eventType;
    const baseEventMapping = {
      'SUBSCRIBED': 'subscription_started',
      'DID_FAIL_TO_RENEW': 'billing_issue',
      'EXPIRED': 'subscription_expired',
      'GRACE_PERIOD_EXPIRED': 'subscription_expired',
      'OFFER_REDEEMED': 'subscription_started',
      'REFUND': 'refund_issued',
      'REFUND_DECLINED': null, // No action needed
      'RENEWAL_EXTENDED': 'subscription_renewed',
      'REVOKE': 'subscription_cancelled',
      'DID_CHANGE_RENEWAL_PREF': 'price_change',
      'DID_CHANGE_RENEWAL_STATUS': null, // Handle separately
    };

    // Special handling for DID_RENEW - check if this is trial conversion or regular renewal
    if (payload.notificationType === 'DID_RENEW') {
      // If subscription was in trial, this is the first payment (trial converted)
      if (subscription.is_trial) {
        eventType = 'trial_converted';
        logger.info('Apple webhook: Trial converted to paid subscription', {
          userId,
          subscriptionId: subscription.id,
          productId: transactionInfo.productId
        });
      } else {
        eventType = 'subscription_renewed';
      }
    } else {
      eventType = baseEventMapping[payload.notificationType];
    }

    // Handle subscription status changes
    let statusUpdate = {};
    switch (payload.notificationType) {
      case 'OFFER_REDEEMED':
      case 'SUBSCRIBED':
        statusUpdate = {
          status: 'active',
          ...(transactionInfo.productId && { product_id: transactionInfo.productId }),
          current_period_end: transactionInfo.expiresDate
            ? new Date(transactionInfo.expiresDate).toISOString()
            : null
        };
        break;

      case 'DID_RENEW':
        statusUpdate = {
          status: 'active',
          ...(transactionInfo.productId && { product_id: transactionInfo.productId }),
          is_trial: false,
          current_period_end: transactionInfo.expiresDate
            ? new Date(transactionInfo.expiresDate).toISOString()
            : null
        };
        break;

      case 'EXPIRED':
      case 'GRACE_PERIOD_EXPIRED':
        statusUpdate = { status: 'expired' };
        break;

      case 'DID_FAIL_TO_RENEW':
        statusUpdate = { status: 'grace_period' };
        break;

      case 'REVOKE':
      case 'REFUND':
        statusUpdate = {
          status: 'cancelled',
          cancellation_date: new Date().toISOString(),
          cancellation_reason: payload.notificationType.toLowerCase()
        };
        break;

      case 'DID_CHANGE_RENEWAL_STATUS':
        // User turned auto-renew on or off
        statusUpdate = {
          auto_renew_enabled: renewalInfo?.autoRenewStatus === 1
        };
        break;
    }

    // Update subscription
    if (Object.keys(statusUpdate).length > 0) {
      await supabase
        .from('subscriptions')
        .update({ ...statusUpdate, updated_at: new Date().toISOString() })
        .eq('id', subscription.id);

      logger.info('Subscription updated via Apple webhook', {
        subscriptionId: subscription.id,
        notificationType: payload.notificationType,
        statusUpdate
      });
    }

    // Log event
    if (eventType) {
      // For trial_converted events, include price info for revenue tracking
      const eventData = {
        eventType,
        platform: 'ios',
        productId: transactionInfo.productId,
        transactionId: transactionInfo.transactionId,
        originalTransactionId: transactionInfo.originalTransactionId,
        environment: payload.data?.environment || 'production',
        rawNotification: payload
      };

      // Add price from subscription record for revenue events
      if (eventType === 'trial_converted' || eventType === 'subscription_renewed') {
        eventData.priceAmount = subscription.price_amount;
        eventData.priceCurrency = subscription.price_currency || 'USD';
      }

      await logSubscriptionEvent(userId, subscription.id, eventData);
    }

    res.json({ success: true });
  } catch (error) {
    logger.error('Apple webhook processing error', { error: error.message });
    reportFailure('webhook_apple', new Error('Apple webhook processing failed (acknowledged 200)'), { code: 'PROCESSING_FAILED' });
    // Still return 200 to acknowledge receipt
    res.json({ success: true });
  }
}));

// ============================================
// Get subscription metrics (admin endpoint)
// ============================================
router.get('/metrics', authenticate, adminOnly, asyncHandler(async (req, res) => {
  const days = parseInt(req.query.days) || 30;
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);

  // Get subscription events for funnel metrics
  const { data: events, error } = await supabase
    .from('subscription_events')
    .select('event_type, user_id, created_at, price_amount, price_currency')
    .gte('created_at', startDate.toISOString());

  if (error) throw error;

  // Get current subscription status distribution
  const { data: subscriptions, error: subError } = await supabase
    .from('subscriptions')
    .select('status, product_id, is_trial, platform');

  if (subError) throw subError;

  // Calculate metrics
  const metrics = {
    period: { days, startDate: startDate.toISOString(), endDate: new Date().toISOString() },
    funnel: calculateFunnelMetrics(events),
    currentStatus: calculateStatusDistribution(subscriptions),
    revenue: calculateRevenueMetrics(events),
    platformBreakdown: calculatePlatformBreakdown(subscriptions)
  };

  res.json({ success: true, data: metrics });
}));

// ============================================
// Fix Stale Trials (Scheduled Job Endpoint)
// Called by Cloud Scheduler to auto-fix stale trials
// ============================================
router.post('/fix-stale-trials', cronAuth, asyncHandler(async (req, res) => {
  const now = new Date();
  const nowISO = now.toISOString();

  logger.info('Starting stale trials fix job');

  try {
    // Find stale trials: is_trial=true, trial_end passed, status=active
    const { data: staleTrials, error: fetchError } = await supabase
      .from('subscriptions')
      .select('*')
      .eq('is_trial', true)
      .eq('status', 'active')
      .lt('trial_end', nowISO);

    if (fetchError) throw fetchError;

    if (!staleTrials || staleTrials.length === 0) {
      logger.info('No stale trials found');
      return res.json({ success: true, data: { fixed: 0, message: 'No stale trials found' } });
    }

    logger.info(`Found ${staleTrials.length} stale trials to fix`);

    let fixed = 0;
    let errors = 0;
    const results = [];

    for (const subscription of staleTrials) {
      try {
        // Update subscription
        const { error: updateError } = await supabase
          .from('subscriptions')
          .update({
            is_trial: false,
            updated_at: nowISO
          })
          .eq('id', subscription.id);

        if (updateError) throw updateError;

        // Log trial_converted event
        await logSubscriptionEvent(subscription.user_id, subscription.id, {
          eventType: 'trial_converted',
          platform: subscription.platform,
          productId: subscription.product_id,
          priceAmount: subscription.price_amount,
          priceCurrency: subscription.price_currency || 'USD',
          environment: 'production',
          metadata: {
            source: 'scheduled_stale_trial_fix',
            trial_end: subscription.trial_end,
            fixed_at: nowISO
          }
        });

        fixed++;
        results.push({
          userId: subscription.user_id,
          subscriptionId: subscription.id,
          status: 'fixed'
        });

        logger.info('Fixed stale trial', {
          userId: subscription.user_id,
          subscriptionId: subscription.id,
          platform: subscription.platform
        });
      } catch (err) {
        errors++;
        results.push({
          userId: subscription.user_id,
          subscriptionId: subscription.id,
          status: 'error',
          error: err.message
        });
        logger.error('Failed to fix stale trial', {
          subscriptionId: subscription.id,
          error: err.message
        });
      }
    }

    logger.info('Stale trials fix job completed', { fixed, errors, total: staleTrials.length });

    res.json({
      success: true,
      data: {
        total: staleTrials.length,
        fixed,
        errors,
        results
      }
    });
  } catch (error) {
    logger.error('Stale trials fix job failed', { error: error.message });
    throw error;
  }
}));

// ============================================
// Request Apple Notification History (Admin endpoint)
// Use this to recover missed webhook notifications
// ============================================
router.post('/apple/request-history', authenticate, adminOnly, asyncHandler(async (req, res) => {
  const { startDate, endDate, notificationType } = req.body;

  logger.info('Requesting Apple notification history', {
    startDate,
    endDate,
    notificationType
  });

  // This requires App Store Server API credentials
  // You need to set up these environment variables:
  // - APPLE_ISSUER_ID: From App Store Connect > Users and Access > Keys
  // - APPLE_KEY_ID: The key ID from the .p8 file
  // - APPLE_PRIVATE_KEY: The contents of the .p8 file (base64 encoded)
  // - APPLE_BUNDLE_ID: Your app's bundle ID

  const requiredEnvVars = ['APPLE_ISSUER_ID', 'APPLE_KEY_ID', 'APPLE_PRIVATE_KEY', 'APPLE_BUNDLE_ID'];
  const missingVars = requiredEnvVars.filter(v => !process.env[v]);

  if (missingVars.length > 0) {
    return res.status(400).json({
      success: false,
      error: `Missing required environment variables: ${missingVars.join(', ')}`,
      setup: {
        instructions: 'To use the App Store Server API:',
        steps: [
          '1. Go to App Store Connect > Users and Access > Keys > In-App Purchase',
          '2. Generate a new key and download the .p8 file',
          '3. Set APPLE_ISSUER_ID, APPLE_KEY_ID (from key), APPLE_PRIVATE_KEY (base64 of .p8 contents)',
          '4. Set APPLE_BUNDLE_ID to your app bundle ID (e.g., com.kreativekoala.scribeai)'
        ]
      }
    });
  }

  try {
    const jwt = require('jsonwebtoken');

    // Generate JWT token for Apple
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      iss: process.env.APPLE_ISSUER_ID,
      iat: now,
      exp: now + 3600, // 1 hour
      aud: 'appstoreconnect-v1',
      bid: process.env.APPLE_BUNDLE_ID
    };

    const privateKey = Buffer.from(process.env.APPLE_PRIVATE_KEY, 'base64').toString('utf8');
    const token = jwt.sign(payload, privateKey, {
      algorithm: 'ES256',
      header: {
        alg: 'ES256',
        kid: process.env.APPLE_KEY_ID,
        typ: 'JWT'
      }
    });

    // Request notification history from Apple
    const fetch = require('node-fetch');
    const requestBody = {
      startDate: startDate ? new Date(startDate).getTime() : Date.now() - 90 * 24 * 60 * 60 * 1000, // Default: 90 days ago
      endDate: endDate ? new Date(endDate).getTime() : Date.now()
    };

    if (notificationType) {
      requestBody.notificationType = notificationType;
    }

    const response = await fetch(
      `https://api.storekit.itunes.apple.com/inApps/v1/notifications/history`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(requestBody)
      }
    );

    if (!response.ok) {
      const errorText = await response.text();
      logger.error('Apple API error', { status: response.status, error: errorText });
      return res.status(response.status).json({
        success: false,
        error: `Apple API error: ${response.status}`,
        details: errorText
      });
    }

    const data = await response.json();
    logger.info('Apple notification history received', {
      paginationToken: data.paginationToken,
      notificationCount: data.notificationHistory?.length || 0
    });

    // Process each notification
    const results = [];
    if (data.notificationHistory) {
      for (const signedNotification of data.notificationHistory) {
        try {
          const notification = decodeAppleJWS(signedNotification.signedPayload);
          results.push({
            notificationType: notification.notificationType,
            subtype: notification.subtype,
            environment: notification.data?.environment
          });
        } catch (e) {
          logger.warn('Failed to decode notification', { error: e.message });
        }
      }
    }

    res.json({
      success: true,
      data: {
        paginationToken: data.paginationToken,
        notificationCount: results.length,
        notifications: results
      }
    });
  } catch (error) {
    logger.error('Failed to request Apple notification history', { error: error.message });
    throw error;
  }
}));

// ============================================
// Get transaction history for a user (Admin endpoint)
// Pulls directly from Apple for reconciliation
// ============================================
router.post('/apple/transaction-history', authenticate, adminOnly, asyncHandler(async (req, res) => {
  const { originalTransactionId } = req.body;

  if (!originalTransactionId) {
    return res.status(400).json({
      success: false,
      error: 'Missing originalTransactionId'
    });
  }

  logger.info('Getting Apple transaction history', { originalTransactionId });

  const requiredEnvVars = ['APPLE_ISSUER_ID', 'APPLE_KEY_ID', 'APPLE_PRIVATE_KEY', 'APPLE_BUNDLE_ID'];
  const missingVars = requiredEnvVars.filter(v => !process.env[v]);

  if (missingVars.length > 0) {
    return res.status(400).json({
      success: false,
      error: `Missing required environment variables: ${missingVars.join(', ')}`
    });
  }

  try {
    const jwt = require('jsonwebtoken');

    const now = Math.floor(Date.now() / 1000);
    const payload = {
      iss: process.env.APPLE_ISSUER_ID,
      iat: now,
      exp: now + 3600,
      aud: 'appstoreconnect-v1',
      bid: process.env.APPLE_BUNDLE_ID
    };

    const privateKey = Buffer.from(process.env.APPLE_PRIVATE_KEY, 'base64').toString('utf8');
    const token = jwt.sign(payload, privateKey, {
      algorithm: 'ES256',
      header: {
        alg: 'ES256',
        kid: process.env.APPLE_KEY_ID,
        typ: 'JWT'
      }
    });

    const fetch = require('node-fetch');
    const response = await fetch(
      `https://api.storekit.itunes.apple.com/inApps/v1/history/${originalTransactionId}`,
      {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`
        }
      }
    );

    if (!response.ok) {
      const errorText = await response.text();
      return res.status(response.status).json({
        success: false,
        error: `Apple API error: ${response.status}`,
        details: errorText
      });
    }

    const data = await response.json();

    // Decode transactions
    const transactions = [];
    if (data.signedTransactions) {
      for (const signedTransaction of data.signedTransactions) {
        try {
          const transaction = decodeAppleJWS(signedTransaction);
          transactions.push({
            transactionId: transaction.transactionId,
            originalTransactionId: transaction.originalTransactionId,
            productId: transaction.productId,
            purchaseDate: transaction.purchaseDate ? new Date(transaction.purchaseDate).toISOString() : null,
            expiresDate: transaction.expiresDate ? new Date(transaction.expiresDate).toISOString() : null,
            offerType: transaction.offerType,
            environment: transaction.environment
          });
        } catch (e) {
          logger.warn('Failed to decode transaction', { error: e.message });
        }
      }
    }

    res.json({
      success: true,
      data: {
        bundleId: data.bundleId,
        environment: data.environment,
        transactionCount: transactions.length,
        transactions
      }
    });
  } catch (error) {
    logger.error('Failed to get Apple transaction history', { error: error.message });
    throw error;
  }
}));

// ============================================
// Helper Functions
// ============================================

async function logSubscriptionEvent(userId, subscriptionId, eventData) {
  try {
    await supabase
      .from('subscription_events')
      .insert({
        user_id: userId,
        subscription_id: subscriptionId,
        event_type: eventData.eventType,
        platform: eventData.platform || 'ios',
        product_id: eventData.productId,
        transaction_id: eventData.transactionId,
        original_transaction_id: eventData.originalTransactionId,
        price_amount: eventData.priceAmount,
        price_currency: eventData.priceCurrency,
        environment: eventData.environment,
        raw_notification: eventData.rawNotification,
        metadata: eventData.metadata || {},
        created_at: new Date().toISOString()
      });
  } catch (error) {
    logger.error('Failed to log subscription event', { error: error.message, userId, eventType: eventData.eventType });
  }
}

function decodeAppleJWS(jws) {
  // JWS format: header.payload.signature
  // For now, we just decode the payload (base64url)
  // In production, you should verify the signature
  const parts = jws.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid JWS format');
  }

  const payload = parts[1];
  // Base64url decode
  const decoded = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  return JSON.parse(decoded);
}

function calculateFunnelMetrics(events) {
  const uniqueUsers = new Set();
  const trialStarted = new Set();
  const trialCancelled = new Set();
  const trialConverted = new Set();
  const subscriptionStarted = new Set();
  const subscriptionCancelled = new Set();
  const subscriptionRenewed = new Set();

  events.forEach(e => {
    uniqueUsers.add(e.user_id);

    switch (e.event_type) {
      case 'trial_started':
        trialStarted.add(e.user_id);
        break;
      case 'trial_cancelled':
        trialCancelled.add(e.user_id);
        break;
      case 'trial_converted':
        trialConverted.add(e.user_id);
        break;
      case 'subscription_started':
        subscriptionStarted.add(e.user_id);
        break;
      case 'subscription_cancelled':
        subscriptionCancelled.add(e.user_id);
        break;
      case 'subscription_renewed':
        subscriptionRenewed.add(e.user_id);
        break;
    }
  });

  const trialCount = trialStarted.size;
  const paidCount = subscriptionStarted.size + trialConverted.size;

  return {
    totalUsers: uniqueUsers.size,
    trialStarted: trialStarted.size,
    trialCancelled: trialCancelled.size,
    trialCancelRate: trialCount ? ((trialCancelled.size / trialCount) * 100).toFixed(1) + '%' : '0%',
    trialConverted: trialConverted.size,
    trialConversionRate: trialCount ? ((trialConverted.size / trialCount) * 100).toFixed(1) + '%' : '0%',
    subscriptionStarted: subscriptionStarted.size,
    subscriptionCancelled: subscriptionCancelled.size,
    churnRate: paidCount ? ((subscriptionCancelled.size / paidCount) * 100).toFixed(1) + '%' : '0%',
    subscriptionRenewed: subscriptionRenewed.size
  };
}

function calculateStatusDistribution(subscriptions) {
  const distribution = {
    active: 0,
    cancelled: 0,
    expired: 0,
    grace_period: 0,
    pending: 0,
    trial: 0
  };

  subscriptions.forEach(s => {
    if (s.is_trial && s.status === 'active') {
      distribution.trial++;
    } else {
      distribution[s.status] = (distribution[s.status] || 0) + 1;
    }
  });

  return distribution;
}

function calculateRevenueMetrics(events) {
  let totalRevenue = 0;
  let transactionCount = 0;

  events.forEach(e => {
    if (['subscription_started', 'subscription_renewed', 'trial_converted'].includes(e.event_type)) {
      if (e.price_amount) {
        totalRevenue += parseFloat(e.price_amount);
        transactionCount++;
      }
    }
  });

  return {
    totalRevenue: totalRevenue.toFixed(2),
    transactionCount,
    averageRevenue: transactionCount ? (totalRevenue / transactionCount).toFixed(2) : '0.00'
  };
}

function calculatePlatformBreakdown(subscriptions) {
  const breakdown = { ios: 0, android: 0, web: 0 };

  subscriptions.forEach(s => {
    if (s.status === 'active') {
      breakdown[s.platform] = (breakdown[s.platform] || 0) + 1;
    }
  });

  return breakdown;
}

/**
 * Handle Stripe webhook events - called from app.js
 * This is exported separately because the webhook route needs to be
 * defined before the JSON parser middleware in app.js
 */
/** Another app's subscription on the shared Stripe account: counted, never stored, never reported as a failure. */
function ownSubscription(sub, eventType) {
  if (isOwnScribeSubscription(sub)) return true;
  logger.info('Stripe event for another app ignored', { eventType, subscriptionId: sub && sub.id });
  require('../services/signals').count('stripe_event_other_app', [String(eventType)]);
  return false;
}

async function handleStripeWebhook(event, stripeClient) {
  const subscription = event.data.object;

  switch (event.type) {
    case 'checkout.session.completed': {
      // New subscription created via checkout
      const session = event.data.object;
      if (session.mode === 'subscription' && session.subscription) {
        const stripeSubscription = await stripeClient.subscriptions.retrieve(session.subscription);
        if (ownSubscription(stripeSubscription, event.type)) await handleStripeSubscriptionUpdate(stripeSubscription, 'checkout_completed');
      }
      break;
    }

    case 'customer.subscription.created':
    case 'customer.subscription.updated':
      if (ownSubscription(subscription, event.type)) await handleStripeSubscriptionUpdate(subscription, event.type);
      break;

    case 'customer.subscription.deleted':
      if (ownSubscription(subscription, event.type)) await handleStripeSubscriptionDeleted(subscription);
      break;

    case 'invoice.payment_succeeded':
      // Renewal successful
      if (invoiceSubscriptionId(subscription)) {
        const sub = await stripeClient.subscriptions.retrieve(invoiceSubscriptionId(subscription));
        if (!ownSubscription(sub, event.type)) break;
        await handleStripeSubscriptionUpdate(sub, 'invoice_paid');
        await trackStripeInvoicePaid(subscription, sub);
      }
      break;

    case 'invoice.payment_failed':
      // Payment failed - subscription may go to past_due
      logger.info('Stripe payment failed', {
        customerId: subscription.customer,
        subscriptionId: subscription.subscription
      });
      break;
  }
}

// ============================================
// RevenueCat Webhook - Handle subscription events
// ============================================
router.post('/webhook/revenuecat', express.json(), asyncHandler(async (req, res) => {
  // FAIL CLOSED. This used to only compare when a secret was configured, i.e. with the secret unset (it is not set
  // on Fly) ANY caller could POST an event and set any user's subscription to active. RevenueCat sends the configured
  // Authorization header value verbatim on every delivery.
  const authHeader = req.headers['authorization'];
  const webhookSecret = process.env.REVENUECAT_WEBHOOK_SECRET;

  if (!webhookSecret) {
    logger.error('RevenueCat webhook refused: REVENUECAT_WEBHOOK_SECRET is not configured');
    return res.status(503).json({ error: 'Webhook not configured' });
  }
  if (!secretsMatch(authHeader, webhookSecret)) {
    logger.warn('RevenueCat webhook: invalid authorization header');
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const { event } = req.body;
  if (!event) {
    return res.status(400).json({ error: 'Missing event' });
  }

  const {
    type,
    app_user_id,
    product_id,
    period_type,
    expiration_at_ms,
    store,
    price,
    currency
  } = event;

  logger.info('RevenueCat webhook received', { type, app_user_id, product_id });

  // Map RC event types to internal status
  const RC_EVENT_MAP = {
    INITIAL_PURCHASE:     { status: 'active',       is_trial: false },
    RENEWAL:              { status: 'active',       is_trial: false },
    UNCANCELLATION:       { status: 'active',       is_trial: false },
    TRIAL_STARTED:        { status: 'active',       is_trial: true  },
    TRIAL_CONVERTED:      { status: 'active',       is_trial: false },
    TRIAL_CANCELLED:      { status: 'cancelled',    is_trial: true  },
    CANCELLATION:         { status: 'cancelled',    is_trial: false },
    EXPIRATION:           { status: 'expired',      is_trial: false },
    BILLING_ISSUE:        { status: 'grace_period', is_trial: false },
    SUBSCRIPTION_PAUSED:  { status: 'paused',       is_trial: false },
  };

  const statusUpdate = RC_EVENT_MAP[type];
  if (!statusUpdate) {
    logger.info('RevenueCat webhook: unhandled event type', { type });
    return res.status(200).json({ received: true });
  }

  // For INITIAL_PURCHASE, check if it's actually a trial
  if (type === 'INITIAL_PURCHASE' && period_type === 'TRIAL') {
    statusUpdate.status = 'active';
    statusUpdate.is_trial = true;
  }

  const platform = store === 'PLAY_STORE' ? 'android' : 'ios';
  const expirationDate = expiration_at_ms ? new Date(expiration_at_ms).toISOString() : null;

  try {
    // Look up user by RC app_user_id (stored as user ID)
    const { data: subscription, error: fetchErr } = await supabase
      .from('subscriptions')
      .select('id, user_id')
      .eq('user_id', app_user_id)
      .single();

    if (fetchErr || !subscription) {
      logger.warn('RevenueCat webhook: no subscription found for user', { app_user_id });
      return res.status(200).json({ received: true });
    }

    const updateData = {
      ...statusUpdate,
      product_id: product_id || subscription.product_id,
      platform,
      updated_at: new Date().toISOString(),
      ...(expirationDate && { expiration_date: expirationDate }),
      ...(type === 'TRIAL_CONVERTED' && { trial_end: new Date().toISOString() }),
    };

    const { error: updateErr } = await supabase
      .from('subscriptions')
      .update(updateData)
      .eq('user_id', app_user_id);

    if (updateErr) {
      logger.error('RevenueCat webhook: failed to update subscription', { error: updateErr.message, app_user_id });
      return res.status(500).json({ error: 'Failed to update subscription' });
    }

    // Track the event in metrics
    await trackSubscriptionMetric(
      app_user_id,
      null,
      type.toLowerCase(),
      platform,
      'revenuecat_webhook',
      { product_id, price, currency, period_type }
    ).catch(err => logger.warn('RC webhook metric tracking failed', { err: err.message }));

    logger.info('RevenueCat webhook processed', { type, app_user_id, status: statusUpdate.status });
    res.status(200).json({ received: true });
  } catch (err) {
    logger.error('RevenueCat webhook error', { error: err.message });
    res.status(500).json({ error: 'Internal error' });
  }
}));

// Export both router and webhook handler
module.exports = router;
module.exports.handleStripeWebhook = handleStripeWebhook;
