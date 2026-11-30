-- ============================================================================
-- Jastip Lokal — 0.9.0 payment options (DP 50% / lunas 100%)
--
-- Apply this ONCE in the Supabase SQL Editor, BEFORE deploying the 0.9.0
-- frontend. js/admin.js selects orders.payment_scheme, so the new frontend
-- against an unmigrated database fails with 42703 and the orders panel stays
-- empty. Everything here is idempotent: re-running it is harmless.
--
-- supabase/schema.sql remains the source of truth; this file is the delta for
-- an existing project.
-- ============================================================================

-- 1. Record which payment option the buyer chose. Every order placed before
--    0.9.0 was a deposit order, so 'DP' is the correct backfill.
alter table public.orders add column if not exists payment_scheme text not null default 'DP';

alter table public.orders drop constraint if exists orders_scheme_chk;
alter table public.orders add constraint orders_scheme_chk
  check (payment_scheme in ('DP', 'FULL'));

comment on column public.orders.payment_scheme is
  'DP = 50% deposit now, balance on delivery; FULL = paid in full up front (dp_amount = total, remaining_amount = 0).';

-- 2. The percentage is now a server constant. The old setting is retired but
--    kept, so historical rows and cached clients still read it.
comment on column public.trip_settings.dp_percentage is
  'Deprecated 0.9.0 — not read by pricing. Payment options are fixed at 50% DP or 100% full.';

-- 3. Re-price orders from the scheme instead of trip_settings.dp_percentage.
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
        total_amount, dp_amount, remaining_amount, payment_scheme, status
      ) values (
        v_order_id, v_order_code, v_name, v_wa, v_address, v_courier,
        v_total, v_dp, v_remaining, v_scheme, 'PENDING_DP'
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
    'status',           'PENDING_DP'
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
  'Atomically creates an order (server-side pricing + quota deduction). Callable by anon.';

-- Supabase's default privileges hand EXECUTE to anon/authenticated at CREATE
-- time, which `revoke ... from public` does not undo: name the roles explicitly
-- so the ACL is the same on a bare PostgreSQL as it is on Supabase.
revoke all on function public.submit_jastip_order(jsonb)
  from public, anon, authenticated;
grant execute on function public.submit_jastip_order(jsonb) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- Verify (expected: one 50% row and one 100% row per scheme)
--   select order_code, payment_scheme, total_amount, dp_amount, remaining_amount
--     from public.orders order by created_at desc limit 5;
-- ----------------------------------------------------------------------------
