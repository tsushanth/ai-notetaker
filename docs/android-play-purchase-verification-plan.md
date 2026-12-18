# ScribeAI Android: verify Play purchases on the server (plan, 2026-12-18)

## The gap

- `android/.../utils/SubscriptionManager.kt` `syncWithServer()` posts `POST /api/subscriptions/sync` with `productId`, `status: "active"`,
  `orderId`, price text. No `purchaseToken`.
- `ai-notetaker-backend/src/routes/subscriptions.js` `POST /sync` (line ~29) writes whatever `status` the body says into `subscriptions`,
  for any signed-in user. Nothing asks Google whether the purchase exists, is paid, or is still active.
- So any signed-in account can grant itself premium with one request, and a refunded or cancelled Play subscription stays `active`
  on the server until the app happens to sync `cancelled` (no Play RTDN, no RevenueCat on Android; `/webhook/revenuecat` exists but
  the Android app does not use RevenueCat).
- `ai-notetaker-backend` has no Play credential (`flyctl secrets list`: only Google OAuth client ids).

## Plan

1. **Credential (owner, ~10 min).** A Google Cloud service account with Play Console access to ScribeAI ("View financial data,
   orders and cancellation survey responses" + "Manage orders and subscriptions"). RiddleVerse already has one
   (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` on `quiz-web-frontend`); if it belongs to the same Play developer account, the owner only adds
   ScribeAI to its app permissions in Play Console > Users and permissions. Then set it as a NEW secret
   `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` on `ai-notetaker-backend`.
2. **Backend verifier (~3 h).** `src/services/playVerifier.js`: JWT service-account auth, `purchases.subscriptionsv2.get(packageName,
   token)`; map `subscriptionState` (ACTIVE, IN_GRACE_PERIOD, ON_HOLD, PAUSED, CANCELED (still entitled until expiry), EXPIRED) and
   `lineItems[].expiryTime`, `acknowledgementState`, `linkedPurchaseToken` (upgrade chains), `testPurchase`. Reuse the pattern of
   RiddleVerse `web/backend/routes/coins.routes.js`. Store `purchase_token` (hash + raw, needed for re-checks) on `subscriptions`
   (migration), unique per token so one purchase cannot unlock two accounts.
3. **`/sync` for Android (~1 h).** When `platform === "android"`: require `purchaseToken`, verify, and write status and
   `current_period_end` from Google's answer, never from the body. Rollout switch `PLAY_VERIFY_MODE`:
   `log` (verify and log mismatches, still accept), then `enforce`. Old app versions send no token: in `log` mode they keep working;
   in `enforce` mode an android `/sync` without a token is refused with `purchase_token_required` (the app keeps its local state and
   the server entitlement simply is not granted until the user updates).
4. **Android (~1 h + release).** Send `purchase.purchaseToken` and `packageName` in `SubscriptionSyncRequest` from `handlePurchase`,
   `checkExistingSubscriptions` and `restorePurchases`. Release at 100% with tag and DEPLOYED record.
5. **Keep it current (~3 h).** Play Real-time developer notifications: a Pub/Sub topic with a push subscription to a new
   `POST /api/subscriptions/webhook/play` (verify the Pub/Sub OIDC token), re-verify the token on each notification and update the row;
   plus a daily job re-verifying android rows whose `current_period_end` passed. Pub/Sub at this volume is inside the free tier.
   Needs the owner to set the topic in Play Console > Monetization setup.
6. **Backfill (~1 h).** For existing android `active` rows with an `original_transaction_id` (order id) but no token: list them,
   check against Play's orders (`orders` / voided purchases API), and decide with the owner before downgrading anyone.
7. **Alerts.** Refunds and chargebacks: Play voided-purchases API polled daily, or RTDN `SUBSCRIPTION_REVOKED`, posted to the
   app-failure-reporter alert contract as `scribeai/payments.refund` (digest), same as Stripe and RevenueCat (`docs/PAYMENTS.md` there).

## Size

About 1.5 to 2 days of work including tests, the Android release and RTDN, plus two owner steps (service-account permission, RTDN topic).
More than a day, so this ships as a draft PR with the plan only. Not started: no code here touches the web checkout files
(another session is working a web checkout incident).
