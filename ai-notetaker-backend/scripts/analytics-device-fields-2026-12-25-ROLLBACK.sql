-- Rollback for analytics-device-fields-2026-12-25.sql. Loses the stored device fields and platform. Deploy the previous
-- backend image first (it does not write these columns), otherwise every analytics insert fails.
BEGIN;
DROP VIEW IF EXISTS public.analytics_events_real;
ALTER TABLE public.analytics_events
  DROP COLUMN IF EXISTS device_model,
  DROP COLUMN IF EXISTS sdk_int,
  DROP COLUMN IF EXISTS installer,
  DROP COLUMN IF EXISTS is_test_lab,
  DROP COLUMN IF EXISTS robot_suspect,
  DROP COLUMN IF EXISTS prtest,
  DROP COLUMN IF EXISTS platform;
COMMIT;
