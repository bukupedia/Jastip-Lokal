-- ============================================================================
-- 0.14.0 — default payment method, and a 60-minute payment window
--
-- The checkout preselects a payment option and the buyer can still switch. The
-- preselect used to be hard-coded to DP 50% in index.html, and the panel showed
-- a locked note claiming the percentage could not be changed from there.
--
-- default_payment_scheme is site setting, not trip state, so the panel writes it
-- straight to the table under the existing admin policy — the same path as
-- footer_tagline — instead of through admin_save_trip().
--
-- Safe to re-run.
-- ============================================================================

do $mig$
begin
  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name   = 'trip_settings'
       and column_name  = 'default_payment_scheme'
  ) then
    -- `not null default 'DP'` backfills the existing row, so upgrading keeps the
    -- preselect the storefront was already using.
    alter table public.trip_settings
      add column default_payment_scheme text not null default 'DP';
  end if;
end
$mig$;

alter table public.trip_settings
  drop constraint if exists trip_settings_default_scheme_chk;
alter table public.trip_settings
  add constraint trip_settings_default_scheme_chk
  check (default_payment_scheme in ('DP', 'FULL'));

comment on column public.trip_settings.default_payment_scheme is
  'Payment option preselected at checkout: DP (50%) or FULL. The buyer can switch.';

-- New projects get a one-hour payment window. Existing rows keep their value:
-- the column default only applies to rows inserted from now on.
alter table public.trip_settings
  alter column pending_dp_expiry_minutes set default 60;
