-- ============================================================================
-- 0.15.1 — the tracking link must be http(s), enforced at rest
--
-- 0.15.0 bounded tracking_url by length only. The scheme was checked in the
-- panel (isValidTrackingUrl in js/config.js) and again at render time in
-- js/cek.js, so a `javascript:` value could never become an href — but it could
-- still be stored, and every future consumer would have to remember to
-- re-validate before using it.
--
-- The constraint is NOT VALID on purpose: existing rows are neither scanned nor
-- rewritten, while every insert and update from now on is checked. Once you are
-- satisfied the stored links are clean, tighten it with:
--
--   alter table public.orders validate constraint orders_tracking_url_scheme_chk;
--
-- Safe to re-run.
-- ============================================================================

alter table public.orders
  drop constraint if exists orders_tracking_url_scheme_chk;
alter table public.orders
  add constraint orders_tracking_url_scheme_chk
  check (tracking_url is null or btrim(tracking_url) ~* '^https?://[^[:space:]]+$')
  not valid;
