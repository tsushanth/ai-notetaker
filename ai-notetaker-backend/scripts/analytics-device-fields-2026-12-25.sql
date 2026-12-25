-- Device fields on analytics events (robot tagging, 2026-12-25). Written by POST /api/analytics/batch (and /event):
-- src/routes/analytics.js + src/utils/deviceTags.js. Contract: ~/.claude/threads/robot-tagging-1225.md.
--   device_model text, sdk_int int, installer text, is_test_lab bool, robot_suspect bool (server-recomputed), prtest bool,
--   platform text ('android' | 'ios' | 'web', from the body's platform key or the User-Agent), so iOS rows can be left out
--   of Android numbers.
-- Data added: phone model name, Android SDK level and the installing store package per event. No device id, advertising
-- id or install id is added. All columns nullable: rows from old app versions keep null and stay in the view.
-- analytics_events_real = analytics_events minus robots (robot_suspect, prtest, is_test_lab, known robot model).
-- security_invoker = on, so the view does not bypass RLS; anon/authenticated get no access (service role only).
-- Additive, safe to run more than once. Apply BEFORE deploying the backend that writes these columns.
-- Undo: analytics-device-fields-2026-12-25-ROLLBACK.sql. Applied to shufmkocfnjnlwshqrue on 2026-12-25.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.analytics_events
  ADD COLUMN IF NOT EXISTS device_model  text,
  ADD COLUMN IF NOT EXISTS sdk_int       integer,
  ADD COLUMN IF NOT EXISTS installer     text,
  ADD COLUMN IF NOT EXISTS is_test_lab   boolean,
  ADD COLUMN IF NOT EXISTS robot_suspect boolean,
  ADD COLUMN IF NOT EXISTS prtest        boolean,
  ADD COLUMN IF NOT EXISTS platform      text;

-- Known robot models (Play pre-launch / Test Lab fleet, emulators). device_model may be Build.MODEL ("OnePlus8Pro") or
-- "<MANUFACTURER> <MODEL>" ("OnePlus OnePlus8Pro"): both forms match. Same rule as deviceTags.isKnownRobotModel.
CREATE OR REPLACE VIEW public.analytics_events_real WITH (security_invoker = on) AS
  SELECT e.*
  FROM public.analytics_events e
  WHERE NOT coalesce(e.robot_suspect, false)
    AND NOT coalesce(e.prtest, false)
    AND NOT coalesce(e.is_test_lab, false)
    AND NOT coalesce(
          (lower(e.device_model) ~ '(^| )(oneplus8pro|in2025|in2023)$' AND e.sdk_int = 30)
       OR (lower(e.device_model) ~ '(^| )pixel 8 pro$' AND e.sdk_int IN (30, 33, 35))
       OR lower(e.device_model) ~ '(^| )(hry-lx1t|a0001)$'
       OR e.device_model ILIKE ANY (ARRAY['sdk_gphone%', 'generic%', '%emulator%', 'qemu%', '% sdk_gphone%', '% generic%', '% qemu%']),
        false);

REVOKE ALL ON public.analytics_events_real FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.analytics_events_real TO service_role;

COMMENT ON VIEW public.analytics_events_real IS 'analytics_events without robot/test traffic (robot_suspect, prtest, is_test_lab, known robot model). Rows with null device fields (old app versions) are kept.';

COMMIT;
