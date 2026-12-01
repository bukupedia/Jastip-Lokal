-- ============================================================================
-- 0.12.0 — a new trip is restocked
--
-- quota_available is what is *left*, and orders decrement it. There was no
-- second number, so nothing recorded what a product was stocked with: starting
-- a trip for Yogyakarta inherited Bandung's remainders, and the admin had to
-- re-type every quota by hand.
--
-- quota_per_trip is that missing number — the allowance the admin sets per trip.
-- admin_start_trip() copies it back into quota_available when a trip starts.
-- The order path is untouched: submit_jastip_order() and the status moves keep
-- deducting and compensating quota_available exactly as before, so this release
-- cannot change how stock is counted.
--
-- Safe to re-run: the column is added only when missing, the backfill only
-- touches rows that are still null, and the function is replaced.
-- ============================================================================

begin;

alter table public.products add column if not exists quota_per_trip int;

-- Existing products are seeded with their remainder: the only number the data
-- has. An admin who knows the real allowance should correct it on the Produk
-- tab — the panel shows both numbers once this has run.
update public.products set quota_per_trip = quota_available where quota_per_trip is null;

alter table public.products alter column quota_per_trip set not null;
alter table public.products drop constraint if exists products_quota_per_trip_chk;
alter table public.products add constraint products_quota_per_trip_chk
  check (quota_per_trip >= 0);

-- ----------------------------------------------------------------------------
-- admin_start_trip: same signature, plus the restock
-- ----------------------------------------------------------------------------
create or replace function public.admin_start_trip(
  p_city             text,
  p_close_date       timestamptz default null,
  p_arrival_estimate text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_city      text;
  v_eta       text;
  v_trip      public.trips;
  v_restocked int;
begin
  perform public.assert_admin();

  v_city := btrim(coalesce(p_city, ''));
  if length(v_city) < 1 or length(v_city) > 80 then
    raise exception 'Kota tujuan harus 1-80 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_eta := nullif(btrim(coalesce(p_arrival_estimate, '')), '');
  if v_eta is not null and length(v_eta) > 120 then
    raise exception 'Estimasi tiba maksimal 120 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Archive first: the partial unique index allows only one active row.
  update public.trips
     set is_active   = false,
         is_open     = false,
         archived_at = now()
   where is_active;

  insert into public.trips (city, close_date, arrival_estimate, is_open, is_active)
  values (v_city, p_close_date, v_eta, true, true)
  returning * into v_trip;

  update public.trip_settings
     set destination_city = v_trip.city,
         close_date       = v_trip.close_date,
         arrival_estimate = v_trip.arrival_estimate,
         is_open          = true
   where id = 1;

  -- A new trip is stocked from scratch: what the admin set per trip becomes
  -- available again. Orders already placed belong to the archived trip and are
  -- not touched. The `<>` guard only skips rows that already match.
  update public.products
     set quota_available = quota_per_trip
   where quota_available <> quota_per_trip;
  get diagnostics v_restocked = row_count;

  return jsonb_build_object(
    'id',               v_trip.id,
    'city',             v_trip.city,
    'close_date',       v_trip.close_date,
    'arrival_estimate', v_trip.arrival_estimate,
    'is_open',          v_trip.is_open,
    'is_active',        v_trip.is_active,
    'created_at',       v_trip.created_at,
    'restocked',        v_restocked
  );

exception
  when others then
    if sqlstate in ('22023', '42501', '23505', '22007', '22008', '22P02') then
      raise;
    end if;
    raise warning 'admin_start_trip failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal memulai trip baru. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_start_trip(text, timestamptz, text) is
  'Archives the active trip, opens a new one and restocks every product to quota_per_trip. Existing orders keep their trip_id. Admins only.';

revoke all on function public.admin_start_trip(text, timestamptz, text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_start_trip(text, timestamptz, text) to authenticated;

commit;
