#!/usr/bin/env node
/**
 * One-off (2026-12-18): bring the Android rows that give Pro today without a Google check under Google's answer.
 *
 *   flyctl ssh console -a ai-notetaker-backend -C "node scripts/play-backfill.js"           # dry run: prints the plan
 *   flyctl ssh console -a ai-notetaker-backend -C "node scripts/play-backfill.js --apply"   # writes
 *
 * For each android row with status active / cancelled / grace_period that is not verified:
 *   - with a Play order id (GPA.…): the Orders API gives its purchase token, Google is asked, the token is stored and
 *     linked to the account (play_purchases), and the row follows Google's answer (Pro until Google's end date, or ended).
 *   - without an order id (older app versions sent none on restore): nothing can be asked yet. Pro is kept until the end
 *     of the period bought (created_at + one period + 7 days), instead of forever; the next app start with a version
 *     that sends the token verifies it and, if it renewed, removes the end date. A bound already in the past is not
 *     applied (listed for the owner instead): nobody loses Pro today because of this script.
 * The state before is kept on the row in metadata.pre_backfill. Prints account ids only (no emails, tokens or order ids).
 */
const apply = process.argv.includes('--apply');
const db = require('../src/config/supabase').supabaseAdmin;
const play = require('../src/utils/playVerify');
const pp = require('../src/services/playPurchases');
const { tokenHash } = require('../src/utils/subscriptionTrust');

const DAY = 86400_000;
const periodMs = (productId) => (/year|annual/i.test(productId || '') ? 366 * DAY : 31 * DAY);

(async () => {
  if (!play.isConfigured()) throw new Error('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is not set');
  const now = Date.now();
  const { data: rows, error } = await db.from('subscriptions').select('*').eq('platform', 'android').in('status', ['active', 'cancelled', 'grace_period']);
  if (error) throw error;
  const todo = rows.filter((r) => r.metadata?.verified !== true);
  console.log(`${apply ? 'APPLY' : 'DRY RUN'}: ${rows.length} android rows give or may give Pro, ${todo.length} not verified`);
  for (const r of todo) {
    const who = r.user_id.slice(0, 8);
    const before = { status: r.status, current_period_end: r.current_period_end, at: new Date(now).toISOString() };
    const orderId = String(r.original_transaction_id || '');
    if (orderId.startsWith('GPA.')) {
      const token = await play.tokenForOrder(orderId.replace(/\.\.\d+$/, ''));
      if (!token) { console.log(`${who} ${r.product_id}: order not found at Google -> left unchanged, ask the owner`); continue; }
      const v = await play.verifySubscription({ purchaseToken: token, productId: r.product_id });
      const owner = await pp.ownerOf(db, tokenHash(token));
      if (owner && owner !== r.user_id) { console.log(`${who}: token belongs to another account -> left unchanged`); continue; }
      console.log(`${who} ${r.product_id}: Google ${v.result} (${v.state || v.reason}) ends ${v.expiresAt || '-'} test=${!!v.testPurchase} -> ${v.result === 'entitled' ? 'keeps Pro, verified' : v.result === 'not_entitled' ? 'Pro ends (Google says it ended)' : 'left unchanged'}`);
      if (!apply || !['entitled', 'not_entitled'].includes(v.result)) continue;
      await db.from('subscriptions').update({ metadata: { ...r.metadata, pre_backfill: before } }).eq('user_id', r.user_id);
      await pp.remember(db, { token, userId: r.user_id, verification: v, source: 'backfill' }, now);
      console.log(`   applied: ${await pp.applyToAccount(db, r.user_id, token, v, now)}`);
      continue;
    }
    if (r.current_period_end) { console.log(`${who} ${r.product_id}: no order id, already has an end date ${r.current_period_end} -> unchanged`); continue; }
    const bound = new Date(Date.parse(r.created_at) + periodMs(r.product_id) + 7 * DAY);
    if (bound.getTime() <= now) { console.log(`${who} ${r.product_id}: no order id, bound ${bound.toISOString()} already passed -> unchanged, ask the owner`); continue; }
    console.log(`${who} ${r.product_id}: no order id -> keeps Pro until ${bound.toISOString()} unless Google confirms a renewal first`);
    if (!apply) continue;
    const { error: e } = await db.from('subscriptions').update({
      current_period_end: bound.toISOString(),
      updated_at: new Date(now).toISOString(),
      metadata: { ...r.metadata, pre_backfill: before, legacy_unverified: true, legacy_bound: 'created_at + one period + 7 days' },
    }).eq('user_id', r.user_id);
    if (e) throw e;
    console.log('   applied: bounded');
  }
})().then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); });
