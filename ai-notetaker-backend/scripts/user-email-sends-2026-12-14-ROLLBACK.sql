-- Rollback for user-email-sends-2026-12-14.sql.
-- This DELETES the send log (who was emailed, who was skipped). Export the table first if a campaign has started.
-- Turn the campaign off first: remove it from USER_EMAIL_CAMPAIGNS.

begin;
drop table if exists public.user_email_sends;
commit;
