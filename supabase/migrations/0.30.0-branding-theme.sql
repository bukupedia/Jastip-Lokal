-- ============================================================================
--  0.30.0 — branding, SEO meta and colour presets
--
--  Adds one jsonb column to the trip_settings singleton:
--
--    branding = {
--      site_name, header_subtitle, title_template, meta_description,
--      meta_keywords, header_icon, logo_url, banner_icon, banner_label,
--      footer_brand, theme
--    }
--
--  Why one object instead of a column per field: these are presentational
--  values with no joins, no relational integrity and no money/PII. Grouping
--  them keeps the admin panel's column-fallback chain one step longer rather
--  than eight, and a future branding field needs no migration.
--
--  js/config.js normalizeBranding() is the single source of truth for the
--  shape and limits; both the admin panel and the storefront run values
--  through it, so whatever lands here is bounded on read.
--
--  Frontend-first deploy is safe: the storefront and cek.html keep their
--  built-in defaults, and the panel locks the Appearance tab and shows a
--  migration note. Safe to re-run.
-- ============================================================================

alter table public.trip_settings
  add column if not exists branding jsonb not null default '{}'::jsonb;

alter table public.trip_settings
  drop constraint if exists trip_settings_branding_chk;
alter table public.trip_settings
  add constraint trip_settings_branding_chk
  check (jsonb_typeof(branding) = 'object' and pg_column_size(branding) <= 8000);

comment on column public.trip_settings.branding is
  'Admin-editable brand bundle: site_name, header_subtitle, title_template, meta_description, meta_keywords, header_icon, logo_url, banner_icon, banner_label, footer_brand, invoice_note, theme. Normalised in js/config.js.';

-- Backfill the existing brand copy into the new bundle so an upgrade does not
-- change what buyers already see. Only keys that are still absent are filled,
-- so a re-run never overwrites an admin's edits. footer_tagline stays its own
-- column and is not duplicated here.
update public.trip_settings
   set branding = jsonb_build_object(
         'site_name', 'Jastip Lokal Indonesia',
         'header_subtitle', 'Indonesia',
         'title_template', 'Jastip {city} — {site}',
         'banner_icon', 'fa-solid fa-plane-departure',
         'banner_label', 'Jastip Spesial',
         'footer_brand', 'Jastip Lokal Indonesia',
         'theme', 'teal'
       )
 where id = 1
   and branding = '{}'::jsonb;
