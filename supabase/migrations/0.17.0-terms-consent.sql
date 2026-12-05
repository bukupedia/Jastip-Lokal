-- ============================================================================
--  0.17.0 — Jastip terms & rules, with checkout consent
--
--  Buyers get a readable set of rules (payment window, stock/event/price
--  contingencies, cancellation/refund, delivery) and must tick a consent box
--  before an order can be placed. The text lives on the trip_settings singleton
--  so the storefront already reads it with the rest of the settings, and the
--  admin edits it on the Setting tab.
--
--  Design notes
--  ------------
--  * Blank/null terms hide the consent block and checkout does not require it.
--    An admin who clears the text disables the gate; nothing else changes.
--  * The column is added with the default wording so an upgrade does not land
--    an empty consent block, then the default is dropped. A re-run cannot
--    resurrect terms an admin cleared on purpose.
--  * `submit_jastip_order()` records acceptance (`orders.terms_accepted_at`,
--    `orders.terms_version`) but does NOT require it. A client cached before
--    this release must still be able to check out; the storefront is what
--    enforces the checkbox. The columns are the audit trail, not the gate.
--  * Existing orders keep null consent columns. Nothing is backfilled: they
--    were placed before there was anything to accept.
--
--  Apply this BEFORE deploying the 0.17.0 frontend. The storefront and the
--  panel both walk back to older column lists when `terms_text` is absent, so
--  a frontend-first deploy degrades to "no terms" instead of breaking.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. trip_settings.terms_text — store-wide rules the buyer accepts
-- ----------------------------------------------------------------------------
alter table public.trip_settings
  add column if not exists terms_text text default $terms$Syarat & Ketentuan Jastip Lokal

Dengan menekan "Buat Pesanan", kamu menyatakan sudah membaca dan menyetujui aturan main berikut.

1. Pembayaran
- DP: bayar 50% saat pesanan dibuat. Sisa pelunasan dibayar setelah barang tiba atau saat admin meminta konfirmasi.
- Full Payment: bayar 100% saat pesanan dibuat, tidak ada sisa pembayaran.
- Pesanan yang belum dibayar sampai batas waktu yang tertera akan dibatalkan otomatis dan stoknya dilepas.

2. Stok, event, dan harga
- Jastip bergantung pada ketersediaan barang di kota, toko, event, atau lokasi tujuan.
- Jika barang habis, varian berubah, atau harga naik, admin akan menghubungi kamu. Kamu bisa menyetujui penyesuaian, mengganti barang, atau membatalkan pesanan sesuai kesepakatan.
- Harga yang tampil adalah perkiraan sampai admin membeli barang. Selisih harga akan dikonfirmasi sebelum dibayar.

3. Pembatalan dan pengembalian dana
- Pembatalan sebelum barang dibeli: dana dikembalikan sesuai kesepakatan, dikurangi biaya yang sudah timbul (misalnya biaya transfer).
- Setelah barang dibeli: pembatalan hanya bisa jika memungkinkan; barang yang sudah dibeli tidak selalu bisa dikembalikan.
- Pembatalan oleh admin karena barang tidak tersedia atau event batal: dana dikembalikan penuh.

4. Pengiriman
- Barang dikirim lewat kurir yang kamu pilih. Nomor resi dibagikan setelah paket dikirim.
- Keterlambatan, kehilangan, atau kerusakan selama pengiriman mengikuti ketentuan kurir. Admin akan membantu proses klaim.
- Periksa paket saat diterima dan laporkan masalah maksimal 1x24 jam setelah paket diterima.

5. Lain-lain
- Ketentuan ini dapat diperbarui admin. Versi yang berlaku adalah yang tampil saat kamu checkout.
- Dengan menyetujui ketentuan ini, kamu setuju dihubungi admin lewat WhatsApp untuk konfirmasi pesanan.$terms$;

alter table public.trip_settings
  drop constraint if exists trip_settings_terms_len_chk;
alter table public.trip_settings
  add constraint trip_settings_terms_len_chk
  check (terms_text is null or length(btrim(terms_text)) <= 5000);

comment on column public.trip_settings.terms_text is
  'Terms and rules shown at checkout. Blank/null hides the consent block and checkout does not require acceptance.';

-- The default was only a seed for the upgrade; a re-run keeps the admin's text.
alter table public.trip_settings alter column terms_text drop default;

-- ----------------------------------------------------------------------------
-- 2. orders consent evidence
-- ----------------------------------------------------------------------------
alter table public.orders add column if not exists terms_accepted_at timestamptz;
alter table public.orders add column if not exists terms_version text;

alter table public.orders drop constraint if exists orders_terms_version_len_chk;
alter table public.orders add constraint orders_terms_version_len_chk
  check (terms_version is null or length(btrim(terms_version)) <= 64);

comment on column public.orders.terms_accepted_at is
  'When the buyer accepted the store terms. Null for orders placed before 0.17.0 or without terms configured.';
comment on column public.orders.terms_version is
  'Opaque token for the terms wording accepted (see termsVersion() in js/config.js).';

-- ----------------------------------------------------------------------------
-- 3. submit_jastip_order() — record consent when the payload carries it
--    The body is identical to schema.sql; only the terms parsing and the two
--    inserted columns are new.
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

revoke all on function public.submit_jastip_order(jsonb) from public, anon, authenticated;
grant execute on function public.submit_jastip_order(jsonb) to anon, authenticated;

commit;

-- ============================================================================
--  Verification (run manually after applying):
--
--    -- the column and its seeded text are there:
--    select length(terms_text), left(terms_text, 40) from public.trip_settings where id = 1;
--
--    -- the default must be gone, so a re-run cannot resurrect cleared terms:
--    select column_default from information_schema.columns
--     where table_schema = 'public' and table_name = 'trip_settings'
--       and column_name = 'terms_text';   -- expect null
--
--    -- consent columns exist and are nullable:
--    select terms_accepted_at, terms_version from public.orders limit 1;
--
--    -- an order placed without terms_accepted keeps both null:
--    -- call submit_jastip_order() without the key, then inspect the row.
-- ============================================================================
