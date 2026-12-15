-- ============================================================================
--  0.27.0 — purchase receipts (bukti/struk belanja) on Barang Dibeli
--
--  An order may carry up to 10 purchase receipts. The files live in the
--  private `order-receipts` Storage bucket (0.26.1) under
--  `orders/<order_id>/purchases/<uuid>.<ext>`; this migration stores only the
--  metadata the panel and the buyer lookup need.
--
--  Buyer access stays behind the same barrier as lookup_order(): a receipt is
--  returned only after order_code + customer_wa match, and only while its
--  signed URL is live. No anon SELECT is granted on the table, and no anon
--  Storage policy is added.
--
--  Receipts are documentation, not money, so they are optional and never move
--  stock. Adding one is allowed on any non-cancelled order (including a
--  finished one); the panel only offers the button from Barang Dibeli onward.
--
--  Requires 0.26.0/0.26.1. Safe to re-run.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- order_purchase_receipts — many optional receipts per order, written only by
-- the admin RPCs below (SECURITY DEFINER). Clients can read the metadata as an
-- admin-only select and nothing more.
-- ----------------------------------------------------------------------------
create table if not exists public.order_purchase_receipts (
  id                    uuid        primary key default gen_random_uuid(),
  order_id              uuid        not null
                          references public.orders (id) on delete cascade,
  object_path           text        not null unique,
  mime_type             text        not null,
  byte_size             integer     not null,
  signed_url            text        not null,
  signed_url_expires_at timestamptz not null,
  uploaded_by           uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint order_purchase_receipts_mime_chk check (
    mime_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  constraint order_purchase_receipts_size_chk check (byte_size between 1 and 5242880),
  constraint order_purchase_receipts_path_chk check (
    length(object_path) between 1 and 512 and object_path like 'orders/%'),
  constraint order_purchase_receipts_url_chk check (
    length(signed_url) between 8 and 4096 and signed_url ~ '^https://')
);

create index if not exists order_purchase_receipts_order_idx
  on public.order_purchase_receipts (order_id, created_at);

comment on table public.order_purchase_receipts is
  'Optional purchase receipts (bukti/struk belanja) for an order, up to 10. Files live in the private order-receipts bucket; rows carry the path, MIME, size and a buyer signed URL. Written only by admin_add_order_purchase_receipt()/admin_clear_order_purchase_receipt().';

alter table public.order_purchase_receipts enable row level security;

drop policy if exists order_purchase_receipts_admin_read on public.order_purchase_receipts;
create policy order_purchase_receipts_admin_read
  on public.order_purchase_receipts for select
  to authenticated
  using (public.is_admin());

revoke all on table public.order_purchase_receipts from anon, authenticated;
grant select on table public.order_purchase_receipts to authenticated;

-- The audit table gains one kind. Existing rows are untouched.
alter table public.order_edits drop constraint if exists order_edits_kind_chk;
alter table public.order_edits add constraint order_edits_kind_chk
  check (kind in ('DETAILS', 'SCHEME', 'ITEMS', 'FEES', 'RECEIPT', 'PURCHASE_RECEIPT'));

-- ----------------------------------------------------------------------------
-- admin_add_order_purchase_receipt(...) — attach one purchase receipt
--
--    The file is uploaded by the admin panel first (private bucket). This RPC
--    validates the metadata and stores the buyer-facing signed URL.
--
--    Returns { changed, receipt, count }.
--    Error codes: 22023 VALIDATION_ERROR / ORDER_CANCELLED / RECEIPT_LIMIT_REACHED
--                 / TRIP_ARCHIVED, P0002 ORDER_NOT_FOUND, 42501 FORBIDDEN,
--                 P0001 internal.
-- ----------------------------------------------------------------------------
create or replace function public.admin_add_order_purchase_receipt(
  p_order_id              uuid,
  p_object_path           text,
  p_mime_type             text,
  p_byte_size             integer,
  p_signed_url            text,
  p_signed_url_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  c_max_receipts constant int := 10;

  v_actor    uuid := public.assert_admin();
  v_order    public.orders;
  v_path     text;
  v_mime     text;
  v_url      text;
  v_count    int;
  v_receipt  public.order_purchase_receipts;
  v_after    jsonb;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.status = 'CANCELLED' then
    raise exception 'Pesanan yang dibatalkan tidak bisa diberi bukti belanja.'
      using errcode = '22023', hint = 'ORDER_CANCELLED';
  end if;

  if v_order.trip_id is not null
     and exists (
       select 1 from public.trips t
        where t.id = v_order.trip_id
          and t.archived_at is not null
     ) then
    raise exception 'Pesanan dari trip yang sudah diarsipkan tidak bisa diubah.'
      using errcode = '22023', hint = 'TRIP_ARCHIVED';
  end if;

  v_path := btrim(coalesce(p_object_path, ''));
  if length(v_path) < 1
     or length(v_path) > 512
     or v_path not like 'orders/' || p_order_id::text || '/purchases/%' then
    raise exception 'Lokasi berkas bukti belanja tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_mime := lower(btrim(coalesce(p_mime_type, '')));
  if v_mime not in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') then
    raise exception 'Tipe berkas bukti harus JPEG, PNG, WebP, atau PDF.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if p_byte_size is null or p_byte_size < 1 or p_byte_size > 5242880 then
    raise exception 'Ukuran berkas bukti maksimal 5 MB.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_url := btrim(coalesce(p_signed_url, ''));
  if length(v_url) < 8 or length(v_url) > 4096 or v_url !~ '^https://' then
    raise exception 'Link bukti tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if p_signed_url_expires_at is null or p_signed_url_expires_at <= now() then
    raise exception 'Masa berlaku link bukti tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  select count(*) into v_count
    from public.order_purchase_receipts r
   where r.order_id = p_order_id;

  if v_count >= c_max_receipts then
    raise exception 'Maksimal % bukti belanja per pesanan.', c_max_receipts
      using errcode = '22023', hint = 'RECEIPT_LIMIT_REACHED';
  end if;

  insert into public.order_purchase_receipts (
    order_id, object_path, mime_type, byte_size,
    signed_url, signed_url_expires_at, uploaded_by
  )
  values (
    p_order_id, v_path, v_mime, p_byte_size,
    v_url, p_signed_url_expires_at, v_actor
  )
  returning * into v_receipt;

  v_after := jsonb_build_object(
    'receipt', jsonb_build_object(
      'id', v_receipt.id,
      'object_path', v_receipt.object_path,
      'mime_type', v_receipt.mime_type,
      'byte_size', v_receipt.byte_size,
      'signed_url', v_receipt.signed_url,
      'signed_url_expires_at', v_receipt.signed_url_expires_at
    )
  );

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (p_order_id, v_actor, 'PURCHASE_RECEIPT', jsonb_build_object('receipt', null), v_after);

  return jsonb_build_object(
    'changed', true,
    'count', v_count + 1,
    'receipt', v_after -> 'receipt'
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_add_order_purchase_receipt failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menyimpan bukti belanja. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_add_order_purchase_receipt(uuid, text, text, integer, text, timestamptz) is
  'Attaches one optional purchase receipt (max 10 per order) and records an order_edits PURCHASE_RECEIPT row. Admins only.';

revoke all on function public.admin_add_order_purchase_receipt(uuid, text, text, integer, text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_add_order_purchase_receipt(uuid, text, text, integer, text, timestamptz)
  to authenticated;

-- ----------------------------------------------------------------------------
-- admin_refresh_order_purchase_receipt(...) — re-sign an existing receipt
--
--    Updates only the signed URL and its expiry; the object and metadata stay.
--
--    Returns { changed, receipt }.
--    Error codes: 22023 VALIDATION_ERROR / TRIP_ARCHIVED, P0002 ORDER_NOT_FOUND
--                 / RECEIPT_NOT_FOUND, 42501 FORBIDDEN, P0001 internal.
-- ----------------------------------------------------------------------------
create or replace function public.admin_refresh_order_purchase_receipt(
  p_order_id              uuid,
  p_receipt_id            uuid,
  p_signed_url            text,
  p_signed_url_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor   uuid := public.assert_admin();
  v_order   public.orders;
  v_receipt public.order_purchase_receipts;
  v_url     text;
  v_before  jsonb;
  v_after   jsonb;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.trip_id is not null
     and exists (
       select 1 from public.trips t
        where t.id = v_order.trip_id
          and t.archived_at is not null
     ) then
    raise exception 'Pesanan dari trip yang sudah diarsipkan tidak bisa diubah.'
      using errcode = '22023', hint = 'TRIP_ARCHIVED';
  end if;

  select * into v_receipt
    from public.order_purchase_receipts r
   where r.id = p_receipt_id
     and r.order_id = p_order_id;

  if not found then
    raise exception 'Bukti belanja tidak ditemukan pada pesanan ini.'
      using errcode = 'P0002', hint = 'RECEIPT_NOT_FOUND';
  end if;

  v_url := btrim(coalesce(p_signed_url, ''));
  if length(v_url) < 8 or length(v_url) > 4096 or v_url !~ '^https://' then
    raise exception 'Link bukti tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if p_signed_url_expires_at is null or p_signed_url_expires_at <= now() then
    raise exception 'Masa berlaku link bukti tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_before := jsonb_build_object(
    'signed_url', v_receipt.signed_url,
    'signed_url_expires_at', v_receipt.signed_url_expires_at
  );

  update public.order_purchase_receipts
     set signed_url = v_url,
         signed_url_expires_at = p_signed_url_expires_at,
         updated_at = now()
   where id = p_receipt_id;

  v_after := jsonb_build_object(
    'signed_url', v_url,
    'signed_url_expires_at', p_signed_url_expires_at
  );

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (p_order_id, v_actor, 'PURCHASE_RECEIPT', v_before, v_after);

  return jsonb_build_object(
    'changed', true,
    'receipt', jsonb_build_object(
      'id', v_receipt.id,
      'object_path', v_receipt.object_path,
      'mime_type', v_receipt.mime_type,
      'byte_size', v_receipt.byte_size,
      'signed_url', v_url,
      'signed_url_expires_at', p_signed_url_expires_at
    )
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_refresh_order_purchase_receipt failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal memperbarui link bukti belanja. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_refresh_order_purchase_receipt(uuid, uuid, text, timestamptz) is
  'Re-signs one purchase receipt''s buyer URL without touching the object or metadata. Admins only.';

revoke all on function public.admin_refresh_order_purchase_receipt(uuid, uuid, text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_refresh_order_purchase_receipt(uuid, uuid, text, timestamptz)
  to authenticated;

-- ----------------------------------------------------------------------------
-- admin_clear_order_purchase_receipt(order_id uuid, receipt_id uuid)
--
--    Removes the metadata row and returns the object path so the panel can
--    delete the file from Storage.
--
--    Returns { changed, object_path }.
-- ----------------------------------------------------------------------------
create or replace function public.admin_clear_order_purchase_receipt(
  p_order_id   uuid,
  p_receipt_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor   uuid := public.assert_admin();
  v_order   public.orders;
  v_receipt public.order_purchase_receipts;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.trip_id is not null
     and exists (
       select 1 from public.trips t
        where t.id = v_order.trip_id
          and t.archived_at is not null
     ) then
    raise exception 'Pesanan dari trip yang sudah diarsipkan tidak bisa diubah.'
      using errcode = '22023', hint = 'TRIP_ARCHIVED';
  end if;

  select * into v_receipt
    from public.order_purchase_receipts r
   where r.id = p_receipt_id
     and r.order_id = p_order_id;

  if not found then
    return jsonb_build_object('changed', false, 'object_path', null);
  end if;

  delete from public.order_purchase_receipts where id = p_receipt_id;

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (
    p_order_id,
    v_actor,
    'PURCHASE_RECEIPT',
    jsonb_build_object(
      'receipt', jsonb_build_object(
        'object_path', v_receipt.object_path,
        'mime_type', v_receipt.mime_type,
        'byte_size', v_receipt.byte_size
      )
    ),
    jsonb_build_object('receipt', null)
  );

  return jsonb_build_object('changed', true, 'object_path', v_receipt.object_path);
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_clear_order_purchase_receipt failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menghapus bukti belanja. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_clear_order_purchase_receipt(uuid, uuid) is
  'Removes one purchase receipt metadata row, returning the object path for Storage cleanup. Admins only.';

revoke all on function public.admin_clear_order_purchase_receipt(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_clear_order_purchase_receipt(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- lookup_order() — add the order's purchase receipts to the buyer payload
--
--    Still no customer_name, shipping_address or customer_wa. An expired link
--    is returned as url = null with expired = true so the page can say so
--    instead of showing a broken link.
-- ----------------------------------------------------------------------------
create or replace function public.lookup_order(p_code text, p_wa text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_code  text;
  v_wa    text;
  v_order public.orders;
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

  return jsonb_build_object(
    'order_code',       v_order.order_code,
    'status',           v_order.status,
    'payment_scheme',   v_order.payment_scheme,
    'total_amount',     v_order.total_amount,
    'dp_amount',        v_order.dp_amount,
    'remaining_amount', v_order.remaining_amount,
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
    -- Display zone for the timestamps above. to_jsonb() tolerates a project
    -- that has not added the column yet; the page then falls back to WIB.
    'admin_timezone', (
      select to_jsonb(ts) ->> 'admin_timezone'
        from public.trip_settings ts where ts.id = 1
    )
  );
end;
$fn$;

comment on function public.lookup_order(text, text) is
  'Customer order status by order_code + WhatsApp number. Returns status, amounts, item names/prices, additional fees and purchase receipts with their optional live links, the admin contact and the trip display timezone only — never customer PII — or null when nothing matches. Callable by anon.';

revoke all on function public.lookup_order(text, text) from public, anon, authenticated;
grant execute on function public.lookup_order(text, text) to anon, authenticated;
