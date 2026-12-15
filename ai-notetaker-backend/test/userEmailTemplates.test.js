'use strict';
// The win-back message: the owner approved this wording sentence by sentence. If a sentence here has to change, it has
// to be approved again.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildMessage, hasTemplate, sender, UNSUBSCRIBE_TAG } = require('../src/utils/userEmailTemplates');
const { buildMail } = require('../src/services/userEmailCampaign');

const C = 'winback-2026-12';
const APPROVED = [
  'Hi,',
  'You tried ScribeAI a while ago. Two things have changed since then.',
  'It is free. Recording, transcripts, summaries, quizzes, flashcards and chat with your notes no longer need a subscription. A daily limit applies.',
  'YouTube videos become notes. Paste a link and you get the video as organised notes, ready to summarise or turn into a quiz. There is also a Chrome extension that does it from the YouTube page.',
  'Your account and your notes are still there.',
  'Open ScribeAI',
  'Premium adds the meeting bot, podcasts, infographics and higher daily limits.',
  'See Premium',
  'Sushanth, ScribeAI',
  'You are getting this because you created a ScribeAI account.',
  'Unsubscribe',
];
const OPEN_URL = 'https://scribeai.online/notes?src=winback-email';
const PREMIUM_URL = 'https://scribeai.online/upgrade?plan=yearly&src=winback-email';

/** What a reader sees: tags removed, entities decoded, white space collapsed. */
const visible = (html) => html.replace(/<head>[\s\S]*?<\/head>/, '').replace(/<[^>]+>/g, '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const hrefs = (html) => [...html.matchAll(/<a\s+href="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));

test('subject, From and Reply-To', () => {
  const m = buildMail({ campaign: C, to: 'someone@inbox.example', rowId: 'r1', env: {} });
  assert.equal(m.subject, 'ScribeAI is free now');
  assert.deepEqual(m.from, { email: 'hello@scribeai.online', name: 'Sushanth from Scribe AI' });
  assert.equal(m.replyTo, 'support@scribeai.online');
  assert.deepEqual(sender({ USER_EMAIL_FROM_EMAIL: 'team@scribeai.online', USER_EMAIL_FROM_NAME: 'ScribeAI', USER_EMAIL_REPLY_TO: 'help@scribeai.online' }),
    { from: { email: 'team@scribeai.online', name: 'ScribeAI' }, replyTo: 'help@scribeai.online' });
  assert.deepEqual(sender({ USER_EMAIL_FROM_EMAIL: '  ', USER_EMAIL_REPLY_TO: '' }), sender({}));
});

test('the text version is the approved wording, in order, and nothing else', () => {
  const { text } = buildMessage(C, {});
  assert.equal(text, [
    'Hi,',
    'You tried ScribeAI a while ago. Two things have changed since then.',
    'It is free. Recording, transcripts, summaries, quizzes, flashcards and chat with your notes no longer need a subscription. A daily limit applies.',
    'YouTube videos become notes. Paste a link and you get the video as organised notes, ready to summarise or turn into a quiz. There is also a Chrome extension that does it from the YouTube page.',
    'Your account and your notes are still there.',
    `Open ScribeAI: ${OPEN_URL}`,
    `Premium adds the meeting bot, podcasts, infographics and higher daily limits. See Premium: ${PREMIUM_URL}`,
    'Sushanth, ScribeAI',
    `You are getting this because you created a ScribeAI account. Unsubscribe: ${UNSUBSCRIBE_TAG}`,
  ].join('\n\n') + '\n');
  for (const sentence of APPROVED) assert.ok(text.includes(sentence), sentence);
});

test('the HTML version reads as the approved wording, in order, and nothing else', () => {
  const { html } = buildMessage(C, {});
  assert.equal(visible(html), APPROVED.join(' '));
  for (const sentence of APPROVED) assert.ok(visible(html).includes(sentence), sentence);
});

test('bold lead-ins, the three links, and a plain layout', () => {
  const { html } = buildMessage(C, {});
  assert.deepEqual([...html.matchAll(/<strong>([^<]*)<\/strong>/g)].map((m) => m[1]), ['It is free.', 'YouTube videos become notes.']);
  assert.deepEqual(hrefs(html), [OPEN_URL, PREMIUM_URL, UNSUBSCRIBE_TAG]);
  assert.match(html, /<a href="[^"]*notes\?src=winback-email"[^>]*>Open ScribeAI<\/a>/);
  assert.match(html, /<a href="[^"]*upgrade\?plan=yearly&amp;src=winback-email"[^>]*>See Premium<\/a>/);
  assert.match(html, /<a href="\[unsubscribe_url\]"[^>]*>Unsubscribe<\/a>/);
  for (const banned of ['<img', '<table', '<script', '<link', '@import', 'url(', '@font-face', 'http://']) assert.ok(!html.includes(banned), banned);
  assert.match(html, /font-family:-apple-system, BlinkMacSystemFont/);
  assert.ok(Buffer.byteLength(html) < 5000);
});

test('the unsubscribe mechanism: the tag is in both versions exactly once and the request turns subscription tracking on', () => {
  const m = buildMail({ campaign: C, to: 'someone@inbox.example', rowId: 'r1', env: {} });
  assert.equal(m.text.split(UNSUBSCRIBE_TAG).length - 1, 1);
  assert.equal(m.html.split(UNSUBSCRIBE_TAG).length - 1, 1);
  // The request body exactly as @sendgrid/mail serialises it for the v3 Mail Send API.
  const { Mail } = require('@sendgrid/helpers').classes;
  const body = JSON.parse(JSON.stringify(new Mail(m).toJSON()));
  assert.deepEqual(body.tracking_settings, {
    click_tracking: { enable: false, enable_text: false },
    open_tracking: { enable: false },
    subscription_tracking: { enable: true, substitution_tag: '[unsubscribe_url]' },
  });
  assert.deepEqual(body.categories, [C]);
  assert.deepEqual(body.custom_args, { campaign: C, row_id: 'r1' });
  assert.deepEqual(body.reply_to, { email: 'support@scribeai.online' });
  assert.deepEqual(body.from, { email: 'hello@scribeai.online', name: 'Sushanth from Scribe AI' });
  assert.deepEqual(body.personalizations, [{ to: [{ email: 'someone@inbox.example' }] }]);
  assert.deepEqual(body.content.map((c) => c.type), ['text/plain', 'text/html']);
  assert.equal(body.content[0].value, m.text);
  assert.equal(body.content[1].value, m.html);
});

test('WINBACK_PREMIUM_URL replaces the Premium link; "none" removes the whole Premium sentence', () => {
  const custom = buildMessage(C, { WINBACK_PREMIUM_URL: 'https://scribeai.online/subscription?src=winback-email' });
  assert.ok(custom.text.includes('See Premium: https://scribeai.online/subscription?src=winback-email\n'));
  assert.deepEqual(hrefs(custom.html)[1], 'https://scribeai.online/subscription?src=winback-email');

  for (const none of ['none', 'NONE', ' none ']) {
    const m = buildMessage(C, { WINBACK_PREMIUM_URL: none });
    for (const body of [m.text, visible(m.html)]) {
      assert.ok(!body.includes('Premium'), 'the Premium sentence is gone');
      for (const sentence of APPROVED.filter((s) => !s.includes('Premium'))) assert.ok(body.includes(sentence), sentence);
    }
    assert.deepEqual(hrefs(m.html), [OPEN_URL, UNSUBSCRIBE_TAG]);
    assert.ok(!m.text.includes('\n\n\n'));
  }
  // Not an https address: the default link, never a broken one.
  for (const bad of ['scribeai.online/upgrade', 'http://scribeai.online/upgrade', 'javascript:alert(1)', '"><b>']) {
    assert.deepEqual(hrefs(buildMessage(C, { WINBACK_PREMIUM_URL: bad }).html)[1], PREMIUM_URL, bad);
  }
});

test('[Open ScribeAI] follows WEB_APP_URL', () => {
  assert.ok(buildMessage(C, { WEB_APP_URL: 'https://app.example.test/' }).text.includes('Open ScribeAI: https://app.example.test/notes?src=winback-email\n'));
});

test('only known campaigns have a message', () => {
  assert.equal(hasTemplate(C), true);
  for (const name of ['', 'winback', 'constructor', 'toString', '__proto__']) {
    assert.equal(hasTemplate(name), false, name);
    assert.equal(buildMessage(name, {}), null);
    assert.equal(buildMail({ campaign: name, to: 'someone@inbox.example', rowId: 'r1', env: {} }), null);
  }
});

test('the SQL file creates the table the sender uses, idempotently, with row level security and no policies', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'user-email-sends-2026-12-14.sql'), 'utf8').replace(/--.*$/gm, '');
  assert.match(sql, /create table if not exists public\.user_email_sends/);
  for (const col of ['id', 'campaign', 'user_id', 'email', 'status', 'attempts', 'requeues', 'sendgrid_message_id', 'error', 'created_at', 'claimed_at', 'sent_at']) {
    assert.match(sql, new RegExp(`\\n\\s+${col}\\s+(uuid|text|integer|timestamptz)`), col);
  }
  assert.match(sql, /check \(status in \('queued', 'sending', 'sent', 'failed', 'skipped'\)\)/);
  assert.match(sql, /unique \(campaign, user_id\)/);
  assert.match(sql, /create index if not exists \w+ on public\.user_email_sends \(campaign, status, created_at\)/);
  assert.match(sql, /alter table public\.user_email_sends enable row level security/);
  assert.ok(!/create policy/i.test(sql));
  assert.ok(!/\b(insert|delete|drop|truncate)\b/i.test(sql), 'the file only creates');
});
