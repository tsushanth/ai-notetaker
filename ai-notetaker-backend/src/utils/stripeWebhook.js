/**
 * Stripe webhook signature check that FAILS CLOSED.
 *
 * Before 2026-11-01 the route accepted any request when the Stripe-Signature header was absent
 * (`if (webhookSecret && sig) verify else parse the body as trusted`), so anyone could POST a forged
 * subscription event and grant themselves a plan. Stripe always sends the header, so refusing a request
 * without it can never reject a genuine event.
 *
 * Returns { ok: true, event } or { ok: false, status, code, message }.
 */
function verifyStripeWebhook({ stripe, rawBody, signature, secret }) {
  if (!secret) {
    return { ok: false, status: 503, code: 'NO_WEBHOOK_SECRET', message: 'Stripe webhook secret is not configured' };
  }
  if (!signature) {
    return { ok: false, status: 400, code: 'MISSING_SIGNATURE', message: 'Missing Stripe-Signature header' };
  }
  try {
    return { ok: true, event: stripe.webhooks.constructEvent(rawBody, signature, secret) };
  } catch (err) {
    return { ok: false, status: 400, code: 'BAD_SIGNATURE', message: err.message };
  }
}

/**
 * Stripe's subscription status as a value the `subscriptions.status` column accepts (its CHECK allows only active,
 * cancelled, expired, grace_period, pending). Before, any status other than active/trialing was written as is, so
 * 'past_due', 'unpaid', 'canceled', 'incomplete' and 'paused' were rejected by the database and the row kept saying active.
 *   past_due            -> grace_period (Stripe is retrying the card; paid through current_period_end)
 *   incomplete          -> pending      (first payment not confirmed: grants nothing)
 *   everything else     -> expired
 */
function mapStripeStatus(status) {
  if (status === 'active' || status === 'trialing') return 'active';
  if (status === 'past_due') return 'grace_period';
  if (status === 'incomplete') return 'pending';
  return 'expired';
}

/** Period bounds in seconds. Newer Stripe API versions carry them on the subscription item, not the subscription. */
function stripePeriod(subscription) {
  const item = subscription && subscription.items && subscription.items.data && subscription.items.data[0];
  return {
    start: (subscription && subscription.current_period_start) || (item && item.current_period_start) || null,
    end: (subscription && subscription.current_period_end) || (item && item.current_period_end) || null,
  };
}

/** The subscription id an invoice belongs to (old and new invoice shapes), or null. */
function invoiceSubscriptionId(invoice) {
  const direct = invoice && invoice.subscription;
  if (direct) return typeof direct === 'string' ? direct : direct.id || null;
  const nested = invoice && invoice.parent && invoice.parent.subscription_details && invoice.parent.subscription_details.subscription;
  if (nested) return typeof nested === 'string' ? nested : nested.id || null;
  return null;
}

/**
 * " [case <id>]" for the end of a report's first line. Only a Stripe checkout session or subscription id is let through
 * (cs_..., sub_...: letters, digits and underscores), so nothing else can reach a report by this route.
 * The failure reporter pages web_checkout reports that carry this tag (its STATE_RULES match on "[case "): keep the wording.
 */
function caseTag(id) {
  const s = String(id ?? '');
  return ` [case ${/^(cs|sub)_[A-Za-z0-9_]{1,120}$/.test(s) ? s : 'unknown'}]`;
}

// One Stripe account serves every app (VibeBuild, Meeting Mind, ReadAloud, TidyMail, ...), and every app's webhook receives
// every app's events. The same person can be one Stripe customer for several apps, so matching by customer or by
// metadata.userId alone can give ScribeAI Premium for another app's payment, or change a ScribeAI row from another app's
// cancellation. Only subscriptions to ScribeAI's own product (or one of its configured prices) are ScribeAI's.
const SCRIBEAI_PRODUCT = 'prod_ThJm1nwmVn3Jym'; // "Scribe AI Premium": $9.99 monthly, $29.99 and $49.99 yearly (2026-12-15)

function scribeProducts(env = process.env) {
  return new Set([SCRIBEAI_PRODUCT, ...String(env.STRIPE_SCRIBEAI_PRODUCTS || '').split(',').map((x) => x.trim()).filter(Boolean)]);
}

/** True only when an item of the subscription is a ScribeAI price: its product is ScribeAI's, or the price is one we sell. */
function isScribeSubscription(subscription, { prices = [], env = process.env } = {}) {
  const items = (subscription && subscription.items && subscription.items.data) || [];
  const products = scribeProducts(env);
  const ownPrices = new Set(prices.filter(Boolean));
  return items.some((item) => {
    const price = item && item.price;
    if (!price) return false;
    const product = typeof price.product === 'string' ? price.product : price.product && price.product.id;
    return products.has(product) || ownPrices.has(price.id);
  });
}

// The prices ScribeAI's checkout sells. Hardcoded fallbacks so deploys can't wipe them.
const STRIPE_PRICES = {
  monthly: process.env.STRIPE_PRICE_MONTHLY || 'price_1Ssq3iKFBTQTkmztweW9EgST',
  yearly: process.env.STRIPE_PRICE_YEARLY || 'price_1Sjv8UKFBTQTkmztT2AC3ae9'
};

/**
 * The one check every Stripe path uses (webhook, the older router webhook, the web checkout watch): ScribeAI's product, or
 * one of the prices above.
 */
function isOwnScribeSubscription(subscription) {
  return isScribeSubscription(subscription, { prices: Object.values(STRIPE_PRICES) });
}

module.exports = { verifyStripeWebhook, mapStripeStatus, stripePeriod, invoiceSubscriptionId, caseTag, isScribeSubscription, isOwnScribeSubscription, STRIPE_PRICES, SCRIBEAI_PRODUCT };
