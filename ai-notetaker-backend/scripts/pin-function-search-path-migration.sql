-- Supabase project ScribeAI (shufmkocfnjnlwshqrue): pins search_path on the 12 public functions the security advisor flagged as
-- role-mutable (lint 0011). Already applied on 2026-12-18 with apply_migration (pin_function_search_path_20261218);
-- this file keeps the repo in step with the database.
-- Search path: public, extensions, pg_temp (the schemas the API roles already use, minus "$user"; pg_temp last so a
-- temp table cannot shadow a real one). Each body was checked: every bare name was matched against the catalog and the
-- few hits read by hand; bare names resolve in public, extensions or pg_catalog, other schemas are written out
-- (auth.uid()), and no flagged function is fired by an auth or storage trigger.
-- Skipped, left unpinned: check_quota(uuid,text,integer) and increment_usage(uuid,text,integer): both build SQL with EXECUTE (dynamic SQL), so a body check cannot prove the pin is safe.
-- Metadata only, safe to run more than once. Undo: rollback comment at the end of this file.

BEGIN;
ALTER FUNCTION public.get_content_stats(p_user_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_user_id_by_email(user_email text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.reset_daily_send_counts() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.reset_monthly_usage() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.search_transcripts(p_user_id uuid, p_query text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.set_earning_maturity_date() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_campaign_stats(p_campaign_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_cloned_voice_usage(voice_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_company_campaign_stats(p_campaign_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_meeting_updated_at() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_subscriptions_updated_at() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_updated_at_column() SET search_path = public, extensions, pg_temp;
COMMIT;

-- Rollback (run by hand):
-- BEGIN;
-- ALTER FUNCTION public.get_content_stats(p_user_id uuid) RESET search_path;
-- ALTER FUNCTION public.get_user_id_by_email(user_email text) RESET search_path;
-- ALTER FUNCTION public.reset_daily_send_counts() RESET search_path;
-- ALTER FUNCTION public.reset_monthly_usage() RESET search_path;
-- ALTER FUNCTION public.search_transcripts(p_user_id uuid, p_query text) RESET search_path;
-- ALTER FUNCTION public.set_earning_maturity_date() RESET search_path;
-- ALTER FUNCTION public.update_campaign_stats(p_campaign_id uuid) RESET search_path;
-- ALTER FUNCTION public.update_cloned_voice_usage(voice_id uuid) RESET search_path;
-- ALTER FUNCTION public.update_company_campaign_stats(p_campaign_id uuid) RESET search_path;
-- ALTER FUNCTION public.update_meeting_updated_at() RESET search_path;
-- ALTER FUNCTION public.update_subscriptions_updated_at() RESET search_path;
-- ALTER FUNCTION public.update_updated_at_column() RESET search_path;
-- COMMIT;
