-- ============================================================================
--  0.37.0 — per-trip timezone snapshots
--
--  trips.timezone becomes the authoritative display zone. submit_jastip_order()
--  snapshots it into orders.trip_timezone and uses it for the order-code date
--  prefix. trip_settings.admin_timezone stays as the storefront mirror; a
--  compatibility trigger keeps legacy direct setting writes in step.
--
--  Apply this before deploying the 0.37 frontend. A pre-0.37 trip never recorded
--  its zone, so existing rows get the current setting at migration time (the
--  same documented best-effort as 0.11.0's trip attribution).
-- ============================================================================

begin;

-- 0.37.0 timezone helpers
--
-- safe_timezone() is the read-side fallback: any blank/unknown IANA value
-- becomes Asia/Jakarta so Intl.DateTimeFormat never throws. require_timezone()
-- is the write-side gate: an admin patch with an unknown zone is refused instead
-- of silently changing the display. Both are internal; only the SECURITY DEFINER
-- RPCs and triggers call them.
-- ----------------------------------------------------------------------------
create or replace function public.safe_timezone(p_tz text)
returns text
language sql
stable
set search_path = ''
as $fn$
  select coalesce(
    (select name
       from pg_timezone_names
      where name = case upper(btrim(coalesce(p_tz, '')))
                     when 'WIB'  then 'Asia/Jakarta'
                     when 'WITA' then 'Asia/Makassar'
                     when 'WIT'  then 'Asia/Jayapura'
                     else nullif(btrim(coalesce(p_tz, '')), '')
                   end),
    'Asia/Jakarta'
  );
$fn$;

create or replace function public.require_timezone(p_tz text)
returns text
language plpgsql
stable
set search_path = ''
as $fn$
declare
  v_tz text;
begin
  v_tz := nullif(btrim(coalesce(p_tz, '')), '');
  if v_tz is null then
    raise exception 'Zona waktu trip wajib diisi.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_tz := case upper(v_tz)
            when 'WIB'  then 'Asia/Jakarta'
            when 'WITA' then 'Asia/Makassar'
            when 'WIT'  then 'Asia/Jayapura'
            else v_tz
          end;

  if not exists (select 1 from pg_timezone_names where name = v_tz) then
    raise exception 'Zona waktu trip tidak dikenal.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  return v_tz;
end;
$fn$;

comment on function public.safe_timezone(text) is
  'Returns a valid IANA timezone from p_tz, or Asia/Jakarta when blank/unknown. Internal read fallback.';
comment on function public.require_timezone(text) is
  'Returns a valid IANA timezone from p_tz or raises 22023/VALIDATION_ERROR. Internal write gate.';

revoke all on function public.safe_timezone(text)
  from public, anon, authenticated, service_role;
revoke all on function public.require_timezone(text)
  from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
--  trips.timezone
-- ----------------------------------------------------------------------------

alter table public.trips add column if not exists timezone text;
update public.trips
   set timezone = public.safe_timezone(
     (select admin_timezone from public.trip_settings where id = 1)
   )
 where timezone is null or btrim(timezone) = '';
alter table public.trips alter column timezone set default 'Asia/Jakarta';
alter table public.trips alter column timezone set not null;
alter table public.trips drop constraint if exists trips_timezone_len_chk;
alter table public.trips add constraint trips_timezone_len_chk
  check (length(btrim(timezone)) between 1 and 64);

comment on column public.trips.timezone is
  'IANA display zone for this trip. New orders snapshot it into orders.trip_timezone; the active row is mirrored into trip_settings.admin_timezone.';

create or replace function public.validate_trip_timezone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  new.timezone := public.require_timezone(new.timezone);
  return new;
end;
$fn$;

drop trigger if exists trips_validate_timezone on public.trips;
create trigger trips_validate_timezone
  before insert or update of timezone on public.trips
  for each row execute function public.validate_trip_timezone();

comment on function public.validate_trip_timezone() is
  'BEFORE INSERT/UPDATE guard on trips: normalises and validates trips.timezone. Internal.';
revoke all on function public.validate_trip_timezone()
  from public, anon, authenticated, service_role;

-- A cached pre-0.37 admin panel still writes trip_settings.admin_timezone
-- directly. Keep the active trip in step with that legacy write; historical
-- orders keep their own trip_timezone snapshot. Drop this bridge once old panels
-- are no longer expected.
create or replace function public.sync_active_trip_timezone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_tz text;
begin
  if new.admin_timezone is distinct from old.admin_timezone then
    v_tz := public.require_timezone(new.admin_timezone);
    update public.trips
       set timezone = v_tz
     where is_active;
  end if;
  return new;
end;
$fn$;

drop trigger if exists trip_settings_sync_active_timezone on public.trip_settings;
create trigger trip_settings_sync_active_timezone
  after update of admin_timezone on public.trip_settings
  for each row execute function public.sync_active_trip_timezone();

comment on function public.sync_active_trip_timezone() is
  'Compatibility bridge: mirrors a legacy trip_settings.admin_timezone write into the active trip. Historical orders keep their snapshots. Internal.';
revoke all on function public.sync_active_trip_timezone()
  from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
--  orders.trip_timezone
-- ----------------------------------------------------------------------------

alter table public.orders add column if not exists trip_timezone text;
update public.orders o
   set trip_timezone = coalesce(
     (select t.timezone from public.trips t where t.id = o.trip_id),
     public.safe_timezone(
       (select admin_timezone from public.trip_settings where id = 1)
     )
   )
 where o.trip_timezone is null or btrim(o.trip_timezone) = '';
alter table public.orders drop constraint if exists orders_trip_timezone_len_chk;
alter table public.orders add constraint orders_trip_timezone_len_chk
  check (trip_timezone is null or length(btrim(trip_timezone)) between 1 and 64);

comment on column public.orders.trip_timezone is
  'Snapshot of trips.timezone at order time. Nullable for pre-0.37 rows; readers fall back to trip_settings.admin_timezone.';

-- ----------------------------------------------------------------------------
--  RPCs
-- ----------------------------------------------------------------------------
-- 6b. admin_save_trip / admin_start_trip — the Trip tab's write path (0.11.0)
--
--    Trip fields belong to the active row in public.trips; store-wide fields
--    (admin_whatsapp, pending_dp_expiry_minutes) stay in trip_settings. Both
--    RPCs mirror the active trip into trip_settings in the same transaction, so
--    the storefront never sees a half-saved trip.
-- ----------------------------------------------------------------------------
create or replace function public.admin_save_trip(p_patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_trip  public.trips;
  v_city  text;
  v_tz    text;
  v_open  boolean;
  v_close timestamptz;
  v_eta   text;
  v_wa    text;
  v_min   int;
begin
  perform public.assert_admin();

  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'Data trip tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Only the keys present are validated and written, so flipping one switch
  -- cannot be blocked by an unrelated field the caller did not send.
  if p_patch ? 'city' then
    v_city := btrim(coalesce(p_patch ->> 'city', ''));
    if length(v_city) < 1 or length(v_city) > 80 then
      raise exception 'Kota tujuan harus 1-80 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if p_patch ? 'is_open' then
    if jsonb_typeof(p_patch -> 'is_open') <> 'boolean' then
      raise exception 'Status PO tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_open := (p_patch ->> 'is_open')::boolean;
  end if;

  if p_patch ? 'close_date' then
    v_close := nullif(btrim(coalesce(p_patch ->> 'close_date', '')), '')::timestamptz;
  end if;

  if p_patch ? 'arrival_estimate' then
    v_eta := nullif(btrim(coalesce(p_patch ->> 'arrival_estimate', '')), '');
    if v_eta is not null and length(v_eta) > 120 then
      raise exception 'Estimasi tiba maksimal 120 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if p_patch ? 'admin_whatsapp' then
    v_wa := nullif(btrim(coalesce(p_patch ->> 'admin_whatsapp', '')), '');
    if v_wa is not null and v_wa !~ '^[0-9]{8,20}$' then
      raise exception 'Nomor WhatsApp admin tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if p_patch ? 'pending_dp_expiry_minutes' then
    if jsonb_typeof(p_patch -> 'pending_dp_expiry_minutes') <> 'number' then
      raise exception 'Batas waktu pembayaran tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_min := (p_patch ->> 'pending_dp_expiry_minutes')::int;
    if v_min < 0 or v_min > 20160 then
      raise exception 'Batas waktu pembayaran harus 0-20160 menit.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if p_patch ? 'timezone' then
    v_tz := public.require_timezone(p_patch ->> 'timezone');
  end if;

  select * into v_trip from public.trips t where t.is_active for update;

  if not found then
    -- First save on a project that has never had a trip: the form creates one.
    if v_city is null then
      raise exception 'Isi kota tujuan untuk memulai trip.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    insert into public.trips (city, timezone, close_date, arrival_estimate, is_open, is_active)
    values (
      v_city,
      coalesce(v_tz, public.safe_timezone(
        (select admin_timezone from public.trip_settings where id = 1)
      )),
      v_close, v_eta, coalesce(v_open, true), true
    )
    returning * into v_trip;
  else
    update public.trips
       set city             = coalesce(v_city, city),
           timezone         = coalesce(v_tz, timezone),
           close_date       = case when p_patch ? 'close_date' then v_close else close_date end,
           arrival_estimate = case when p_patch ? 'arrival_estimate' then v_eta else arrival_estimate end,
           is_open          = coalesce(v_open, is_open)
     where id = v_trip.id
    returning * into v_trip;
  end if;

  update public.trip_settings
     set destination_city            = v_trip.city,
         close_date                  = v_trip.close_date,
         arrival_estimate            = v_trip.arrival_estimate,
         is_open                     = v_trip.is_open,
         admin_timezone              = v_trip.timezone,
         admin_whatsapp              = case when p_patch ? 'admin_whatsapp'
                                            then v_wa else admin_whatsapp end,
         pending_dp_expiry_minutes   = coalesce(v_min, pending_dp_expiry_minutes)
   where id = 1;

  return jsonb_build_object(
    'id',               v_trip.id,
    'city',             v_trip.city,
    'timezone',         v_trip.timezone,
    'close_date',       v_trip.close_date,
    'arrival_estimate', v_trip.arrival_estimate,
    'is_open',          v_trip.is_open,
    'is_active',        v_trip.is_active,
    'created_at',       v_trip.created_at
  );

exception
  when others then
    if sqlstate in ('22023', '42501', '23505', '22007', '22008', '22P02', 'P0002') then
      raise;
    end if;
    raise warning 'admin_save_trip failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menyimpan pengaturan trip. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_save_trip(jsonb) is
  'Saves the active trip and the store-wide settings in one transaction, then mirrors the trip into trip_settings for the storefront. Admins only.';

revoke all on function public.admin_save_trip(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_save_trip(jsonb) to authenticated;

-- 0.37.0: p_timezone is the new last argument. Drop the 4-argument signature
-- first so PostgREST sees one function (PGRST203); a 4-argument call resolves to
-- the new form and inherits the current setting.
drop function if exists public.admin_start_trip(text, timestamptz, text, text);

create or replace function public.admin_start_trip(
  p_city             text,
  p_close_date       timestamptz default null,
  p_arrival_estimate text default null,
  p_product_mode     text default 'FRESH',
  p_timezone         text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_city      text;
  v_eta       text;
  v_mode      text;
  v_tz        text;
  v_trip      public.trips;
  v_archived  int := 0;
  v_restocked int := 0;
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

  -- Validate the zone before archiving: an invalid value must not leave the
  -- project with no active trip.
  v_tz := public.safe_timezone(
    (select admin_timezone from public.trip_settings where id = 1)
  );
  if nullif(btrim(coalesce(p_timezone, '')), '') is not null then
    v_tz := public.require_timezone(p_timezone);
  end if;

  -- FRESH is the default: a new trip usually brings different souvenirs, so the
  -- old catalogue is archived (kept for order history) instead of restocked.
  -- KEEP is the explicit opt-in for a repeat trip with the same items.
  v_mode := upper(btrim(coalesce(p_product_mode, 'FRESH')));
  if v_mode not in ('FRESH', 'KEEP') then
    raise exception 'Mode produk harus FRESH atau KEEP.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Archive first: the partial unique index allows only one active row.
  update public.trips
     set is_active   = false,
         is_open     = false,
         archived_at = now()
   where is_active;

  insert into public.trips (city, timezone, close_date, arrival_estimate, is_open, is_active)
  values (v_city, v_tz, p_close_date, v_eta, true, true)
  returning * into v_trip;

  update public.trip_settings
     set destination_city = v_trip.city,
         close_date       = v_trip.close_date,
         arrival_estimate = v_trip.arrival_estimate,
         is_open          = true,
         admin_timezone   = v_trip.timezone
   where id = 1;

  if v_mode = 'FRESH' then
    -- Hide the previous trip's catalogue. The rows stay for order history and
    -- for the "copy from another trip" action; quota is deliberately untouched.
    update public.products
       set archived_at = now()
     where archived_at is null;
    get diagnostics v_archived = row_count;
  else
    -- A repeat trip is stocked from scratch: what the admin set per trip
    -- becomes available again. Archived rows are left alone.
    update public.products
       set quota_available = quota_per_trip
     where archived_at is null
       and quota_available <> quota_per_trip;
    get diagnostics v_restocked = row_count;
  end if;

  return jsonb_build_object(
    'id',               v_trip.id,
    'city',             v_trip.city,
    'timezone',         v_trip.timezone,
    'close_date',       v_trip.close_date,
    'arrival_estimate', v_trip.arrival_estimate,
    'is_open',          v_trip.is_open,
    'is_active',        v_trip.is_active,
    'created_at',       v_trip.created_at,
    'product_mode',     v_mode,
    'archived',         v_archived,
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

comment on function public.admin_start_trip(text, timestamptz, text, text, text) is
  'Archives the active trip and opens a new one. FRESH (default) archives every active product so the catalogue starts empty; KEEP restocks them to quota_per_trip. p_timezone defaults to the current setting; invalid zones are refused before the old trip is archived. Existing orders keep their trip_id and trip_timezone. Admins only.';

revoke all on function public.admin_start_trip(text, timestamptz, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_start_trip(text, timestamptz, text, text, text) to authenticated;

-- ----------------------------------------------------------------------------

-- 6b1b. admin_list_trips / admin_set_trip_archive — 0.22.0 trip scaling
--
--    Trips grow one per event. One page at a time keeps the pickers usable and
--    avoids the PostgREST row cap. The active trip is always returned and can
--    never be archived; starting a new trip is what archives it.
-- ----------------------------------------------------------------------------
create or replace function public.admin_list_trips(
  p_search           text    default null,
  p_limit            int     default 50,
  p_offset           int     default 0,
  p_include_archived boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_search text;
  v_limit  int;
  v_offset int;
  v_total  int;
  v_rows   jsonb;
begin
  perform public.assert_admin();

  v_search := nullif(btrim(coalesce(p_search, '')), '');
  v_limit  := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset := greatest(coalesce(p_offset, 0), 0);

  select count(*) into v_total
    from public.trips t
   where (p_include_archived or t.archived_at is null or t.is_active)
     and (v_search is null or t.city ilike '%' || v_search || '%');

  select coalesce(
           jsonb_agg(to_jsonb(x) order by x.is_active desc, x.created_at desc),
           '[]'::jsonb
         )
    into v_rows
    from (
      select t.id,
             t.city,
             t.timezone,
             t.close_date,
             t.arrival_estimate,
             t.is_open,
             t.is_active,
             t.created_at,
             t.archived_at,
             (select count(*) from public.orders o where o.trip_id = t.id)   as order_count,
             (select count(*) from public.products p where p.trip_id = t.id) as product_count
        from public.trips t
       where (p_include_archived or t.archived_at is null or t.is_active)
         and (v_search is null or t.city ilike '%' || v_search || '%')
       order by t.is_active desc, t.created_at desc
       limit v_limit offset v_offset
    ) x;

  return jsonb_build_object('rows', v_rows, 'total', v_total);
end;
$fn$;

comment on function public.admin_list_trips(text, int, int, boolean) is
  'One page of trips with order/product counts. include_archived=false hides archived rows but keeps the active trip. Admins only.';

revoke all on function public.admin_list_trips(text, int, int, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_list_trips(text, int, int, boolean) to authenticated;

create or replace function public.admin_set_trip_archive(
  p_trip_id  uuid,
  p_archived boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_trip public.trips;
begin
  perform public.assert_admin();

  if p_trip_id is null then
    raise exception 'Trip tidak ditemukan.'
      using errcode = 'P0002', hint = 'TRIP_NOT_FOUND';
  end if;

  select * into v_trip from public.trips where id = p_trip_id for update;
  if not found then
    raise exception 'Trip tidak ditemukan.'
      using errcode = 'P0002', hint = 'TRIP_NOT_FOUND';
  end if;

  if v_trip.is_active and coalesce(p_archived, false) then
    raise exception 'Trip aktif tidak bisa diarsipkan. Mulai trip baru untuk mengarsipkannya.'
      using errcode = '22023', hint = 'TRIP_ACTIVE';
  end if;

  update public.trips
     set archived_at = case when coalesce(p_archived, false) then now() else null end
   where id = p_trip_id
   returning * into v_trip;

  return jsonb_build_object(
    'id', v_trip.id,
    'city', v_trip.city,
    'timezone', v_trip.timezone,
    'is_active', v_trip.is_active,
    'archived_at', v_trip.archived_at
  );
end;
$fn$;

comment on function public.admin_set_trip_archive(uuid, boolean) is
  'Marks a non-active trip archived or restores it. The active trip cannot be archived. Admins only.';

revoke all on function public.admin_set_trip_archive(uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_trip_archive(uuid, boolean) to authenticated;

-- ----------------------------------------------------------------------------

create or replace function public.submit_jastip_order(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  c_max_items constant int := 50;
  c_max_qty   constant int := 999;
  c_dp_pct    constant int := 50;

  v_settings   public.trip_settings;
  v_trip_id    uuid;
  v_trip_city  text;
  v_trip_tz    text;
  v_order_tz   text;
  v_scheme     text;
  v_pct        int;
  v_terms_ok   boolean := false;
  v_terms_ver  text;
  v_name       text;
  v_wa         text;
  v_address    text;
  v_courier    text;
  v_items      jsonb;
  v_elem       jsonb;
  v_pid        uuid;
  v_qty        int;
  v_seen       uuid[] := '{}';
  v_found      int;
  v_locked     int := 0;
  v_row        record;
  v_subtotal   bigint := 0;
  v_total_fee  bigint := 0;
  v_total      bigint := 0;
  v_dp         bigint := 0;
  v_remaining  bigint := 0;
  v_order_id   uuid   := gen_random_uuid();
  v_order_code text;
  v_attempt    int    := 0;
begin
  -- ---- payload validation --------------------------------------------------
  if payload is null or jsonb_typeof(payload) <> 'object' then
    raise exception 'Data pesanan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_name := btrim(coalesce(payload ->> 'customer_name', ''));
  if length(v_name) < 3 or length(v_name) > 100 then
    raise exception 'Nama pemesan harus 3-100 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_wa := public.normalize_wa(payload ->> 'customer_wa');
  if length(v_wa) < 10 or length(v_wa) > 15 then
    raise exception 'Nomor WhatsApp tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_address := btrim(coalesce(payload ->> 'shipping_address', ''));
  if length(v_address) < 10 or length(v_address) > 400 then
    raise exception 'Alamat pengiriman harus 10-400 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_courier := btrim(coalesce(payload ->> 'courier', ''));
  if length(v_courier) < 2 or length(v_courier) > 60 then
    raise exception 'Kurir wajib dipilih.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Two payment options only. A missing key falls back to "DP" so a client
  -- cached before 0.9.0 keeps working; anything else is rejected outright.
  v_scheme := upper(btrim(coalesce(payload ->> 'payment_scheme', 'DP')));
  if v_scheme not in ('DP', 'FULL') then
    raise exception 'Metode pembayaran tidak dikenal.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  v_pct := case when v_scheme = 'FULL' then 100 else c_dp_pct end;

  -- Consent is recorded, not enforced: a client cached before 0.17.0 must still
  -- be able to check out, and the storefront is what requires the checkbox.
  -- Anything that is not an explicit yes leaves both columns null.
  v_terms_ok := lower(btrim(coalesce(payload ->> 'terms_accepted', 'false')))
                in ('true', 't', '1', 'yes');
  if v_terms_ok then
    v_terms_ver := left(nullif(btrim(coalesce(payload ->> 'terms_version', '')), ''), 64);
  end if;

  v_items := payload -> 'items';
  if v_items is null or jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) = 0 then
    raise exception 'Pesanan harus berisi minimal 1 produk.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  if jsonb_array_length(v_items) > c_max_items then
    raise exception 'Maksimal % produk per pesanan.', c_max_items
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- validate every element before casting so we never surface a raw 22P02
  for v_elem in select value from jsonb_array_elements(v_items) loop
    if jsonb_typeof(v_elem) <> 'object' then
      raise exception 'Format item pesanan tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    if coalesce(v_elem ->> 'product_id', '')
         !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'ID produk tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    v_pid := (v_elem ->> 'product_id')::uuid;
    if v_pid = any (v_seen) then
      raise exception 'Produk yang sama tidak boleh dikirim dua kali dalam satu pesanan.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_seen := v_seen || v_pid;

    if coalesce(v_elem ->> 'quantity', '') !~ '^[0-9]{1,3}$' then
      raise exception 'Jumlah produk harus bilangan bulat 1-999.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_qty := (v_elem ->> 'quantity')::int;
    if v_qty < 1 or v_qty > c_max_qty then
      raise exception 'Jumlah produk harus antara 1 dan %.', c_max_qty
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    if length(coalesce(v_elem ->> 'notes', '')) > 200 then
      raise exception 'Catatan per item maksimal 200 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end loop;

  -- ---- trip availability ---------------------------------------------------
  select * into v_settings from public.trip_settings where id = 1;
  if not found then
    raise exception 'Pengaturan trip belum dikonfigurasi oleh admin.'
      using errcode = 'P0005', hint = 'TRIP_NOT_CONFIGURED';
  end if;
  if not coalesce(v_settings.is_open, false) then
    raise exception 'Trip sedang ditutup. Silakan cek kembali nanti.'
      using errcode = 'P0004', hint = 'TRIP_CLOSED';
  end if;
  if v_settings.close_date is not null and v_settings.close_date <= now() then
    raise exception 'Batas waktu pemesanan sudah berakhir.'
      using errcode = 'P0004', hint = 'TRIP_CLOSED';
  end if;

  -- ---- which trip is this? -------------------------------------------------
  -- Every order must belong to a trip: an unattributed order is exactly the
  -- problem this column exists to solve, so refuse rather than store null.
  -- The trip's zone is the order's display zone and the source of the order-code
  -- date prefix; the current setting is only a fallback for a bad row.
  select t.id, t.city, t.timezone into v_trip_id, v_trip_city, v_trip_tz
    from public.trips t
   where t.is_active;

  if v_trip_id is null then
    raise exception 'Pengaturan trip belum dikonfigurasi oleh admin.'
      using errcode = 'P0005', hint = 'TRIP_NOT_CONFIGURED';
  end if;

  v_order_tz := public.safe_timezone(
    coalesce(v_trip_tz, v_settings.admin_timezone)
  );

  -- ---- products must exist and still be on sale ----------------------------
  -- 0.21.0: an archived product is treated like a missing one. A stale cart or
  -- a direct RPC call must not buy a product the admin has retired.
  select count(*) into v_found
    from public.products p
   where p.id = any (v_seen)
     and p.archived_at is null;
  if v_found <> array_length(v_seen, 1) then
    raise exception 'Salah satu produk tidak ditemukan, sudah dihapus, atau tidak tersedia di trip ini.'
      using errcode = 'P0002', hint = 'PRODUCT_NOT_FOUND';
  end if;

  -- ---- reclaim quota held by abandoned orders ------------------------------
  -- Runs before the stock check, so a customer who arrives after a burst of
  -- unpaid orders is not blocked by phantom stock. If this checkout fails, the
  -- whole transaction (sweep included) rolls back, which is fine: the storefront
  -- also calls release_expired_orders() on load, in its own transaction.
  perform public.release_expired_orders();

  -- ---- lock rows (ordered by id -> no deadlocks), price server-side -------
  for v_row in
    select p.id, p.name, p.price, p.jastip_fee, p.quota_available,
           (e.value ->> 'quantity')::int as quantity
      from jsonb_array_elements(v_items) as e (value)
      join public.products p
        on p.id = (e.value ->> 'product_id')::uuid
       and p.archived_at is null
     order by p.id
       for update of p
  loop
    v_locked := v_locked + 1;

    if v_row.quota_available < v_row.quantity then
      raise exception 'Stok "%" tidak mencukupi (tersisa %).',
                      v_row.name, v_row.quota_available
        using errcode = 'P0003', hint = 'OUT_OF_STOCK';
    end if;

    v_subtotal  := v_subtotal  + (v_row.price * v_row.quantity);
    v_total_fee := v_total_fee + (v_row.jastip_fee * v_row.quantity);
  end loop;

  -- A row archived between the count above and the lock would silently drop out
  -- of the join; refuse instead of creating an order with fewer items.
  if v_locked <> array_length(v_seen, 1) then
    raise exception 'Salah satu produk tidak tersedia lagi. Muat ulang halaman.'
      using errcode = 'P0002', hint = 'PRODUCT_NOT_FOUND';
  end if;

  v_total := v_subtotal + v_total_fee;
  if v_total <= 0 then
    raise exception 'Total pesanan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Whole-rupiah arithmetic only. The split lives in order_amounts() so the
  -- checkout, the scheme edit and the item edit cannot disagree: 50% DP is
  -- rounded UP to the nearest Rp 100 (never under-pay) and capped at the total;
  -- 100% is simply the total. js/config.js calcAmountDue() mirrors it.
  select a.dp_amount, a.remaining_amount into v_dp, v_remaining
    from public.order_amounts(v_total, v_scheme) a;

  -- ---- create the order (retry on the unlikely order_code collision) ------
  loop
    v_attempt := v_attempt + 1;
    v_order_code := 'JL'
      || to_char((now() at time zone v_order_tz), 'YYMMDD')
      || '-'
      || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

    begin
      insert into public.orders (
        id, order_code, customer_name, customer_wa, shipping_address, courier,
        total_amount, dp_amount, remaining_amount, payment_scheme, status,
        terms_accepted_at, terms_version,
        trip_id, trip_city, trip_timezone
      ) values (
        v_order_id, v_order_code, v_name, v_wa, v_address, v_courier,
        v_total, v_dp, v_remaining, v_scheme, 'PENDING_DP',
        case when v_terms_ok then now() else null end, v_terms_ver,
        v_trip_id, v_trip_city, v_order_tz
      );
      exit;
    exception when unique_violation then
      if v_attempt >= 5 then
        raise exception 'Gagal membuat kode pesanan. Silakan coba lagi.'
          using errcode = '23505', hint = 'ORDER_CODE_FAILED';
      end if;
    end;
  end loop;

  -- ---- persist items and deduct quota -------------------------------------
  for v_row in
    select p.id, p.name, p.price, p.jastip_fee,
           (e.value ->> 'quantity')::int as quantity,
           nullif(btrim(coalesce(e.value ->> 'notes', '')), '') as notes
      from jsonb_array_elements(v_items) as e (value)
      join public.products p on p.id = (e.value ->> 'product_id')::uuid
     order by p.id
  loop
    insert into public.order_items (
      order_id, product_id, quantity, notes, price_at_purchase, fee_at_purchase
    ) values (
      v_order_id, v_row.id, v_row.quantity, v_row.notes, v_row.price, v_row.jastip_fee
    );

    update public.products
       set quota_available = quota_available - v_row.quantity
     where id = v_row.id
       and quota_available >= v_row.quantity;

    if not found then
      raise exception 'Stok "%" tidak mencukupi.', v_row.name
        using errcode = 'P0003', hint = 'OUT_OF_STOCK';
    end if;
  end loop;

  -- ---- status history ------------------------------------------------------
  insert into public.order_events (order_id, from_status, to_status, actor)
  values (v_order_id, null, 'PENDING_DP', null);

  return jsonb_build_object(
    'order_id',         v_order_id,
    'order_code',       v_order_code,
    'customer_name',    v_name,
    'total_amount',     v_total,
    'dp_amount',        v_dp,
    'dp_percentage',    v_pct,
    'remaining_amount', v_remaining,
    'payment_scheme',   v_scheme,
    'status',           'PENDING_DP',
    'terms_accepted',   v_terms_ok,
    'terms_version',    v_terms_ver,
    'trip_id',          v_trip_id,
    'trip_city',        v_trip_city,
    'trip_timezone',    v_order_tz
  );

exception
  when others then
    -- Never leak schema/constraint internals to the browser.
    if sqlstate in ('22023', 'P0002', 'P0003', 'P0004', 'P0005', '23505') then
      raise;
    end if;
    raise warning 'submit_jastip_order failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Terjadi kesalahan saat memproses pesanan. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.submit_jastip_order(jsonb) is
  'Atomically creates an order (server-side pricing + quota deduction + optional terms consent). Callable by anon.';

-- Supabase's default privileges hand EXECUTE to anon/authenticated at CREATE
-- time, which `revoke ... from public` does not undo: name the roles explicitly
-- so the ACL is the same on a bare PostgreSQL as it is on Supabase.
revoke all on function public.submit_jastip_order(jsonb)
  from public, anon, authenticated;
grant execute on function public.submit_jastip_order(jsonb) to anon, authenticated;

create or replace function public.lookup_order(p_code text, p_wa text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_code      text;
  v_wa        text;
  v_order     public.orders;
  v_phone_key bigint;
begin
  v_code := upper(btrim(coalesce(p_code, '')));
  if length(v_code) < 6 or length(v_code) > 40 then
    raise exception 'Kode pesanan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Same normalisation as submit_jastip_order(), so 08…, 628… and +62… all match.
  v_wa := public.normalize_wa(p_wa);
  if length(v_wa) < 10 or length(v_wa) > 15 then
    raise exception 'Nomor WhatsApp tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Rate-limit before touching the order table. The guard stores hashes only
  -- and returns the phone key so a hit can clear this phone's window.
  v_phone_key := public.lookup_rate_guard(v_wa, public.lookup_client_ip());

  select * into v_order
    from public.orders o
   where o.order_code = v_code
     and o.customer_wa = v_wa;

  -- A miss returns null instead of raising. A typo in the code or the phone is
  -- the likeliest event on this page, and it is the customer's mistake, not a
  -- server fault — a 500 there would bury real errors in the API log. One answer
  -- for a wrong code and a wrong phone alike also keeps the response from
  -- becoming a way to test whether a code exists.
  if not found then
    return null;
  end if;

  -- A successful lookup clears the phone's window; IP attempts stay for the
  -- broader abuse backstop.
  perform public.lookup_rate_reset(v_phone_key);

  return jsonb_build_object(
    'order_code',       v_order.order_code,
    'status',           v_order.status,
    'payment_scheme',   v_order.payment_scheme,
    'total_amount',     v_order.total_amount,
    'dp_amount',        v_order.dp_amount,
    'remaining_amount', v_order.remaining_amount,
    -- Settlement: remaining_amount stays the billed balance; settled says it
    -- has been collected, so the page can hide the Sisa row and print the date.
    'settled',          v_order.settled_at is not null,
    'settled_at',       v_order.settled_at,
    'courier',          v_order.courier,
    'tracking_number',  v_order.tracking_number,
    'tracking_url',     v_order.tracking_url,
    'created_at',       v_order.created_at,
    'updated_at',       v_order.updated_at,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name', p.name,
               'quantity', oi.quantity,
               'price', oi.price_at_purchase,
               'fee', oi.fee_at_purchase
             ) order by p.name)
        from public.order_items oi
        join public.products p on p.id = oi.product_id
       where oi.order_id = v_order.id
    ), '[]'::jsonb),
    -- Additional charges, their subtotal, and each fee's optional receipt. The
    -- signed URL is a bearer link, returned only after the code+phone match.
    'fees', coalesce((
      select jsonb_agg(jsonb_build_object(
               'label', f.label,
               'amount', f.amount,
               'receipt', case
                 when r.id is null then null
                 else jsonb_build_object(
                   'mime_type', r.mime_type,
                   'url', case when r.signed_url_expires_at > now() then r.signed_url else null end,
                   'expires_at', r.signed_url_expires_at,
                   'expired', r.signed_url_expires_at <= now()
                 )
               end
             ) order by f.created_at, f.id)
        from public.order_fees f
        left join public.order_fee_receipts r on r.order_fee_id = f.id
       where f.order_id = v_order.id
    ), '[]'::jsonb),
    -- Purchase receipts (bukti/struk belanja), same live-link rule.
    'purchase_receipts', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', pr.id,
               'mime_type', pr.mime_type,
               'url', case when pr.signed_url_expires_at > now() then pr.signed_url else null end,
               'expires_at', pr.signed_url_expires_at,
               'expired', pr.signed_url_expires_at <= now()
             ) order by pr.created_at, pr.id)
        from public.order_purchase_receipts pr
       where pr.order_id = v_order.id
    ), '[]'::jsonb),
    'fees_amount', (
      select coalesce(sum(f.amount), 0)::bigint
        from public.order_fees f
       where f.order_id = v_order.id
    ),
    'items_total', (
      select coalesce(sum(oi.quantity * (oi.price_at_purchase + oi.fee_at_purchase)), 0)::bigint
        from public.order_items oi
       where oi.order_id = v_order.id
    ),
    -- The admin's number is already public on the storefront; carrying it here
    -- keeps the page to one round trip.
    'admin_whatsapp', (select ts.admin_whatsapp from public.trip_settings ts where ts.id = 1),
    -- The order's own snapshot, so an old order keeps its zone after a later
    -- trip or a setting change. Fall back to the current setting for pre-0.37
    -- rows; safe_timezone() keeps an invalid value from breaking Intl.
    'trip_timezone', public.safe_timezone(coalesce(
      v_order.trip_timezone,
      (select ts.admin_timezone from public.trip_settings ts where ts.id = 1)
    )),
    -- Legacy key for cached cek.js clients: the current setting, not the order
    -- snapshot. New clients prefer trip_timezone above.
    'admin_timezone', (
      select to_jsonb(ts) ->> 'admin_timezone'
        from public.trip_settings ts where ts.id = 1
    )
  );
end;
$fn$;

comment on function public.lookup_order(text, text) is
  'Customer order status by order_code + WhatsApp number. Returns status, amounts, settlement state, item names/prices, additional fees and purchase receipts with their optional live links, the admin contact, the order''s trip timezone snapshot and the current admin zone only — never customer PII — or null when nothing matches. Callable by anon.';

revoke all on function public.lookup_order(text, text) from public, anon, authenticated;
grant execute on function public.lookup_order(text, text) to anon, authenticated;

create or replace function public.admin_dashboard(p_trip_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  c_low_stock   constant int := 3;
  c_aging_list  constant int := 5;
  c_stock_list  constant int := 10;
  c_events_list constant int := 8;

  v_now         timestamptz := now();
  v_expiry      int;
  v_tz          text;
  v_active_trip public.trips;
  v_scope_trip  public.trips;
  v_result      jsonb;
begin
  perform public.assert_admin();

  select coalesce(ts.pending_dp_expiry_minutes, 0)
    into v_expiry
    from public.trip_settings ts
   where ts.id = 1;

  select * into v_active_trip from public.trips t where t.is_active limit 1;
  if p_trip_id is not null then
    select * into v_scope_trip from public.trips t where t.id = p_trip_id;
  end if;

  -- A scoped old trip must read in its own zone. For "all trips" the top line
  -- uses the active trip; each aging/event row carries its own snapshot.
  v_tz := public.safe_timezone(coalesce(
    v_scope_trip.timezone,
    v_active_trip.timezone,
    (select ts.admin_timezone from public.trip_settings ts where ts.id = 1)
  ));

  with scoped as (
    select o.*
      from public.orders o
     where p_trip_id is null or o.trip_id = p_trip_id
  ),
  status_counts as (
    select jsonb_object_agg(s.status, coalesce(c.n, 0)) as obj
      from (values ('PENDING_DP'), ('DP_PAID'), ('PURCHASED'), ('DISIAPKAN'),
                   ('SHIPPED'), ('COMPLETED'), ('CANCELLED')) as s (status)
      left join (
        select o.status, count(*)::int as n
          from scoped o
         group by o.status
      ) c on c.status = s.status
  ),
  money_totals as (
    select
      count(*) filter (where o.status = 'PENDING_DP')::int as awaiting_dp_count,
      coalesce(sum(o.dp_amount) filter (where o.status = 'PENDING_DP'), 0)::bigint
        as awaiting_dp_amount,
      count(*) filter (
        where o.status not in ('PENDING_DP', 'CANCELLED')
          and o.settled_at is null
          and o.remaining_amount > 0
      )::int as balance_due_count,
      coalesce(sum(o.remaining_amount) filter (
        where o.status not in ('PENDING_DP', 'CANCELLED')
          and o.settled_at is null
          and o.remaining_amount > 0
      ), 0)::bigint as balance_due_amount
      from scoped o
  ),
  aging as (
    select
      count(*) filter (
        where v_expiry > 0
          and extract(epoch from (v_now - o.created_at)) / 60 > v_expiry
      )::int as overdue_count,
      coalesce(sum(o.dp_amount) filter (
        where v_expiry > 0
          and extract(epoch from (v_now - o.created_at)) / 60 > v_expiry
      ), 0)::bigint as overdue_amount,
      min(o.created_at) filter (
        where v_expiry > 0
          and extract(epoch from (v_now - o.created_at)) / 60 > v_expiry
      ) as oldest_at
      from scoped o
     where o.status = 'PENDING_DP'
  ),
  aging_list as (
    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'order_code', t.order_code,
                 'created_at', t.created_at,
                 'trip_timezone', t.trip_timezone,
                 'age_minutes', floor(extract(epoch from (v_now - t.created_at)) / 60)::int,
                 'dp_amount', t.dp_amount
               ) order by t.created_at
             ), '[]'::jsonb) as rows
      from (
        select o.order_code, o.created_at, o.trip_timezone, o.dp_amount
          from scoped o
         where o.status = 'PENDING_DP'
           and v_expiry > 0
           and extract(epoch from (v_now - o.created_at)) / 60 > v_expiry
         order by o.created_at
         limit c_aging_list
      ) t
  ),
  out_count as (
    select count(*)::int as n
      from public.products p
     where p.archived_at is null and p.quota_available = 0
  ),
  out_list as (
    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'id', t.id, 'name', t.name, 'category', t.category,
                 'quota_available', t.quota_available,
                 'quota_per_trip', t.quota_per_trip
               ) order by t.name
             ), '[]'::jsonb) as rows
      from (
        select p.id, p.name, p.category, p.quota_available, p.quota_per_trip
          from public.products p
         where p.archived_at is null and p.quota_available = 0
         order by p.name
         limit c_stock_list
      ) t
  ),
  low_count as (
    select count(*)::int as n
      from public.products p
     where p.archived_at is null
       and p.quota_available > 0
       and p.quota_available <= c_low_stock
  ),
  low_list as (
    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'id', t.id, 'name', t.name, 'category', t.category,
                 'quota_available', t.quota_available,
                 'quota_per_trip', t.quota_per_trip
               ) order by t.quota_available, t.name
             ), '[]'::jsonb) as rows
      from (
        select p.id, p.name, p.category, p.quota_available, p.quota_per_trip
          from public.products p
         where p.archived_at is null
           and p.quota_available > 0
           and p.quota_available <= c_low_stock
         order by p.quota_available, p.name
         limit c_stock_list
      ) t
  ),
  events as (
    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'order_code', t.order_code,
                 'trip_city', t.trip_city,
                 'trip_timezone', t.trip_timezone,
                 'from_status', t.from_status,
                 'to_status', t.to_status,
                 'actor', t.actor,
                 'created_at', t.created_at
               ) order by t.created_at desc, t.id desc
             ), '[]'::jsonb) as rows
      from (
        select e.id, e.from_status, e.to_status, e.actor, e.created_at,
               o.order_code, o.trip_city, o.trip_timezone
          from public.order_events e
          join public.orders o on o.id = e.order_id
         where p_trip_id is null or o.trip_id = p_trip_id
         order by e.created_at desc, e.id desc
         limit c_events_list
      ) t
  )
  select jsonb_build_object(
    'generated_at', v_now,
    'timezone', v_tz,
    'expiry_minutes', v_expiry,
    'scope', jsonb_build_object(
      'trip_id', p_trip_id,
      'timezone', v_tz,
      'label', case
        when p_trip_id is null then 'Semua trip'
        else coalesce(v_scope_trip.city, 'Trip tidak ditemukan')
      end
    ),
    'active_trip', case
      when v_active_trip.id is null then null
      else jsonb_build_object(
        'id', v_active_trip.id,
        'city', v_active_trip.city,
        'timezone', v_active_trip.timezone,
        'is_open', v_active_trip.is_open,
        'close_date', v_active_trip.close_date
      )
    end,
    'money', jsonb_build_object(
      'awaiting_dp_count', money_totals.awaiting_dp_count,
      'awaiting_dp_amount', money_totals.awaiting_dp_amount,
      'balance_due_count', money_totals.balance_due_count,
      'balance_due_amount', money_totals.balance_due_amount,
      'outstanding_total',
        money_totals.awaiting_dp_amount + money_totals.balance_due_amount
    ),
    'status_counts', status_counts.obj,
    'dp_aging', jsonb_build_object(
      'overdue_count', aging.overdue_count,
      'overdue_amount', aging.overdue_amount,
      'oldest_at', aging.oldest_at,
      'overdue', aging_list.rows
    ),
    'stock', jsonb_build_object(
      'threshold', c_low_stock,
      'out_of_stock_count', out_count.n,
      'low_stock_count', low_count.n,
      'out_of_stock', out_list.rows,
      'low_stock', low_list.rows
    ),
    'recent_events', events.rows
  )
  into v_result
  from status_counts, money_totals, aging, aging_list,
       out_count, out_list, low_count, low_list, events;

  return v_result;
exception
  when others then
    if sqlstate = '42501' then
      raise;
    end if;
    raise warning 'admin_dashboard failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal memuat ringkasan. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_dashboard(uuid) is
  'Read-only admin aggregates for the Ringkasan tab: awaiting DP vs balance due, status counts, DP aging, low/out-of-stock and recent events. Scoped by p_trip_id (null = all trips). Admins only.';

revoke all on function public.admin_dashboard(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_dashboard(uuid) to authenticated;


commit;
