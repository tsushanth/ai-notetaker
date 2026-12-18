import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COUNTED_PATHS, surfaceOf, isCountedPath, isAppPath, gaugemintAttributes, loadGaugemintTag, blockedReason, posthogKey,
  applyOptOutParam, withoutOptOutParam, OPT_OUT_KEY,
} from '../src/lib/analytics.ts';
import { scrubUrlSecrets, scrubProps } from '../src/lib/analyticsScrub.ts';
import { initPostHog, identifyUser, resetUser, posthogConfig, scrubEvent, _resetForTests, type PostHogLike } from '../src/lib/posthogClient.ts';
import { captureFirstSource, readFirstSource, parseFirstSource, FIRST_SOURCE_KEY } from '../src/lib/firstSource.ts';

function fakePostHog() {
  const calls: Array<[string, unknown[]]> = [];
  const ph: PostHogLike = {
    init: (...a) => void calls.push(['init', a]),
    register: (...a) => void calls.push(['register', a]),
    identify: (...a) => void calls.push(['identify', a]),
    capture: (...a) => void calls.push(['capture', a]),
    reset: (...a) => void calls.push(['reset', a]),
  };
  return { ph, calls };
}
function fakeStorage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k: string) => (m.has(k) ? m.get(k)! : null), setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

test('every public page is counted', () => {
  for (const p of ['/', '/login', '/signup', '/auth', '/contact', '/privacy', '/terms', '/creators', '/creators/register', '/referral-terms', '/flashtube-alternative']) {
    assert.equal(isCountedPath(p), true, p);
    assert.ok((COUNTED_PATHS as readonly string[]).includes(p), p);
  }
});

test('signed-in, admin and private-token routes are not counted', () => {
  const no = [
    '/notes', '/notes/abc', '/notes/new/record', '/notes/new/youtube', '/meetings', '/settings', '/creator', '/creator/earnings', '/creator/codes',
    '/subscription', '/subscription/success', '/admin', '/admin/anything', '/shared/AbC123token', '/shared/x', '/learn/session-1', '/learn/session-1?token=eyJ',
    '/reset-password', '/reset-password#access_token=abc&type=recovery', '/api/admin/overview', '/not-a-page',
  ];
  for (const p of no) assert.equal(isCountedPath(p), false, p);
  // /creators (public) must not be confused with /creator (signed-in)
  assert.equal(surfaceOf('/creators'), 'public');
  assert.equal(surfaceOf('/creator'), 'app');
  assert.equal(surfaceOf('/shared/tok'), 'token');
  assert.equal(surfaceOf('/admin'), 'admin');
});

test('the tag carries the allowlist and the domain, and no token route is in it', () => {
  const a = gaugemintAttributes();
  assert.equal(a['data-domain'], 'scribeai.online');
  const list = a['data-include'].split(',');
  assert.deepEqual(list, [...COUNTED_PATHS]);
  for (const p of list) assert.equal(surfaceOf(p), 'public', p);
  assert.ok(!list.some((p) => /shared|learn|reset|admin|notes|settings|subscription|meetings/.test(p)));
});

test('loadGaugemintTag adds one tag with data-include, and nothing for blocked browsers', () => {
  function doc() {
    const added: Array<Record<string, string>> = [];
    return {
      added,
      d: {
        getElementById: (id: string) => (added.length && id === 'gaugemint' ? {} : null),
        createElement: () => { const attrs: Record<string, string> = {}; return { setAttribute: (k: string, v: string) => void (attrs[k] = v), set id(v: string) { attrs.id = v; }, get id() { return attrs.id; }, set src(v: string) { attrs.src = v; }, get src() { return attrs.src; }, defer: false, attrs }; },
        body: { appendChild: (n: unknown) => void added.push((n as { attrs: Record<string, string> }).attrs) },
      },
    };
  }
  const ok = doc();
  assert.equal(loadGaugemintTag(ok.d as never, { hostname: 'scribeai.online' }), true);
  assert.equal(ok.added[0]['data-include'], COUNTED_PATHS.join(','));
  assert.match(ok.added[0].src, /^https:\/\/guagemint\.com\/js\//);
  assert.equal(loadGaugemintTag(ok.d as never, { hostname: 'scribeai.online' }), false, 'once');
  for (const env of [
    { hostname: 'localhost' }, { hostname: 'scribeai.online', nav: { doNotTrack: '1' } }, { hostname: 'scribeai.online', nav: { globalPrivacyControl: true } },
    { hostname: 'scribeai.online', nav: { webdriver: true } }, { hostname: 'scribeai.online', store: fakeStorage({ [OPT_OUT_KEY]: 'true' }) },
  ]) {
    const d = doc();
    assert.equal(loadGaugemintTag(d.d as never, env as never), false, JSON.stringify(Object.keys(env)));
    assert.equal(d.added.length, 0);
  }
  assert.equal(blockedReason({ hostname: 'scribeai.online' }), null);
});

test('opt-out parameter sets and clears the flag and is removed from the address', () => {
  const s = fakeStorage();
  assert.equal(applyOptOutParam('?scribeai_ignore=1', s), 'set');
  assert.equal(s.getItem(OPT_OUT_KEY), 'true');
  assert.equal(applyOptOutParam('?scribeai_ignore=0', s), 'cleared');
  assert.equal(s.getItem(OPT_OUT_KEY), null);
  assert.equal(applyOptOutParam('?x=1', s), null);
  assert.equal(withoutOptOutParam('/login', '?scribeai_ignore=1&next=%2Fnotes', '#a'), '/login?next=%2Fnotes#a');
});

test('only a public project key (phc_) turns PostHog on', () => {
  for (const bad of ['k', 'phx_personalKey0123456789abcdef', 'phc_short']) assert.equal(posthogKey({ NEXT_PUBLIC_POSTHOG_KEY: bad }), undefined);
  assert.equal(posthogKey({ NEXT_PUBLIC_POSTHOG_KEY: ' phc_testProjectKey0123456789abcdef ' }), 'phc_testProjectKey0123456789abcdef');
});

test('the page title is dropped and emails are replaced anywhere in an event, exception stacks included', () => {
  const cp = scrubEvent({ properties: { title: 'Lecture notes', $exception_list: [{ value: 'No user maria@example.com', stacktrace: { frames: [{ filename: 'https://scribeai.online/x?email=a@b.co' }] } }] } }) as any;
  assert.equal('title' in cp.properties, false);
  assert.equal(cp.properties.$exception_list[0].value, 'No user <email>');
  assert.equal(cp.properties.$exception_list[0].stacktrace.frames[0].filename, 'https://scribeai.online/x?email=<private>');
});

test('PostHog does not init without the key', () => {
  _resetForTests();
  const { ph, calls } = fakePostHog();
  assert.equal(posthogKey({}), undefined);
  assert.equal(posthogKey({ NEXT_PUBLIC_POSTHOG_KEY: '' }), undefined);
  assert.equal(posthogKey({ NEXT_PUBLIC_POSTHOG_KEY: '   ' }), undefined);
  assert.equal(initPostHog(undefined, ph, false, true), false);
  assert.equal(initPostHog(posthogKey({}), ph, false, true), false);
  assert.equal(calls.length, 0, 'nothing is called on the client when there is no key');
});

test('PostHog does not init outside a browser, and PostHog only runs on app routes', () => {
  _resetForTests();
  const { ph, calls } = fakePostHog();
  assert.equal(initPostHog('phc_test', ph, false, false), false);
  assert.equal(calls.length, 0);
  assert.equal(isAppPath('/notes'), true);
  for (const p of ['/', '/login', '/privacy', '/shared/tok', '/learn/x', '/reset-password', '/admin']) assert.equal(isAppPath(p), false, p);
});

test('PostHog init follows the standard', () => {
  _resetForTests();
  const { ph, calls } = fakePostHog();
  assert.equal(initPostHog('phc_test', ph, true, true), true);
  assert.equal(initPostHog('phc_test', ph, true, true), true);
  assert.equal(calls.filter((c) => c[0] === 'init').length, 1, 'init once');
  const cfg = calls[0][1][1] as Record<string, unknown>;
  assert.equal(cfg.person_profiles, 'identified_only');
  assert.equal(cfg.autocapture, false);
  assert.equal(cfg.capture_pageview, false);
  assert.equal(cfg.capture_exceptions, true);
  assert.equal(cfg.disable_session_recording, true);
  assert.equal(typeof cfg.before_send, 'function');
  assert.deepEqual(calls[1], ['register', [{ app: 'scribeai', surface: 'app', internal: true }]]);
  assert.deepEqual(posthogConfig().capture_pageview, false);
});

test('identify uses the account id and sends first_source once; sign-out resets and keeps the super properties', () => {
  const { ph, calls } = fakePostHog();
  identifyUser(ph, 'user-123', { utm_source: 'newsletter', referrer_host: 'news.example', landing_path: '/' });
  assert.deepEqual(calls[0], ['identify', ['user-123', undefined, { first_source: { utm_source: 'newsletter', referrer_host: 'news.example', landing_path: '/' } }]]);
  identifyUser(ph, 'user-123', undefined);
  assert.deepEqual(calls[1], ['identify', ['user-123', undefined, undefined]]);
  resetUser(ph, false);
  assert.deepEqual(calls.slice(2).map((c) => c[0]), ['reset', 'register']);
});

test('the scrubber removes share tokens, bearer tokens and reset tokens from every string', () => {
  assert.equal(scrubUrlSecrets('https://scribeai.online/shared/AbC123xyz'), 'https://scribeai.online/shared/<private>');
  assert.equal(scrubUrlSecrets('https://scribeai.online/learn/s-1?token=eyJhbGciOi&x=1'), 'https://scribeai.online/learn/<private>?token=<private>&x=1');
  assert.equal(scrubUrlSecrets('https://scribeai.online/reset-password#access_token=abc.def&type=recovery'), 'https://scribeai.online/reset-password#access_token=<private>&type=recovery');
  assert.equal(scrubUrlSecrets('https://scribeai.online/notes/12?tab=quiz'), 'https://scribeai.online/notes/12?tab=quiz');
  const ev = scrubEvent({
    properties: { $current_url: 'https://scribeai.online/shared/SECRET', $referrer: 'https://scribeai.online/learn/s?token=SECRET', nested: { u: '/shared/SECRET' } },
    $set_once: { $initial_current_url: 'https://scribeai.online/shared/SECRET' },
  });
  assert.ok(!JSON.stringify(ev).includes('SECRET'));
  assert.equal(scrubEvent(null), null);
  assert.equal(scrubProps(undefined), undefined);
});

test('first source keeps utm_source, referrer host and landing path only, first touch wins', () => {
  const f = parseFirstSource('?utm_source=Newsletter&utm_medium=email&email=a@b.c', '/flashtube-alternative', 'https://news.example/path?q=secret', 'scribeai.online');
  assert.deepEqual(f, { utm_source: 'newsletter', referrer_host: 'news.example', landing_path: '/flashtube-alternative' });
  assert.deepEqual(parseFirstSource('', '/', 'https://scribeai.online/login', 'scribeai.online'), { utm_source: null, referrer_host: null, landing_path: '/' });
  assert.equal(parseFirstSource('?utm_source=<script>', '/', '', 'scribeai.online').utm_source, null);
  assert.equal(parseFirstSource('', '/shared/SECRET', '', 'scribeai.online').landing_path, '/shared/<private>');
  const s = fakeStorage();
  assert.equal(captureFirstSource('?utm_source=a', '/', '', 'scribeai.online', s), true);
  assert.equal(captureFirstSource('?utm_source=b', '/x', '', 'scribeai.online', s), false);
  assert.equal(readFirstSource(s)?.utm_source, 'a');
  assert.ok(s.getItem(FIRST_SOURCE_KEY));
  assert.equal(readFirstSource(fakeStorage()), undefined);
  assert.equal(readFirstSource(fakeStorage({ [FIRST_SOURCE_KEY]: '{bad' })), undefined);
});
