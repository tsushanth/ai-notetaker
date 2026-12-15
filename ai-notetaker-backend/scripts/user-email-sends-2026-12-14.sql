-- Queue and send log for one-off emails to existing app users (first use: campaign 'winback-2026-12').
-- Read by src/services/userEmailCampaign.js, which only ever works through rows that are already in this table: the
-- recipient list is frozen by inserting rows here (status 'queued') just before a campaign starts.
--
-- Safe to run more than once. Creates one table and two indexes; touches nothing else.
-- Rollback: user-email-sends-2026-12-14-ROLLBACK.sql
--
-- status:   queued   waiting to be sent
--           sending  claimed by one machine (claimed_at says when); a row left here for over an hour is put back once
--           sent     accepted by SendGrid (sent_at, sendgrid_message_id)
--           failed   SendGrid refused or the request failed (error = class and status code); retried at most twice
--           skipped  not sent on purpose (error = reason: now_subscribed, user_deleted)
-- attempts: number of failed send attempts so far.
-- requeues: how many times the row was put back to 'queued' after being stuck in 'sending' (at most 1).
-- error:    a short code only. Never an email address and never message content.

begin;

create table if not exists public.user_email_sends (
  id                  uuid primary key default gen_random_uuid(),
  campaign            text not null,
  user_id             uuid not null,
  email               text not null,
  status              text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'skipped')),
  attempts            integer not null default 0,
  requeues            integer not null default 0,
  sendgrid_message_id text,
  error               text,
  created_at          timestamptz not null default now(),
  claimed_at          timestamptz,
  sent_at             timestamptz,
  constraint user_email_sends_campaign_user_key unique (campaign, user_id)
);

-- Picking the next rows of a campaign: status first, oldest first.
create index if not exists user_email_sends_pick_idx on public.user_email_sends (campaign, status, created_at);
-- The daily cap counts rows of every campaign sent in the last 24 hours.
create index if not exists user_email_sends_sent_at_idx on public.user_email_sends (sent_at) where sent_at is not null;

-- Service role only: row level security on, no policies, and no table rights for the browser roles.
alter table public.user_email_sends enable row level security;
revoke all on table public.user_email_sends from anon, authenticated;

commit;
