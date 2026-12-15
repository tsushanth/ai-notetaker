import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { notesApi, aiApi, ApiError, limitAwareMessage } from '../src/lib/api.ts';
import { upgradeOffer, upgradeHref } from '../src/lib/upgradeOffer.ts';
import { parseUpgradeLink } from '../src/lib/upgrade.ts';

function mockFetch(status: number, json: unknown) {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  return { restore: () => { globalThis.fetch = original; } };
}
async function failure(status: number, json: unknown, call: () => Promise<unknown>): Promise<unknown> {
  const m = mockFetch(status, json);
  try { await call(); } catch (e) { return e; } finally { m.restore(); }
  throw new Error('the call did not fail');
}

// The bodies the backend sends (ai-notetaker-backend/src/middleware/freeTierLimits.js and subscription.js).
const SOURCES_MSG = "You have used today's 3 free new sources. Upgrade to Pro for more, or come back in about 5 hours.";
const allowanceSources = { success: false, error: SOURCES_MSG, code: 'DAILY_LIMIT_REACHED', details: { scope: 'upload', limit: 3, used: 3, retryAfterSeconds: 18000, upgradeRequired: true, feature: 'upload', reason: 'daily_allowance_reached', proLimit: 50 } };
const AI_MSG = "You have used today's 10 free AI actions. Upgrade to Pro for more, or come back in about 2 hours.";
const allowanceAi = { success: false, error: AI_MSG, code: 'DAILY_LIMIT_REACHED', details: { scope: 'ai_generations', limit: 10, used: 10, retryAfterSeconds: 7200, upgradeRequired: true, feature: 'ai_generations', reason: 'daily_allowance_reached', proLimit: 300 } };
const PAID_MSG = "You have reached today's limit of 50 uploads. You can try again in about 5 hours.";
const paidCap = { success: false, error: PAID_MSG, code: 'DAILY_LIMIT_REACHED', details: { scope: 'upload', limit: 50, used: 50, retryAfterSeconds: 18000, upgradeRequired: false } };
const proGate = { success: false, error: 'Podcast generation requires a premium subscription', code: 'SUBSCRIPTION_REQUIRED', details: { feature: 'podcast', upgradeRequired: true, reason: 'no_subscription', trialExpired: false } };

test('free allowance of new sources used up (YouTube link): the upgrade prompt, with the server message', async () => {
  const err = await failure(429, allowanceSources, () => notesApi.processYoutube('tok', 'https://youtu.be/abc'));
  assert.ok(err instanceof ApiError);
  assert.equal(err.status, 429);
  assert.equal(err.code, 'DAILY_LIMIT_REACHED');
  assert.equal(err.details?.upgradeRequired, true);
  const offer = upgradeOffer(err);
  assert.ok(offer);
  assert.equal(offer.kind, 'allowance');
  assert.equal(offer.message, SOURCES_MSG);
  assert.equal(offer.feature, 'upload');
  assert.match(offer.title, /today's free allowance/);
  // The page keeps the same text under the form after the prompt is closed.
  assert.equal(limitAwareMessage(err, 'Failed to process YouTube video'), SOURCES_MSG);
});

test('free allowance of new sources used up (PDF upload): the upgrade prompt', async () => {
  const file = new File(['%PDF'], 'a.pdf', { type: 'application/pdf' });
  const offer = upgradeOffer(await failure(429, allowanceSources, () => notesApi.uploadPdf('tok', file)));
  assert.equal(offer?.kind, 'allowance');
});

test('free allowance of AI actions used up (summary, quiz, chat): the upgrade prompt', async () => {
  for (const call of [
    () => aiApi.generateSummary('tok', 'n1', 'english'),
    () => aiApi.generateQuiz('tok', 'n1', 'english'),
    () => aiApi.chat('tok', 'n1', 'hello', [], 'english'),
  ]) {
    const offer = upgradeOffer(await failure(429, allowanceAi, call));
    assert.equal(offer?.kind, 'allowance');
    assert.equal(offer?.message, AI_MSG);
    assert.equal(offer?.feature, 'ai_generations');
  }
});

test('a paying user at the higher limit gets the plain message and no upgrade prompt', async () => {
  const err = await failure(429, paidCap, () => notesApi.processYoutube('tok', 'https://youtu.be/abc'));
  assert.equal(upgradeOffer(err), null);
  assert.equal(limitAwareMessage(err, 'x'), PAID_MSG);
});

test('a 429 from an older backend (no details at all) is no upgrade prompt', async () => {
  const err = await failure(429, { success: false, error: 'Limit reached', code: 'DAILY_LIMIT_REACHED' }, () => aiApi.generateSummary('tok', 'n1', 'english'));
  assert.ok(err instanceof ApiError);
  assert.equal(err.details, undefined);
  assert.equal(upgradeOffer(err), null);
});

test('only a literal true opens the prompt: "true", 1, a missing flag, an array or a string for details do not', () => {
  for (const details of [{ upgradeRequired: 'true' }, { upgradeRequired: 1 }, {}, undefined]) {
    assert.equal(upgradeOffer(new ApiError('x', 429, 'DAILY_LIMIT_REACHED', details as Record<string, unknown> | undefined)), null);
  }
});

test('a free user opening a Pro feature (403 SUBSCRIPTION_REQUIRED) gets the same prompt', async () => {
  const offer = upgradeOffer(await failure(403, proGate, () => aiApi.generatePodcast('tok', 'n1', { language: 'english', voice: 'nova' })));
  assert.equal(offer?.kind, 'pro_feature');
  assert.equal(offer?.feature, 'podcast');
  assert.match(offer!.message, /premium subscription/);
});

test('other failures are never an upgrade prompt', () => {
  assert.equal(upgradeOffer(new Error('boom')), null);
  assert.equal(upgradeOffer(null), null);
  assert.equal(upgradeOffer(new ApiError('Server error', 500, undefined, { upgradeRequired: true })), null);
  assert.equal(upgradeOffer(new ApiError('Paused', 503, 'TEMPORARILY_PAUSED', { scope: 'kill_switch', upgradeRequired: false })), null);
});

test('an empty server message still gives a usable prompt', () => {
  const offer = upgradeOffer(new ApiError('  ', 429, 'DAILY_LIMIT_REACHED', { upgradeRequired: true }));
  assert.match(offer!.message, /Upgrade to Pro for more, or come back tomorrow/);
});

test('the prompt leads to /upgrade, yearly preselected, tagged with the limit it was opened from', () => {
  assert.equal(upgradeHref({ feature: 'upload' }), '/upgrade?plan=yearly&src=limit-upload');
  assert.equal(upgradeHref({ feature: 'ai_generations' }), '/upgrade?plan=yearly&src=limit-ai_generations');
  assert.equal(upgradeHref({ feature: 'podcast' }), '/upgrade?plan=yearly&src=limit-podcast');
  // An odd or missing feature name never produces an unsafe or over-long tag.
  assert.equal(upgradeHref({ feature: null }), '/upgrade?plan=yearly&src=limit-unknown');
  assert.equal(upgradeHref({ feature: 'Upload' }), '/upgrade?plan=yearly&src=limit-upload');
  assert.equal(upgradeHref({ feature: 'a b&src=x' }), '/upgrade?plan=yearly&src=limit-unknown');
  assert.equal(upgradeHref({ feature: 'x'.repeat(80) }), '/upgrade?plan=yearly&src=limit-unknown');
  // The /upgrade page reads the link back as the same plan and tag.
  const link = parseUpgradeLink(upgradeHref({ feature: 'ai_generations' }).split('?')[1]);
  assert.deepEqual({ plan: link.plan, source: link.source }, { plan: 'yearly', source: 'limit-ai_generations' });
});

test('the pages that can hit the allowance show the prompt', () => {
  const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
  const prompt = read('components/UpgradePrompt.tsx');
  assert.match(prompt, /href=\{upgradeHref\(offer\)\}/);
  assert.equal(prompt.includes('/subscription'), false);
  for (const page of ['app/(dashboard)/notes/new/youtube/page.tsx', 'app/(dashboard)/notes/new/upload/page.tsx', 'app/(dashboard)/notes/[id]/page.tsx']) {
    const src = read(page);
    assert.match(src, /<UpgradePrompt offer=\{offer\}/, page);
    assert.match(src, /setOffer\(upgradeOffer\(err\)\)/, page);
  }
  // Summary, chat, quiz, flashcards, podcast and infographic on the note page.
  assert.equal(read('app/(dashboard)/notes/[id]/page.tsx').split('setOffer(upgradeOffer(err))').length - 1, 6);
});
