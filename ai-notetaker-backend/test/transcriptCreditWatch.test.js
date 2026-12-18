// The owner is told before the Supadata credits run out, when the balance cannot be read, and when a live request is refused for them.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
const stub = (rel, exports) => { const abs = require.resolve(rel); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports }; };
stub('../src/utils/logger', { logger: { info() {}, warn() {}, error() {}, debug() {} } });
const reports = []; const beats = [];
stub('../src/utils/failureReporter', {
  reportFailure: async (flow, err, ctx) => { reports.push({ flow, message: err.message, ctx }); },
  reportCounted: (flow, message, ctx) => { reports.push({ flow, message, ctx }); return true; },
  heartbeat: async (job) => { beats.push(job); }, reportBackendError() {},
});
stub('../src/services/noteService', { createNote: async (userId, n) => ({ id: 'n1', user_id: userId, ...n }) });

const watch = require('../src/services/transcriptCreditWatch');
const { MemoryStore } = require('../src/services/costGuard');
const { createSupadataClient, SupadataError } = require('../src/services/supadataClient');
const { YouTubeTranscriptService } = require('../src/services/youtubeTranscriptService');
const { createTranscriptGeneration } = require('../src/services/transcriptGeneration');

const HOUR = 3600_000;
const T0 = Date.parse('2026-12-15T00:10:00Z');

/** One server process per harness(); pass the same store to play the other machine, or the same one after a restart. */
function harness({ store = new MemoryStore(), env = {} } = {}) {
  watch._resetForTests(); reports.length = 0; beats.length = 0;
  const pass = (used, max, hours = 0) => watch.checkTranscriptCredits({ supadata: { balance: async () => { if (used instanceof Error) throw used; return { plan: 'Pro', used, max }; } }, store, env, now: T0 + hours * HOUR });
  return { pass, store };
}
const flows = () => reports.map((r) => r.flow);

test('70% and 90% are two flows; the plan size comes from the vendor and the numbers stay out of the first line', async () => {
  const { pass } = harness();
  await pass(2099, 3000, 0);
  assert.deepEqual(flows(), []);
  await pass(2100, 3000, 1);
  await pass(2699, 3000, 2);
  assert.deepEqual(flows(), ['transcript_credits_low']);
  await pass(2700, 3000, 3);
  assert.deepEqual(flows(), ['transcript_credits_low', 'transcript_credits_critical']);
  assert.deepEqual([reports[1].ctx.used, reports[1].ctx.max, reports[1].ctx.left, reports[1].ctx.used_percent], ['2700', '3000', '300', '90']);
  for (const m of Object.values(watch.MESSAGES)) assert.doesNotMatch(m, /\d|\n/);
  assert.equal(beats.length, 4);
  const big = harness();
  await big.pass(2700, 30000);
  assert.deepEqual(flows(), []);
});

test('a level is repeated once a day, not once an hour, and the lower one stops when the higher one is reached', async () => {
  const { pass } = harness();
  for (let h = 0; h < 48; h += 1) await pass(2200, 3000, h);
  assert.deepEqual(flows(), ['transcript_credits_low', 'transcript_credits_low']);
  for (let h = 48; h < 72; h += 1) await pass(3000, 3000, h);
  assert.deepEqual(flows().slice(2), ['transcript_credits_critical']);
  assert.equal(reports[2].ctx.left, '0');
});

test('a restart or the second machine does not repeat the report of the day', async () => {
  const { pass, store } = harness();
  await pass(2800, 3000, 0);
  assert.equal(reports.length, 1);
  const other = harness({ store });
  await other.pass(2800, 3000, 1);
  assert.equal(reports.length, 0);
});

test('when the claim cannot be asked, or the store is paused, the owner is told anyway', async () => {
  for (const broken of ['down', 'paused']) {
    const store = new MemoryStore(); store[broken] = true;
    const { pass } = harness({ store });
    await pass(2800, 3000, 0);
    await pass(2800, 3000, 1);
    assert.deepEqual(flows(), ['transcript_credits_critical'], broken);
  }
});

test('a new cycle or a bigger plan arms the levels again, the same day too; a small correction does not', async () => {
  const { pass } = harness();
  await pass(2110, 3000, 0);
  await pass(2080, 3000, 1); // the vendor corrected a precharge
  await pass(2120, 3000, 2);
  assert.equal(reports.length, 1);
  await pass(5, 3000, 3); // new cycle
  await pass(2100, 3000, 4);
  assert.equal(reports.length, 2);
  await pass(2100, 30000, 5); // bigger plan
  await pass(21000, 30000, 6);
  assert.deepEqual(flows(), Array(3).fill('transcript_credits_low'));
});

test('moving to a smaller plan is judged on the new size at once', async () => {
  const { pass } = harness();
  await pass(2800, 30000, 0);
  await pass(2800, 3000, 1);
  assert.deepEqual(flows(), ['transcript_credits_critical']);
});

test('thresholds come from the environment; nonsense falls back to the defaults', async () => {
  const set = harness({ env: { TRANSCRIPT_CREDIT_WARN_PERCENT: '50', TRANSCRIPT_CREDIT_CRITICAL_PERCENT: '80' } });
  await set.pass(1500, 3000, 0); await set.pass(2400, 3000, 1);
  assert.deepEqual(flows(), ['transcript_credits_low', 'transcript_credits_critical']);
  const bad = harness({ env: { TRANSCRIPT_CREDIT_WARN_PERCENT: 'abc', TRANSCRIPT_CREDIT_CRITICAL_PERCENT: '900' } });
  await bad.pass(2000, 3000, 0); await bad.pass(2700, 3000, 1);
  assert.deepEqual(flows(), ['transcript_credits_critical']);
});

test('an unreadable balance is reported after three hours, once a day, without a heartbeat; one good answer starts the count again', async () => {
  const { pass } = harness();
  const down = new SupadataError('timeout', 'TimeoutError');
  assert.equal(await pass(down, 0, 0), null);
  await pass(down, 0, 1); await pass(down, 0, 2);
  await pass(100, 3000, 3);
  await pass(down, 0, 4); await pass(NaN, 3000, 5); await pass(0, 0, 6);
  assert.deepEqual(flows(), []);
  assert.equal(beats.length, 1);
  for (let h = 7; h < 24; h += 1) await pass(down, 0, h);
  assert.deepEqual(flows(), ['transcript_credits_unreadable']);
  assert.equal(reports[0].ctx.code, 'timeout');
  assert.equal(reports[0].ctx.unreadable_hours, '3');
});

// ------------------------------------------------------------------ live requests

const VIDEO = 'https://youtu.be/abcDEF12_-3';
// Bodies as documented on https://docs.supadata.ai/errors/limit-exceeded and /errors/payment-failed
const USED_UP = { error: 'limit-exceeded', message: 'Limit Exceeded', details: 'Plan usage limit was exceeded.', upgradeUrl: 'https://dash.supadata.ai/organizations/org-1/settings/organization/billing' };
const TOO_FAST = { error: 'limit-exceeded', message: 'Limit Exceeded', details: 'Request rate limit on current plan was exceeded.' };
const UNPAID = { error: 'payment-failed', message: 'Payment Failed', billingUrl: 'https://dash.supadata.ai/organizations/org-1/settings/organization/billing' };
const ME = (usedCredits, maxCredits = 3000) => [200, { organizationId: 'org-1', plan: 'Pro', usedCredits, maxCredits }];
const EMPTY = ME(3000); const LEFT = ME(2950);
const vendor = (answers, calls = []) => createSupadataClient({ apiKey: 'k', fetchImpl: async (url) => {
  const u = new URL(url); calls.push(u.pathname);
  const [status, body] = answers(u);
  return { status, ok: status >= 200 && status < 300, headers: { get: () => null }, json: async () => body };
} });
/** `answers` for the captions/metadata/generate requests; `me` for GET /v1/me (the balance). */
function service(answers, { title = 'T', me = EMPTY, calls = [] } = {}) {
  harness();
  const supadata = vendor((u) => (u.pathname.endsWith('/me') ? (typeof me === 'function' ? me() : me) : answers(u)), calls);
  const ledger = { latest: async () => null, reserve: async () => ({ ok: true, id: 1, month_credits: 5 }), update: async () => {}, findNote: async () => null };
  const s = new YouTubeTranscriptService({ supadata, generation: createTranscriptGeneration({ supadata, ledger, env: { YOUTUBE_GENERATE_ENABLED: 'true' } }) });
  s.getVideoInfo = async () => ({ title });
  return s;
}
const settle = () => watch._settled();

test('a captions request refused because the credits are used up is reported at once, confirmed by the balance', async () => {
  for (const body of [USED_UP, TOO_FAST]) { // the balance decides, whatever the answer looks like
    await assert.rejects(service(() => [429, body]).processVideoUrl('u1', VIDEO), { publicCode: 'TRANSCRIPT_SERVICE_ERROR' });
    await settle();
    assert.deepEqual(flows(), ['transcript_credits_exhausted']);
    assert.equal(reports[0].message, watch.MESSAGES.exhausted);
    assert.deepEqual([reports[0].ctx.basis, reports[0].ctx.used, reports[0].ctx.max, reports[0].ctx.request], ['balance', '3000', '3000', 'captions']);
    assert.doesNotMatch(JSON.stringify(reports), /org-1|abcDEF12/);
  }
});

test('the same vendor code with credits left on the balance is a rate limit, not used-up credits; nor is a vendor fault', async () => {
  for (const [answer, me] of [[[429, TOO_FAST], LEFT], [[429, USED_UP], LEFT], [[500, { error: 'internal-error' }], EMPTY], [[429, TOO_FAST], [500, {}]]]) {
    const calls = [];
    await assert.rejects(service(() => answer, { me, calls }).processVideoUrl('u1', VIDEO), { publicCode: 'TRANSCRIPT_SERVICE_ERROR' });
    await settle();
    assert.deepEqual(flows(), [], JSON.stringify(answer));
    assert.equal(calls.includes('/v1/me'), answer[1].error === 'limit-exceeded'); // no balance read for other failures
  }
});

test('when the balance cannot be read, the vendor marker for used-up credits decides', async () => {
  for (const body of [USED_UP, { ...USED_UP, upgradeUrl: undefined }, { ...USED_UP, details: undefined }]) {
    await assert.rejects(service(() => [429, body], { me: [500, { error: 'internal-error' }] }).processVideoUrl('u1', VIDEO));
    await settle();
    assert.deepEqual(reports.map((r) => [r.flow, r.ctx.balance]), [['transcript_credits_exhausted', 'unreadable']]);
    assert.doesNotMatch(JSON.stringify(reports), /org-1/);
  }
});

test('a burst of refusals reads the balance once a minute, not once per request', async () => {
  harness();
  let reads = 0;
  const supadata = { balance: async () => { reads += 1; return { used: 3000, max: 3000 }; } };
  const refused = new SupadataError('limit-exceeded', 'HTTP 429', { status: 429 });
  await Promise.all([1, 2, 3].map((i) => watch.reportCreditRefusal(refused, 'captions', supadata, T0 + i)));
  assert.equal(reads, 1);
  await watch.reportCreditRefusal(refused, 'captions', supadata, T0 + 2 * 60_000);
  assert.equal(reads, 2);
  assert.equal(await watch.reportCreditRefusal(new SupadataError('not-found'), 'captions', supadata), false);
  assert.equal(reads, 2);
});

test('an unpaid plan is reported in the same flow with its own text, without asking the balance', async () => {
  const calls = [];
  await assert.rejects(service(() => [402, UNPAID], { calls }).processVideoUrl('u1', VIDEO), { publicCode: 'TRANSCRIPT_SERVICE_ERROR' });
  await settle();
  assert.deepEqual(reports.map((r) => [r.flow, r.message]), [['transcript_credits_exhausted', watch.MESSAGES.unpaid]]);
  assert.ok(!calls.includes('/v1/me'));
});

test('credits that run out on the second captions request are reported and the first captions still make the note', async () => {
  const english = 'This is the English caption track of the video and it talks about how memory works in the human brain.';
  const s = service((url) => (url.searchParams.get('lang') ? [429, USED_UP] : [200, { content: english, lang: 'none' }]), { title: 'Dlaczego zapominamy? Jak działa pamięć w ludzkim mózgu' });
  assert.equal((await s.processVideoUrl('u1', VIDEO)).note.content, english);
  await settle();
  assert.deepEqual(flows(), ['transcript_credits_exhausted']);
});

test('credits that run out while a transcript is being generated are reported too', async () => {
  const generate = (refuseAt) => (url) => {
    if (url.searchParams.get('mode') === 'native') return [206, { error: 'transcript-unavailable' }];
    if (url.pathname.endsWith('/metadata')) return refuseAt === 'metadata' ? [429, USED_UP] : [200, { type: 'video', media: { duration: 60 } }];
    return [429, USED_UP];
  };
  // The pre-generation balance check must pass, then the vendor refuses and the balance read after shows nothing left.
  for (const step of ['metadata', 'generate']) {
    let reads = 0;
    const me = () => { reads += 1; return ME(reads > 1 || step === 'metadata' ? 3000 : 0); };
    await assert.rejects(service(generate(step), { me }).processVideoUrl('u1', VIDEO));
    await settle();
    const own = reports.filter((r) => r.flow === 'transcript_credits_exhausted');
    assert.deepEqual(own.map((r) => r.ctx.request), [step]);
  }
});

test('the loop does not start without a key, when switched off, or in tests', () => {
  assert.equal(watch.startTranscriptCreditWatch({}), false);
  assert.equal(watch.startTranscriptCreditWatch({ SUPADATA_API_KEY: 'x', TRANSCRIPT_CREDIT_WATCH_DISABLED: '1' }), false);
  assert.equal(watch.startTranscriptCreditWatch({ SUPADATA_API_KEY: 'x', NODE_ENV: 'test' }), false);
});

// What the default generation limits (1,000 spare credits) do on a 3,000-credit plan.
test('on a 3,000-credit plan the spare-credit rule stops generation at two thirds used; captions go on', async () => {
  const answers = (url) => {
    if (url.pathname.endsWith('/metadata')) return [200, { type: 'video', media: { duration: 1200 } }];
    return url.searchParams.get('mode') === 'native' ? [206, { error: 'transcript-unavailable' }] : [200, { content: 'the spoken words', lang: 'en' }];
  };
  assert.equal((await service(answers, { me: ME(1959) }).processVideoUrl('u1', VIDEO)).stats.transcriptSource, 'supadata_generated'); // 1959 + 41 = 2000
  await assert.rejects(service(answers, { me: ME(1960) }).processVideoUrl('u1', VIDEO), { publicCode: 'NO_CAPTIONS_UNAVAILABLE' });
});
