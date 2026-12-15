import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  parseUpgradeLink, upgradePath, signInThenCheckoutUrl, upgradePlans, perMonth, cleanSource, alreadySubscribed, manageHint,
  visitorId, VISITOR_KEY, formatAmount,
} from '../src/lib/upgrade.ts';
import { safeNext } from '../src/lib/session.ts';

const here = dirname(fileURLToPath(import.meta.url));
const web = (p: string) => readFileSync(join(here, '..', 'src', p), 'utf8');
const backend = (p: string) => readFileSync(join(here, '..', '..', 'ai-notetaker-backend', 'src', p), 'utf8');

const PRICES = [
  { id: 'price_m', plan: 'monthly', amount: 999, currency: 'usd', interval: 'month', trialDays: 7 },
  { id: 'price_y', plan: 'yearly', amount: 2999, currency: 'usd', interval: 'year', trialDays: 7 },
];

test('the email link is read: plan, source, and nothing else is trusted', () => {
  assert.deepEqual(parseUpgradeLink('?plan=yearly&src=winback-email'), { plan: 'yearly', source: 'winback-email', checkout: false, cancelled: false });
  assert.deepEqual(parseUpgradeLink('plan=monthly&src=Winback_Email'), { plan: 'monthly', source: 'winback_email', checkout: false, cancelled: false });
  assert.deepEqual(parseUpgradeLink(''), { plan: null, source: null, checkout: false, cancelled: false });
  assert.deepEqual(parseUpgradeLink('?plan=lifetime&src=<script>'), { plan: null, source: null, checkout: false, cancelled: false });
  assert.equal(parseUpgradeLink('?cancelled=true').cancelled, true);
});

test('checkout=1 only counts together with a valid plan', () => {
  assert.equal(parseUpgradeLink('?plan=yearly&checkout=1').checkout, true);
  assert.equal(parseUpgradeLink('?checkout=1').checkout, false);
  assert.equal(parseUpgradeLink('?plan=weekly&checkout=1').checkout, false);
});

test('a source tag has the same shape the backend accepts', () => {
  assert.equal(cleanSource('winback-email'), 'winback-email');
  for (const bad of ['', '-x', 'a b', 'a/b', 'x'.repeat(65), null, undefined]) assert.equal(cleanSource(bad), null);
  assert.ok(backend('utils/stripeCheckout.js').includes('/^[a-z0-9][a-z0-9._-]{0,63}$/'));
  assert.ok(web('lib/upgrade.ts').includes('/^[a-z0-9][a-z0-9._-]{0,63}$/'));
});

test('a signed-out visitor is sent to the existing sign-in page and comes back into checkout for the same plan and source', () => {
  const url = signInThenCheckoutUrl('yearly', 'winback-email');
  assert.ok(url.startsWith('/login?next='));
  const next = new URLSearchParams(url.split('?')[1]).get('next');
  assert.equal(next, '/upgrade?plan=yearly&src=winback-email&checkout=1');
  assert.equal(safeNext(next), next, 'the sign-in page must accept this return address');
  assert.deepEqual(parseUpgradeLink(next!.split('?')[1]), { plan: 'yearly', source: 'winback-email', checkout: true, cancelled: false });
  assert.equal(signInThenCheckoutUrl('monthly', null), `/login?next=${encodeURIComponent('/upgrade?plan=monthly&checkout=1')}`);
});

test('upgradePath builds the link and drops an unsafe source', () => {
  assert.equal(upgradePath(), '/upgrade');
  assert.equal(upgradePath({ plan: 'yearly', source: 'winback-email' }), '/upgrade?plan=yearly&src=winback-email');
  assert.equal(upgradePath({ plan: 'yearly', source: 'a b' }), '/upgrade?plan=yearly');
  assert.equal(upgradePath({ source: 'x', checkout: true }), '/upgrade?src=x');
});

test('plans show the amounts the prices endpoint returned, yearly first', () => {
  const plans = upgradePlans(PRICES);
  assert.deepEqual(plans.map((p) => [p.key, p.name, p.price, p.period, p.trialDays]), [
    ['yearly', 'Yearly', '$29.99', '/year', 7],
    ['monthly', 'Monthly', '$9.99', '/month', 7],
  ]);
  assert.equal(perMonth(PRICES), '$2.50/month');
  assert.equal(formatAmount(4899, 'eur'), '€48.99');
});

test('an older backend answer without `plan` is matched by interval', () => {
  const plans = upgradePlans([{ id: 'a', amount: 500, currency: 'usd', interval: 'month' }, { id: 'b', amount: 4000, currency: 'usd', interval: 'year' }]);
  assert.deepEqual(plans.map((p) => p.price), ['$40.00', '$5.00']);
});

test('when the prices cannot be read both plans are still offered, with no amount and no trial claim', () => {
  for (const input of [[], null, undefined, [{ id: 'x', amount: null, currency: null, interval: null }]]) {
    const plans = upgradePlans(input as never);
    assert.deepEqual(plans.map((p) => [p.key, p.price, p.trialDays]), [['yearly', null, null], ['monthly', null, null]]);
  }
  assert.equal(perMonth([]), null);
});

test('an account with an active subscription is recognised, whatever platform it came from', () => {
  assert.equal(alreadySubscribed({ isSubscribed: true, platform: 'android' }), true);
  assert.equal(alreadySubscribed({ isSubscribed: false }), false);
  assert.equal(alreadySubscribed(null), false);
  assert.match(manageHint('web'), /Settings/);
  assert.match(manageHint('ios'), /App Store/);
  assert.match(manageHint('android'), /Play Store/);
  assert.match(manageHint(undefined), /app where you subscribed/);
});

test('the visitor id is created once and reused; a broken storage gives null, never an error', () => {
  const mem = new Map<string, string>();
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); } };
  const first = visitorId(storage, () => 'abc-123-def-456');
  assert.equal(first, 'abc-123-def-456');
  assert.equal(mem.get(VISITOR_KEY), first);
  assert.equal(visitorId(storage, () => 'another-id-000'), first);
  assert.equal(visitorId(null, () => 'abc-123-def-456'), null);
  assert.equal(visitorId({ getItem: () => { throw new Error('blocked'); }, setItem: () => {} }, () => 'abc-123-def-456'), null);
  assert.equal(visitorId({ getItem: () => null, setItem: () => {} }, () => 'short'), null);
});

test('the page: one button per plan, none for a subscriber, checkout carries the source, the visit is counted', () => {
  const page = web('app/(checkout)/upgrade/page.tsx');
  assert.match(page, /subscribed \? \([\s\S]*You already have ScribeAI Premium/);
  assert.match(page, /plans\.map\(\(plan\) =>[\s\S]*onClick=\{\(\) => choosePlan\(plan\.key\)\}/);
  assert.match(page, /createCheckout\(token, plan, undefined, link\.source\)/);
  assert.match(page, /signInThenCheckoutUrl\(plan, link\.source\)/);
  assert.match(page, /trackUpgradeView\(/);
  assert.match(page, /if \(!subscribed\) void startCheckout\(link\.plan\)/);
  assert.match(page, /FREE_FOR_EVERYONE/);
  assert.match(page, /PREMIUM_PERKS/);
});

test('the API client sends the visit to the public route and the source with the checkout', () => {
  const api = web('lib/api.ts');
  assert.match(api, /'\/api\/subscriptions\/track\/web'/);
  assert.match(api, /eventType: 'paywall_viewed'/);
  assert.match(api, /body: \{ plan, priceId, \.\.\.\(source \? \{ source \} : \{\}\) \}/);
  assert.match(backend('routes/subscriptions.js'), /router\.post\('\/track\/web', optionalAuth/);
});

test('/subscription (Stripe cancel link, old links) forwards to /upgrade with its query string', () => {
  assert.match(web('app/(checkout)/subscription/page.tsx'), /window\.location\.replace\(`\/upgrade\$\{window\.location\.search\}`\)/);
  assert.match(backend('routes/subscriptions.js'), /\/subscription\?cancelled=true/);
});

test('Settings opens checkout for the plan of the button pressed (it used to send "monthly" for both)', () => {
  const settings = web('app/(dashboard)/settings/page.tsx');
  assert.doesNotMatch(settings, /createCheckout\(token, 'monthly'/);
  assert.match(settings, /plan\.plan \|\| \(plan\.interval === 'year' \? 'yearly' : 'monthly'\)/);
});
