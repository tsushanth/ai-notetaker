-- Google Play purchases the server has checked (src/services/playPurchases.js). Additive; nothing reads these tables
-- unless the code that writes them is deployed. Applied to shufmkocfnjnlwshqrue on 2026-12-18.
--
-- One row per purchase token. The primary key is the token's sha256, so one purchase can belong to one account only:
-- a second account that presents the same token is refused (POST /api/subscriptions/sync answers 409).
-- The raw token is kept because Google answers only for the raw token (re-checks, notifications, acknowledgement).
-- Service role only: RLS is on and there are no policies.

create table if not exists public.play_purchases (
  token_hash            text primary key,
  purchase_token        text not null,
  user_id               uuid references auth.users(id) on delete cascade,
  product_id            text,
  state                 text,          -- Google's subscriptionState, e.g. SUBSCRIPTION_STATE_ACTIVE
  result                text,          -- entitled | not_entitled | unavailable (our reading of the answer)
  expires_at            timestamptz,   -- lineItems[].expiryTime
  auto_renewing         boolean,
  acknowledged          boolean,
  test_purchase         boolean not null default false,
  linked_token_hash     text,          -- linkedPurchaseToken (upgrade / resubscribe chain), hashed
  latest_order_id       text,
  last_verified_at      timestamptz,
  last_notification_type integer,
  last_notification_at  timestamptz,
  source                text,          -- sync | rtdn | recheck | backfill
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index if not exists play_purchases_user_id_idx on public.play_purchases (user_id);
create index if not exists play_purchases_recheck_idx on public.play_purchases (last_verified_at) where user_id is not null;
alter table public.play_purchases enable row level security;

-- Every Real-time developer notification that reached POST /api/subscriptions/webhook/play (audit and dedupe).
create table if not exists public.play_rtdn_events (
  message_id        text primary key,  -- Pub/Sub messageId
  kind              text not null,     -- subscription | voided | test | one_time | other
  notification_type integer,
  token_hash        text,
  event_time        timestamptz,
  outcome           text,
  received_at       timestamptz not null default now()
);
create index if not exists play_rtdn_events_received_idx on public.play_rtdn_events (received_at desc);
alter table public.play_rtdn_events enable row level security;

-- ROLLBACK (only after the code that uses them is gone): drop table public.play_rtdn_events; drop table public.play_purchases;
