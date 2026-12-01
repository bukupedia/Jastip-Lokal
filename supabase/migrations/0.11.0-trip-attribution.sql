-- ============================================================================
--  0.11.0 — trip attribution on orders
--
--  Before this, `trip_settings` was a singleton describing "the trip" and an
--  order carried no reference to it. The moment the admin edits the city or the
--  close date, last month's orders look like they belong to this month's trip:
--  there is nothing to tell them apart. This migration gives a trip an identity
--  (`public.trips`) and stamps every order with the trip that was active when
--  it was placed (`orders.trip_id`, plus `orders.trip_city` so the row still
--  reads correctly if a trip is later renamed).
--
--  Design notes
--  ------------
--  * Exactly one trip is active at a time: a partial unique index on
--    `is_active` enforces it, so no pointer column can drift.
--  * `trip_settings` keeps its columns and stays the storefront's read model.
--    The storefront and any cached `js/app.js` keep reading the same row they
--    always read; the two admin RPCs below mirror the active trip into it. That
--    is the whole compatibility story — no view, no trigger, no client change.
--  * Existing orders are attributed to the trip that is active when this runs.
--    That is a guess for anything older than the migration, and the only one
--    available: the data to do better does not exist.
--  * Quotas are NOT touched here. Whether a new trip should reset product
--    quotas is a product decision, deliberately left open.
--
--  Apply this BEFORE deploying the 0.11.0 frontend. The panel degrades to the
--  old behaviour if it is missing (it retries without the trip columns), but
--  the trip filter and the trip label stay hidden until the SQL is applied.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. trips — one row per jastip trip, newest active
-- ----------------------------------------------------------------------------
create table if not exists public.trips (
  id               uuid        primary key default gen_random_uuid(),
  city             text        not null,
  close_date       timestamptz,
  arrival_estimate text,
  is_open          boolean     not null default true,
  is_active        boolean     not null default true,
  created_at       timestamptz not null default now(),
  archived_at      timestamptz,
  constraint trips_city_len_chk check (length(btrim(city)) between 1 and 80),
  constraint trips_eta_len_chk  check (arrival_estimate is null or length(arrival_estimate) <= 120)
);

-- One active trip, enforced by the database rather than by the panel.
create unique index if not exists trips_one_active_idx
  on public.trips (is_active)
  where is_active;

create index if not exists trips_created_at_idx on public.trips (created_at desc);

comment on table public.trips is
  'One row per jastip trip. Exactly one row has is_active = true; new orders are stamped with it.';
comment on column public.trips.is_active is
  'The active trip. Archiving (admin_start_trip) sets this false and is_open false in the same statement.';
comment on column public.trips.is_open is
  'Whether the PO for this trip accepts orders. Mirrored into trip_settings.is_open.';

-- ----------------------------------------------------------------------------
-- 2. orders.trip_id — which trip this order belongs to
-- ----------------------------------------------------------------------------
alter table public.orders add column if not exists trip_id uuid;
alter table public.orders add column if not exists trip_city text;

do $do$
begin
  if not exists (select 1 from pg_constraint where conname = 'orders_trip_fk') then
    alter table public.orders
      add constraint orders_trip_fk
      foreign key (trip_id) references public.trips (id) on delete restrict;
  end if;
end;
$do$;

-- The panel filters by trip and orders newest-first inside it.
create index if not exists orders_trip_idx on public.orders (trip_id, created_at desc);

comment on column public.orders.trip_id is
  'The trip active when the order was placed. Nullable only for rows that predate the backfill below.';
comment on column public.orders.trip_city is
  'Snapshot of trips.city at order time, so an old order still reads correctly after a rename.';

-- ----------------------------------------------------------------------------
-- 3. Backfill: the current trip_settings becomes the active trip, and every
--    existing order is attributed to it.
-- ----------------------------------------------------------------------------
insert into public.trips (city, close_date, arrival_estimate, is_open, is_active)
select coalesce(nullif(btrim(ts.destination_city), ''), 'Trip sebelumnya'),
       ts.close_date,
       ts.arrival_estimate,
       coalesce(ts.is_open, false),
       true
  from public.trip_settings ts
 where ts.id = 1
   and not exists (select 1 from public.trips where is_active);

update public.orders o
   set trip_id   = t.id,
       trip_city = t.city
  from public.trips t
 where t.is_active
   and o.trip_id is null;

-- ----------------------------------------------------------------------------
-- 4. RLS — admin only. The storefront never reads trips: it reads the mirror
--    in trip_settings, which keeps the customer-facing surface unchanged.
-- ----------------------------------------------------------------------------
alter table public.trips enable row level security;

drop policy if exists trips_admin_read on public.trips;
create policy trips_admin_read
  on public.trips for select
  to authenticated
  using (public.is_admin());

drop policy if exists trips_admin_insert on public.trips;
create policy trips_admin_insert
  on public.trips for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists trips_admin_update on public.trips;
create policy trips_admin_update
  on public.trips for update
  to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists trips_admin_delete on public.trips;
create policy trips_admin_delete
  on public.trips for delete
  to authenticated
  using (public.is_admin());

revoke all on table public.trips from public, anon, authenticated;
grant select, insert, update, delete on table public.trips to authenticated;

-- ----------------------------------------------------------------------------
-- 5. admin_save_trip(p_patch) — the Trip tab's single write path
--
--    Trip fields (city, close_date, arrival_estimate, is_open) go to the active
--    trip row; store-wide fields (admin_whatsapp, pending_dp_expiry_minutes)
--    stay in trip_settings; then the active trip is mirrored into trip_settings
--    for the storefront. One call, one transaction: a half-saved trip would
--    show a city in the panel that the banner does not have.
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

  select * into v_trip from public.trips t where t.is_active for update;

  if not found then
    -- First save on a project that has never had a trip: the form creates one.
    if v_city is null then
      raise exception 'Isi kota tujuan untuk memulai trip.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    insert into public.trips (city, close_date, arrival_estimate, is_open, is_active)
    values (v_city, v_close, v_eta, coalesce(v_open, true), true)
    returning * into v_trip;
  else
    update public.trips
       set city             = coalesce(v_city, city),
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
         admin_whatsapp              = case when p_patch ? 'admin_whatsapp'
                                            then v_wa else admin_whatsapp end,
         pending_dp_expiry_minutes   = coalesce(v_min, pending_dp_expiry_minutes)
   where id = 1;

  return jsonb_build_object(
    'id',               v_trip.id,
    'city',             v_trip.city,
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

-- ----------------------------------------------------------------------------
-- 6. admin_start_trip(city, close_date, arrival_estimate) — open a new trip
--
--    Archives the current one (inactive, closed) and starts a fresh active trip.
--    Orders keep their old trip_id, which is the whole point: the previous trip
--    stays readable as its own list. Product quotas are deliberately untouched.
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
  v_city text;
  v_eta  text;
  v_trip public.trips;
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

  return jsonb_build_object(
    'id',               v_trip.id,
    'city',             v_trip.city,
    'close_date',       v_trip.close_date,
    'arrival_estimate', v_trip.arrival_estimate,
    'is_open',          v_trip.is_open,
    'is_active',        v_trip.is_active,
    'created_at',       v_trip.created_at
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
  'Archives the active trip and opens a new one. Existing orders keep their trip_id. Admins only.';

revoke all on function public.admin_start_trip(text, timestamptz, text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_start_trip(text, timestamptz, text) to authenticated;

-- ----------------------------------------------------------------------------
-- 7. submit_jastip_order — stamp the active trip
--
--    Availability still comes from trip_settings (the mirror), so a cached
--    client sees no change; attribution comes from trips. An order with no trip
--    to belong to is refused rather than stored unattributed.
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
  v_scheme     text;
  v_pct        int;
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

  v_wa := regexp_replace(coalesce(payload ->> 'customer_wa', ''), '\D', '', 'g');
  if v_wa like '0%' then
    v_wa := '62' || substr(v_wa, 2);
  elsif v_wa not like '62%' then
    v_wa := '62' || v_wa;
  end if;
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
  select t.id, t.city into v_trip_id, v_trip_city
    from public.trips t
   where t.is_active;

  if v_trip_id is null then
    raise exception 'Pengaturan trip belum dikonfigurasi oleh admin.'
      using errcode = 'P0005', hint = 'TRIP_NOT_CONFIGURED';
  end if;

  -- ---- products must exist -------------------------------------------------
  select count(*) into v_found from public.products p where p.id = any (v_seen);
  if v_found <> array_length(v_seen, 1) then
    raise exception 'Salah satu produk tidak ditemukan atau sudah dihapus.'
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
      join public.products p on p.id = (e.value ->> 'product_id')::uuid
     order by p.id
       for update of p
  loop
    if v_row.quota_available < v_row.quantity then
      raise exception 'Stok "%" tidak mencukupi (tersisa %).',
                      v_row.name, v_row.quota_available
        using errcode = 'P0003', hint = 'OUT_OF_STOCK';
    end if;

    v_subtotal  := v_subtotal  + (v_row.price * v_row.quantity);
    v_total_fee := v_total_fee + (v_row.jastip_fee * v_row.quantity);
  end loop;

  v_total := v_subtotal + v_total_fee;
  if v_total <= 0 then
    raise exception 'Total pesanan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Whole-rupiah arithmetic only. 50% DP is rounded UP to the nearest Rp 100
  -- (never under-pay) and capped at the total; 100% is simply the total, and the
  -- cap absorbs the rounding of a total that is not a multiple of 100.
  -- js/config.js calcAmountDue() mirrors this exactly so the quoted amount
  -- equals the stored one.
  v_dp := least(
            (ceil((v_total * v_pct)::numeric / 10000) * 100)::bigint,
            v_total
          );
  v_remaining := v_total - v_dp;

  -- ---- create the order (retry on the unlikely order_code collision) ------
  loop
    v_attempt := v_attempt + 1;
    v_order_code := 'JL'
      || to_char((now() at time zone 'Asia/Jakarta'), 'YYMMDD')
      || '-'
      || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

    begin
      insert into public.orders (
        id, order_code, customer_name, customer_wa, shipping_address, courier,
        total_amount, dp_amount, remaining_amount, payment_scheme, status,
        trip_id, trip_city
      ) values (
        v_order_id, v_order_code, v_name, v_wa, v_address, v_courier,
        v_total, v_dp, v_remaining, v_scheme, 'PENDING_DP',
        v_trip_id, v_trip_city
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
    'trip_id',          v_trip_id,
    'trip_city',        v_trip_city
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
  'Creates one order atomically: validates, locks product rows, re-prices server-side, stamps the active trip, deducts quota and records the first status event. Callable by anon.';

revoke all on function public.submit_jastip_order(jsonb) from public, anon, authenticated;
grant execute on function public.submit_jastip_order(jsonb) to anon, authenticated;

commit;

-- ============================================================================
--  Verification (run manually after applying):
--
--    -- exactly one active trip, and it matches the storefront's mirror:
--    select id, city, is_active, is_open, close_date from public.trips order by created_at desc;
--    select destination_city, is_open, close_date, arrival_estimate from public.trip_settings where id = 1;
--
--    -- every order belongs to a trip (should return 0):
--    select count(*) from public.orders where trip_id is null;
--
--    -- as anon, trips must be unreadable (expect 42501 / permission denied):
--    begin;
--    set local role anon;
--    select count(*) from public.trips;
--    rollback;
--
--    -- the unique index holds: this must fail with 23505
--    begin;
--    insert into public.trips (city, is_active) values ('Duplikat', true);
--    rollback;
-- ============================================================================
