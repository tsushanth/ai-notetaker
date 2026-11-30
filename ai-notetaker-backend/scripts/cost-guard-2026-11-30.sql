-- PROPOSED, NOT APPLIED. Review, then apply by hand (SQL editor or a migration) BEFORE setting COST_GUARD_MODE=enforce or
-- LLM_LEDGER_MODE=enforce. Safe to run twice. Rollback: cost-guard-2026-11-30-ROLLBACK.sql
--
-- What it adds (new objects only; nothing existing is changed except two nullable columns on llm_calls):
--   cost_counters        one row per (UTC day, key): per-identity and per-address counts and dollar bookings, shared by all machines
--   cost_control         one operator pause row ('pause'): stops every guarded paid action while true
--   cost_take(...)       books several counters in ONE atomic step: either every counter has room and all are raised, or none is
--   cost_release(...)    gives a booking back (the paid action never started)
--   cost_get(...)        reads the day's counters (admin view)
--   llm_spend_daily      our own ledger of model spend per (day, product, kind): tokens and micro-USD
--   llm_spend_add/get    atomic add / read of that ledger (the breaker reads one row set per day instead of paging llm_calls)
--   ai_result_cache      generated results keyed by a hash of (kind, model, parameters, content)
--   llm_calls.cache_read_tokens / cache_write_tokens   so cached prompt tokens are priced correctly
--
-- Access: service role only (RLS on, all privileges removed from anon / authenticated / PUBLIC).
-- Money is stored as micro-USD (1 USD = 1,000,000) in bigint.
--
-- Verify afterwards (no rows expected):
--   select grantee, table_name, privilege_type from information_schema.role_table_grants
--    where table_schema = 'public' and table_name in ('cost_counters','cost_control','llm_spend_daily','ai_result_cache')
--      and grantee in ('anon','authenticated','PUBLIC');
begin;

create table if not exists public.cost_counters (
  day        date    not null,
  key        text    not null check (key ~ '^[a-z0-9:_.-]{1,120}$'),
  n          bigint  not null default 0 check (n >= 0),
  updated_at timestamptz not null default now(),
  primary key (day, key)
);

create table if not exists public.cost_control (
  name       text primary key check (name = 'pause'),
  paused     boolean not null default false,
  reason     text,
  updated_at timestamptz not null default now()
);
insert into public.cost_control (name) values ('pause') on conflict (name) do nothing;

create table if not exists public.llm_spend_daily (
  day                date   not null,
  product            text   not null check (product ~ '^[a-z0-9_]{1,24}$'),
  kind               text   not null check (kind ~ '^[a-z0-9_.:-]{0,60}$'),
  micro              bigint not null default 0 check (micro >= 0),
  calls              bigint not null default 0,
  input_tokens       bigint not null default 0,
  output_tokens      bigint not null default 0,
  cache_read_tokens  bigint not null default 0,
  cache_write_tokens bigint not null default 0,
  updated_at         timestamptz not null default now(),
  primary key (day, product, kind)
);

create table if not exists public.ai_result_cache (
  key        text primary key check (key ~ '^[a-f0-9]{64}$'),
  kind       text not null,
  value      jsonb not null,
  hits       integer not null default 0,
  created_at timestamptz not null default now(),
  last_hit_at timestamptz
);
create index if not exists ai_result_cache_created_idx on public.ai_result_cache (created_at);

alter table public.llm_calls add column if not exists cache_read_tokens integer;
alter table public.llm_calls add column if not exists cache_write_tokens integer;

alter table public.cost_counters   enable row level security;
alter table public.cost_control    enable row level security;
alter table public.llm_spend_daily enable row level security;
alter table public.ai_result_cache enable row level security;
revoke all on table public.cost_counters, public.cost_control, public.llm_spend_daily, public.ai_result_cache from public, anon, authenticated;
grant select, insert, update, delete on public.ai_result_cache to service_role;

-- Books every key by its amount, all or nothing. p_limits[i] is the most key i may hold after the booking.
-- Locks are taken in key order, so two callers booking overlapping keys queue instead of deadlocking.
-- Answers {ok:true, used:{key:n,...}} or {ok:false, reason:'paused'|'limit', failed:'<key>', used:{...}}.
create or replace function public.cost_take(p_day date, p_keys text[], p_limits bigint[], p_amounts bigint[])
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_n int;
  r record;
  v_paused boolean;
  v_used jsonb := '{}'::jsonb;
  v_failed text := null;
begin
  v_n := coalesce(array_length(p_keys, 1), 0);
  if v_n = 0 or v_n > 12 or v_n <> coalesce(array_length(p_limits, 1), -1) or v_n <> coalesce(array_length(p_amounts, 1), -1) then
    raise exception 'invalid arguments';
  end if;
  if (select count(distinct k) from unnest(p_keys) k) <> v_n then raise exception 'invalid arguments'; end if;
  if exists (select 1 from unnest(p_keys) k where k !~ '^[a-z0-9:_.-]{1,120}$')
     or exists (select 1 from unnest(p_limits) l where l is null or l < 0)
     or exists (select 1 from unnest(p_amounts) a where a is null or a < 0) then
    raise exception 'invalid arguments';
  end if;

  select paused into v_paused from public.cost_control where name = 'pause';
  if coalesce(v_paused, false) then
    return jsonb_build_object('ok', false, 'reason', 'paused', 'failed', null, 'used', '{}'::jsonb);
  end if;

  insert into public.cost_counters (day, key)
    select p_day, k from unnest(p_keys) k on conflict (day, key) do nothing;

  for r in
    select c.key, c.n, l.lim, l.amt
      from public.cost_counters c
      join (select k, p_limits[i] as lim, p_amounts[i] as amt
              from unnest(p_keys) with ordinality as t(k, i)) l on l.k = c.key
     where c.day = p_day
     order by c.key
       for update of c
  loop
    v_used := v_used || jsonb_build_object(r.key, r.n);
    if v_failed is null and r.n + r.amt > r.lim then v_failed := r.key; end if;
  end loop;

  if v_failed is not null then
    return jsonb_build_object('ok', false, 'reason', 'limit', 'failed', v_failed, 'used', v_used);
  end if;

  update public.cost_counters c
     set n = c.n + l.amt, updated_at = now()
    from (select k, p_amounts[i] as amt from unnest(p_keys) with ordinality as t(k, i)) l
   where c.day = p_day and c.key = l.k;

  -- housekeeping: about 1 call in 200 drops daily counters older than 14 days (first-of-month rows hold monthly counters: kept 70 days)
  if random() < 0.005 then delete from public.cost_counters where day < p_day - 14 and (extract(day from day) <> 1 or day < p_day - 70); end if;

  return jsonb_build_object('ok', true, 'reason', null, 'failed', null,
    'used', (select coalesce(jsonb_object_agg(c.key, c.n), '{}'::jsonb) from public.cost_counters c where c.day = p_day and c.key = any (p_keys)));
end;
$$;

create or replace function public.cost_release(p_day date, p_keys text[], p_amounts bigint[])
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(array_length(p_keys, 1), 0) = 0 or array_length(p_keys, 1) <> coalesce(array_length(p_amounts, 1), -1) or array_length(p_keys, 1) > 12 then
    raise exception 'invalid arguments';
  end if;
  update public.cost_counters c
     set n = greatest(0, c.n - l.amt), updated_at = now()
    from (select k, p_amounts[i] as amt from unnest(p_keys) with ordinality as t(k, i)) l
   where c.day = p_day and c.key = l.k and l.amt >= 0;
end;
$$;

create or replace function public.cost_get(p_day date, p_prefix text default '')
returns table(key text, n bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select c.key, c.n from public.cost_counters c where c.day = p_day and c.key like (replace(replace(coalesce(p_prefix, ''), '%', ''), '_', '\_') || '%') order by c.n desc limit 500;
$$;

create or replace function public.llm_spend_add(p_day date, p_product text, p_kind text, p_micro bigint, p_calls bigint, p_in bigint, p_out bigint, p_cr bigint, p_cw bigint)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_micro < 0 or p_calls < 0 or p_in < 0 or p_out < 0 or p_cr < 0 or p_cw < 0 then raise exception 'invalid arguments'; end if;
  insert into public.llm_spend_daily as d (day, product, kind, micro, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
  values (p_day, p_product, coalesce(p_kind, ''), p_micro, p_calls, p_in, p_out, p_cr, p_cw)
  on conflict (day, product, kind) do update
    set micro = d.micro + excluded.micro, calls = d.calls + excluded.calls,
        input_tokens = d.input_tokens + excluded.input_tokens, output_tokens = d.output_tokens + excluded.output_tokens,
        cache_read_tokens = d.cache_read_tokens + excluded.cache_read_tokens, cache_write_tokens = d.cache_write_tokens + excluded.cache_write_tokens,
        updated_at = now();
end;
$$;

create or replace function public.llm_spend_get(p_day date)
returns table(product text, kind text, micro bigint, calls bigint, input_tokens bigint, output_tokens bigint, cache_read_tokens bigint, cache_write_tokens bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select d.product, d.kind, d.micro, d.calls, d.input_tokens, d.output_tokens, d.cache_read_tokens, d.cache_write_tokens
    from public.llm_spend_daily d where d.day = p_day order by d.micro desc limit 500;
$$;

revoke all on function public.cost_take(date, text[], bigint[], bigint[]) from public, anon, authenticated;
revoke all on function public.cost_release(date, text[], bigint[]) from public, anon, authenticated;
revoke all on function public.cost_get(date, text) from public, anon, authenticated;
revoke all on function public.llm_spend_add(date, text, text, bigint, bigint, bigint, bigint, bigint, bigint) from public, anon, authenticated;
revoke all on function public.llm_spend_get(date) from public, anon, authenticated;
grant execute on function public.cost_take(date, text[], bigint[], bigint[]) to service_role;
grant execute on function public.cost_release(date, text[], bigint[]) to service_role;
grant execute on function public.cost_get(date, text) to service_role;
grant execute on function public.llm_spend_add(date, text, text, bigint, bigint, bigint, bigint, bigint, bigint) to service_role;
grant execute on function public.llm_spend_get(date) to service_role;

commit;
