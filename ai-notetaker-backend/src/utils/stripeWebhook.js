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

module.exports = { verifyStripeWebhook, mapStripeStatus, stripePeriod, invoiceSubscriptionId, caseTag };
