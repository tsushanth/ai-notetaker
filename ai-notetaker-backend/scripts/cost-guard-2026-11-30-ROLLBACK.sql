-- Rollback for cost-guard-2026-11-30.sql. Set COST_GUARD_MODE=report (or off) and LLM_LEDGER_MODE=report first: the
-- backend then keeps working without these objects (report mode logs "store unusable" and allows).
begin;
drop function if exists public.cost_take(date, text[], bigint[], bigint[]);
drop function if exists public.cost_release(date, text[], bigint[]);
drop function if exists public.cost_get(date, text);
drop function if exists public.llm_spend_add(date, text, text, bigint, bigint, bigint, bigint, bigint, bigint);
drop function if exists public.llm_spend_get(date);
drop table if exists public.cost_counters;
drop table if exists public.cost_control;
drop table if exists public.llm_spend_daily;
drop table if exists public.ai_result_cache;
alter table public.llm_calls drop column if exists cache_read_tokens;
alter table public.llm_calls drop column if exists cache_write_tokens;
commit;
