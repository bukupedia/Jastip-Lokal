-- ============================================================================
--  0.21.0 — fresh-trip products, archive view, copy from another trip
--
--  Starting a trip used to keep every product and restock quota_available from
--  quota_per_trip. Real trips often bring different souvenirs, so the default
--  is now FRESH: the previous catalogue is archived (archived_at set) and the
--  storefront starts empty. KEEP remains available for a repeat trip.
--
--  Products cannot be deleted once an order references them (order_items uses
--  ON DELETE RESTRICT), so "not carrying over" means hiding, not deleting. The
--  archived rows stay for order history and can be copied into the active trip
--  with fresh per-item quotas through admin_copy_products().
--
--  This delta:
--    1. adds products.archived_at and products.trip_id (+ trigger + backfill),
--    2. replaces admin_start_trip() with the FRESH/KEEP mode,
--    3. adds admin_copy_products(),
--    4. hides archived rows from buyers while admins still read them,
--    5. makes submit_jastip_order() refuse archived products.
--
--  Apply this BEFORE deploying the 0.21.0 frontend. A frontend-first deploy is
--  safe: the panel falls back to the old product select and the old 3-arg RPC,
--  and the storefront simply sees every product as it does today.
--  Safe to re-run.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. products: archive flag and trip tag
-- ----------------------------------------------------------------------------
alter table public.products add column if not exists archived_at timestamptz;
alter table public.products add column if not exists trip_id uuid;

do $do$
begin
  if not exists (select 1 from pg_constraint where conname = 'products_trip_fk') then
    alter table public.products
      add constraint products_trip_fk
      foreign key (trip_id) references public.trips (id)
      on update cascade on delete restrict;
  end if;
end;
$do$;

create index if not exists products_trip_idx on public.products (trip_id);
create index if not exists products_archived_idx
  on public.products (archived_at) where archived_at is not null;

comment on column public.products.archived_at is
  'When set, the product is hidden from buyers but kept for order history. A FRESH trip start archives every active product.';
comment on column public.products.trip_id is
  'The trip a product was created for. Null on rows that predate 0.21.0 and were never attributed.';

-- Attribute the existing catalogue to the trip that is active now. Null-only,
-- so a re-run never moves a product that already has a trip.
update public.products p
   set trip_id = t.id
  from public.trips t
 where t.is_active
   and p.trip_id is null;

-- New products inherit the active trip unless the caller supplies one, so the
-- panel and a direct PostgREST insert both end up attributed.
create or replace function public.set_product_trip()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if new.trip_id is null then
    select t.id into new.trip_id
      from public.trips t
     where t.is_active;
  end if;
  return new;
end;
$fn$;

drop trigger if exists products_set_trip on public.products;
create trigger products_set_trip
  before insert on public.products
  for each row execute function public.set_product_trip();

-- ----------------------------------------------------------------------------
-- 2. admin_start_trip: FRESH (default) or KEEP
--
-- The old 3-argument signature is dropped first: with a 4th defaulted argument
-- it would remain as a separate overload and a 3-argument call would keep the
-- old restock behaviour.
-- ----------------------------------------------------------------------------
drop function if exists public.admin_start_trip(text, timestamptz, text);

create or replace function public.admin_start_trip(
  p_city             text,
  p_close_date       timestamptz default null,
  p_arrival_estimate text default null,
  p_product_mode     text default 'FRESH'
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

  insert into public.trips (city, close_date, arrival_estimate, is_open, is_active)
  values (v_city, p_close_date, v_eta, true, true)
  returning * into v_trip;

  update public.trip_settings
     set destination_city = v_trip.city,
         close_date       = v_trip.close_date,
         arrival_estimate = v_trip.arrival_estimate,
         is_open          = true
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
comment on function public.admin_start_trip(text, timestamptz, text, text) is
  'Archives the active trip and opens a new one. FRESH (default) archives every active product so the catalogue starts empty; KEEP restocks them to quota_per_trip. Existing orders keep their trip_id. Admins only.';

revoke all on function public.admin_start_trip(text, timestamptz, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_start_trip(text, timestamptz, text, text) to authenticated;

-- ----------------------------------------------------------------------------
-- 3. admin_copy_products: duplicate selected rows into the active trip
-- ----------------------------------------------------------------------------
create or replace function public.admin_copy_products(
  p_source_trip_id uuid,
  p_items          jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_active_trip uuid;
  v_item        jsonb;
  v_src         public.products;
  v_id          uuid;
  v_quota       int;
  v_seen        uuid[] := '{}';
  v_ids         uuid[] := '{}';
  v_count       int := 0;
begin
  perform public.assert_admin();

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Pilih minimal satu produk untuk disalin.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  if jsonb_array_length(p_items) > 100 then
    raise exception 'Maksimal 100 produk sekali salin.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  select t.id into v_active_trip from public.trips t where t.is_active;
  if v_active_trip is null then
    raise exception 'Pengaturan trip belum dikonfigurasi oleh admin.'
      using errcode = 'P0005', hint = 'TRIP_NOT_CONFIGURED';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Format item salinan tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    if coalesce(v_item ->> 'product_id', '')
         !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'ID produk tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    v_id := (v_item ->> 'product_id')::uuid;
    if v_id = any (v_seen) then
      raise exception 'Produk yang sama dipilih lebih dari sekali.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_seen := v_seen || v_id;

    select * into v_src
      from public.products p
     where p.id = v_id
       and (p_source_trip_id is null or p.trip_id = p_source_trip_id);
    if not found then
      raise exception 'Produk sumber tidak ditemukan.'
        using errcode = 'P0002', hint = 'PRODUCT_NOT_FOUND';
    end if;

    if v_item ? 'quota' and nullif(btrim(coalesce(v_item ->> 'quota', '')), '') is not null then
      if (v_item ->> 'quota') !~ '^[0-9]{1,7}$' then
        raise exception 'Kuota salinan harus bilangan bulat 0-1000000.'
          using errcode = '22023', hint = 'VALIDATION_ERROR';
      end if;
      v_quota := (v_item ->> 'quota')::int;
    else
      v_quota := v_src.quota_per_trip;
    end if;
    if v_quota < 0 or v_quota > 1000000 then
      raise exception 'Kuota salinan harus bilangan bulat 0-1000000.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    insert into public.products (
      name, category, store_location, price, jastip_fee,
      quota_available, quota_per_trip, image_url, description,
      trip_id, archived_at
    ) values (
      v_src.name, v_src.category, v_src.store_location, v_src.price, v_src.jastip_fee,
      v_quota, v_quota, v_src.image_url, v_src.description,
      v_active_trip, null
    ) returning id into v_id;

    v_ids   := v_ids || v_id;
    v_count := v_count + 1;
  end loop;

  return jsonb_build_object(
    'copied',      v_count,
    'trip_id',     v_active_trip,
    'product_ids', to_jsonb(v_ids)
  );

exception
  when others then
    if sqlstate in ('22023', '42501', 'P0002', 'P0005', '22P02') then
      raise;
    end if;
    raise warning 'admin_copy_products failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menyalin produk. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;
comment on function public.admin_copy_products(uuid, jsonb) is
  'Copies selected products from a source trip into the active trip as new rows with fresh quotas. Source rows and order history are untouched. Admins only.';

revoke all on function public.admin_copy_products(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_copy_products(uuid, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- 4. RLS: buyers see the current catalogue, admins see everything
-- ----------------------------------------------------------------------------
drop policy if exists products_public_read on public.products;
create policy products_public_read
  on public.products for select
  to anon, authenticated
  using (archived_at is null);

drop policy if exists products_admin_read on public.products;
create policy products_admin_read
  on public.products for select
  to authenticated
  using (public.is_admin());

-- ----------------------------------------------------------------------------
-- 5. order path: an archived product cannot be bought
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

  -- The date prefix is the trip's local date. to_jsonb() keeps this function
  -- working on a project that has not added admin_timezone yet; an unknown or
  -- blank zone falls back to WIB instead of failing checkout.
  select coalesce(
           (select name from pg_timezone_names
             where name = nullif(to_jsonb(v_settings) ->> 'admin_timezone', '')),
           'Asia/Jakarta'
         )
    into v_order_tz;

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
      || to_char((now() at time zone v_order_tz), 'YYMMDD')
      || '-'
      || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

    begin
      insert into public.orders (
        id, order_code, customer_name, customer_wa, shipping_address, courier,
        total_amount, dp_amount, remaining_amount, payment_scheme, status,
        terms_accepted_at, terms_version,
        trip_id, trip_city
      ) values (
        v_order_id, v_order_code, v_name, v_wa, v_address, v_courier,
        v_total, v_dp, v_remaining, v_scheme, 'PENDING_DP',
        case when v_terms_ok then now() else null end, v_terms_ver,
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
    'terms_accepted',   v_terms_ok,
    'terms_version',    v_terms_ver,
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
  'Atomically creates an order (server-side pricing + quota deduction + optional terms consent). Callable by anon.';

revoke all on function public.submit_jastip_order(jsonb)
  from public, anon, authenticated;
grant execute on function public.submit_jastip_order(jsonb) to anon, authenticated;

commit;
