-- ============================================================================
-- 0.13.0 — footer tagline the admin can edit
--
-- trip_settings is really the site settings singleton (the banner mirror, the
-- WhatsApp number, the DP window), so the footer line lives on row 1 too.
--
-- It is written straight to the table under the existing trip_settings_admin_update
-- policy, not through admin_save_trip(): the tagline is site copy, not trip
-- state, and keeping it out of that RPC means this migration does not have to
-- restate the function body.
--
-- NULL or blank renders nothing. The storefront removes the element; it never
-- falls back to a hard-coded sentence.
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
       and column_name  = 'footer_tagline'
  ) then
    alter table public.trip_settings add column footer_tagline text;

    -- Carry the sentence the storefront used to hard-code, so the footer does
    -- not blink out on deploy. Only on first add: a re-run must not resurrect a
    -- tagline an admin cleared on purpose.
    update public.trip_settings
       set footer_tagline = 'Titip beli produk lokal langsung dari kota tujuan. Bayar DP 50% atau lunas di muka.'
     where id = 1;
  end if;
end
$mig$;

alter table public.trip_settings
  drop constraint if exists trip_settings_tagline_len_chk;
alter table public.trip_settings
  add constraint trip_settings_tagline_len_chk
  check (footer_tagline is null or length(btrim(footer_tagline)) <= 200);

comment on column public.trip_settings.footer_tagline is
  'Footer line on the storefront and cek.html. Null or blank renders nothing.';

-- The column rides on the table-level grants already in place:
--   grant select on table public.trip_settings to anon, authenticated;
--   grant update on table public.trip_settings to authenticated;  (admin via RLS)
