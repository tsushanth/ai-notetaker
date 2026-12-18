-- Rollback for winback-offer-2026-12-18.sql. Loses the win-back record (who was scored, shown, held out, who accepted).
-- With the tables gone nobody is eligible and the app shows the normal Go Pro screen only.
drop table if exists public.offer_events;
drop table if exists public.offer_grants;
