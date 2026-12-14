-- ============================================================================
--  0.26.0 — receipts (bukti/struk) for additional fees
--
--  A fee line may carry one optional receipt. The file itself lives in the
--  private `order-receipts` Storage bucket (see 0.26.1); this migration stores
--  only the metadata the panel and the buyer lookup need: the object path, MIME
--  type, byte size and a signed URL with its expiry.
--
--  Buyer access stays behind the same barrier as lookup_order(): the signed URL
--  is returned only after order_code + customer_wa match. No anon SELECT is
--  granted on the table, and no anon Storage policy is added.
--
--  The critical change is admin_set_order_fees(): 0.24.0 deleted every fee row
--  and reinserted it, which would orphan every receipt on the next label or
--  amount edit. The function now upserts by id, so an existing fee keeps its id
--  (and its receipt) across edits. A payload with no ids keeps the old
--  replace-all behaviour, so a cached 0.24 panel still works; it loses receipts
--  only when it actually changes a fee.
--
--  Requires 0.24.0. Safe to re-run.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- order_fee_receipts — one optional receipt per fee, written only by
-- admin_set_order_fee_receipt() (SECURITY DEFINER). Clients can read the
-- metadata as an embedded relation on an admin order select and nothing more.
-- ----------------------------------------------------------------------------
create table if not exists public.order_fee_receipts (
  id                    uuid        primary key default gen_random_uuid(),
  order_fee_id          uuid        not null unique
                          references public.order_fees (id) on delete cascade,
  object_path           text        not null unique,
  mime_type             text        not null,
  byte_size             integer     not null,
  signed_url            text        not null,
  signed_url_expires_at timestamptz not null,
  uploaded_by           uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint order_fee_receipts_mime_chk check (
    mime_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  constraint order_fee_receipts_size_chk check (byte_size between 1 and 5242880),
  constraint order_fee_receipts_path_chk check (
    length(object_path) between 1 and 512 and object_path like 'orders/%'),
  constraint order_fee_receipts_url_chk check (
    length(signed_url) between 8 and 4096 and signed_url ~ '^https://')
);

comment on table public.order_fee_receipts is
  'One optional receipt per additional fee. The file lives in the private order-receipts bucket; this row carries the path, MIME, size and a signed URL for the buyer. Written only by admin_set_order_fee_receipt().';

alter table public.order_fee_receipts enable row level security;

drop policy if exists order_fee_receipts_admin_read on public.order_fee_receipts;
create policy order_fee_receipts_admin_read
  on public.order_fee_receipts for select
  to authenticated
  using (public.is_admin());

revoke all on table public.order_fee_receipts from anon, authenticated;
grant select on table public.order_fee_receipts to authenticated;

-- The audit table gains one kind. Existing rows are untouched.
alter table public.order_edits drop constraint if exists order_edits_kind_chk;
alter table public.order_edits add constraint order_edits_kind_chk
  check (kind in ('DETAILS', 'SCHEME', 'ITEMS', 'FEES', 'RECEIPT'));

-- ----------------------------------------------------------------------------
-- admin_set_order_fees(order_id uuid, fees jsonb) — 0.26.0 id-preserving edit
--
--    p_fees: [{ "id": "<uuid>", "label": "Biaya parkir", "amount": 5000 }, …]
--            (id optional; max 20, amount 1..50 000 000)
--
--    An element with an id updates that row in place, so its receipt survives.
--    An element without an id inserts a new row. A row that is absent from the
--    payload is deleted (and its receipt cascades). An empty array clears every
--    charge.
--
--    The order row is locked first. Quota is never touched. Money follows the
--    order's state:
--      * PENDING_DP  -> recompute dp/remaining from the new total;
--      * DP_PAID …    -> keep the collected deposit, move only the balance, and
--                        refuse a total below the deposit (that is a refund).
--
--    Refused on an archived trip and on a final order. SHIPPED is allowed.
--    Every change writes one order_edits row of kind FEES.
--
--    Returns { changed, fees_amount, fees, total_amount, dp_amount,
--              remaining_amount }, where each fee carries its receipt metadata.
--    Error codes: 22023 VALIDATION_ERROR / TOTAL_BELOW_DEPOSIT / ORDER_FINAL /
--                 TRIP_ARCHIVED, P0002 ORDER_NOT_FOUND, 42501 FORBIDDEN,
--                 P0001 internal.
-- ----------------------------------------------------------------------------
create or replace function public.admin_set_order_fees(
  p_order_id uuid,
  p_fees     jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  c_max_fees   constant int    := 20;
  c_max_amount constant bigint := 50000000;

  v_actor        uuid := public.assert_admin();
  v_order        public.orders;
  v_elem         jsonb;
  v_label        text;
  v_amount       bigint;
  v_id           uuid;
  v_has_ids      boolean := false;
  v_seen         uuid[] := '{}';
  v_keep         uuid[] := '{}';
  v_existing     uuid[] := '{}';
  v_rows         jsonb := '[]'::jsonb;
  v_input_plain  jsonb := '[]'::jsonb;
  v_before_plain jsonb := '[]'::jsonb;
  v_before_fees  jsonb := '[]'::jsonb;
  v_after_rows   jsonb := '[]'::jsonb;
  v_after_audit  jsonb := '[]'::jsonb;
  v_after_fees   jsonb := '[]'::jsonb;
  v_before_sum   bigint := 0;
  v_items        bigint := 0;
  v_fees         bigint := 0;
  v_total        bigint := 0;
  v_dp           bigint := 0;
  v_rem          bigint := 0;
  v_changed      boolean := false;
  v_before       jsonb;
  v_after        jsonb;
begin
  if p_fees is null or jsonb_typeof(p_fees) <> 'array' then
    raise exception 'Data biaya tambahan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  if jsonb_array_length(p_fees) > c_max_fees then
    raise exception 'Maksimal % biaya tambahan per pesanan.', c_max_fees
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.status in ('COMPLETED', 'CANCELLED') then
    raise exception 'Pesanan yang sudah selesai atau dibatalkan tidak bisa diubah.'
      using errcode = '22023', hint = 'ORDER_FINAL';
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

  select coalesce(jsonb_agg(jsonb_build_object('label', f.label, 'amount', f.amount)
                            order by f.created_at, f.id), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'label', f.label, 'amount', f.amount)
                            order by f.created_at, f.id), '[]'::jsonb),
         coalesce(sum(f.amount), 0)::bigint,
         coalesce(array_agg(f.id), '{}'::uuid[])
    into v_before_plain, v_before_fees, v_before_sum, v_existing
    from public.order_fees f
   where f.order_id = p_order_id;

  -- Validate every element before writing anything.
  for v_elem in select value from jsonb_array_elements(p_fees) loop
    if jsonb_typeof(v_elem) <> 'object' then
      raise exception 'Format biaya tambahan tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    v_label := btrim(coalesce(v_elem ->> 'label', ''));
    if length(v_label) < 1 or length(v_label) > 60 then
      raise exception 'Keterangan biaya harus 1-60 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    if coalesce(v_elem ->> 'amount', '') !~ '^[0-9]{1,8}$' then
      raise exception 'Nominal biaya harus bilangan bulat Rupiah.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_amount := (v_elem ->> 'amount')::bigint;
    if v_amount < 1 or v_amount > c_max_amount then
      raise exception 'Nominal biaya harus antara 1 dan %.', c_max_amount
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    if jsonb_exists(v_elem, 'id') and nullif(btrim(v_elem ->> 'id'), '') is not null then
      begin
        v_id := (v_elem ->> 'id')::uuid;
      exception
        when invalid_text_representation then
          raise exception 'ID biaya tambahan tidak valid.'
            using errcode = '22023', hint = 'VALIDATION_ERROR';
      end;
      if v_id = any(v_seen) then
        raise exception 'Biaya tambahan duplikat dalam satu pesanan.'
          using errcode = '22023', hint = 'VALIDATION_ERROR';
      end if;
      if not (v_id = any(v_existing)) then
        raise exception 'Biaya tambahan tidak ditemukan pada pesanan ini.'
          using errcode = '22023', hint = 'VALIDATION_ERROR';
      end if;
      v_seen := array_append(v_seen, v_id);
      v_keep := array_append(v_keep, v_id);
      v_has_ids := true;
    else
      v_id := null;
    end if;

    v_rows := v_rows || jsonb_build_object('id', v_id, 'label', v_label, 'amount', v_amount);
    v_input_plain := v_input_plain || jsonb_build_object('label', v_label, 'amount', v_amount);
  end loop;

  -- No-op detection. With no ids, compare the label/amount sequence so an old
  -- client re-saving the same values does not replace rows (and wipe receipts).
  if not v_has_ids then
    v_changed := (v_input_plain <> v_before_plain);
  else
    v_changed := (
      jsonb_array_length(v_rows) <> jsonb_array_length(v_before_fees)
      or exists (
        select 1
          from jsonb_array_elements(v_rows) e
          left join public.order_fees f
            on f.id = (e ->> 'id')::uuid
           and f.order_id = p_order_id
         where e ->> 'id' is null
            or f.id is null
            or f.label <> (e ->> 'label')
            or f.amount <> (e ->> 'amount')::bigint
      )
    );
  end if;

  v_before := jsonb_build_object(
    'fees', v_before_fees,
    'fees_amount', v_before_sum,
    'total_amount', v_order.total_amount,
    'dp_amount', v_order.dp_amount,
    'remaining_amount', v_order.remaining_amount
  );

  if not v_changed then
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', f.id,
             'label', f.label,
             'amount', f.amount,
             'receipt', case when r.id is null then null else jsonb_build_object(
               'id', r.id,
               'object_path', r.object_path,
               'mime_type', r.mime_type,
               'byte_size', r.byte_size,
               'signed_url', r.signed_url,
               'signed_url_expires_at', r.signed_url_expires_at
             ) end
           ) order by f.created_at, f.id), '[]'::jsonb)
      into v_after_fees
      from public.order_fees f
      left join public.order_fee_receipts r on r.order_fee_id = f.id
     where f.order_id = p_order_id;

    return jsonb_build_object(
      'changed', false,
      'fees_amount', v_before_sum,
      'fees', v_after_fees,
      'total_amount', v_order.total_amount,
      'dp_amount', v_order.dp_amount,
      'remaining_amount', v_order.remaining_amount
    );
  end if;

  -- Delete rows the payload dropped, then update/insert in payload order. Rows
  -- kept by id are never deleted, so their receipts survive the edit.
  delete from public.order_fees f
   where f.order_id = p_order_id
     and not (f.id = any(v_keep));

  for v_elem in select value from jsonb_array_elements(v_rows) loop
    v_id := nullif(v_elem ->> 'id', '')::uuid;
    v_label := v_elem ->> 'label';
    v_amount := (v_elem ->> 'amount')::bigint;

    if v_id is null then
      insert into public.order_fees (order_id, label, amount)
      values (p_order_id, v_label, v_amount)
      returning id into v_id;
    else
      update public.order_fees
         set label = v_label,
             amount = v_amount
       where id = v_id
         and order_id = p_order_id;
    end if;

    v_after_rows := v_after_rows
      || jsonb_build_object('id', v_id, 'label', v_label, 'amount', v_amount);
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id,
           'label', x.label,
           'amount', x.amount,
           'receipt', case when r.id is null then null else jsonb_build_object(
             'id', r.id,
             'object_path', r.object_path,
             'mime_type', r.mime_type,
             'byte_size', r.byte_size,
             'signed_url', r.signed_url,
             'signed_url_expires_at', r.signed_url_expires_at
           ) end
         ) order by x.ord), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'label', x.label, 'amount', x.amount
         ) order by x.ord), '[]'::jsonb)
    into v_after_fees, v_after_audit
    from (
      select (e ->> 'id')::uuid as id,
             e ->> 'label' as label,
             (e ->> 'amount')::bigint as amount,
             ord
        from jsonb_array_elements(v_after_rows) with ordinality as t(e, ord)
    ) x
    left join public.order_fee_receipts r on r.order_fee_id = x.id;

  select t.items_total, t.fees_total, t.total
    into v_items, v_fees, v_total
    from public.order_totals(p_order_id) t;

  if v_total <= 0 then
    raise exception 'Total pesanan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if v_order.status = 'PENDING_DP' then
    select a.dp_amount, a.remaining_amount into v_dp, v_rem
      from public.order_amounts(v_total, v_order.payment_scheme) a;
  else
    -- The first payment is history: keep the deposit, move only the balance.
    v_dp := v_order.dp_amount;
    v_rem := v_total - v_dp;
    if v_rem < 0 then
      raise exception 'Total baru (%) lebih kecil dari DP yang sudah dibayar (%).',
                      v_total, v_order.dp_amount
        using errcode = '22023', hint = 'TOTAL_BELOW_DEPOSIT';
    end if;
  end if;

  update public.orders
     set total_amount     = v_total,
         dp_amount        = v_dp,
         remaining_amount = v_rem
   where id = p_order_id;

  v_after := jsonb_build_object(
    'fees', v_after_audit,
    'fees_amount', v_fees,
    'total_amount', v_total,
    'dp_amount', v_dp,
    'remaining_amount', v_rem
  );

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (p_order_id, v_actor, 'FEES', v_before, v_after);

  return jsonb_build_object(
    'changed', true,
    'fees_amount', v_fees,
    'fees', v_after_fees,
    'total_amount', v_total,
    'dp_amount', v_dp,
    'remaining_amount', v_rem
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_set_order_fees failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menyimpan biaya tambahan. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_set_order_fees(uuid, jsonb) is
  'Replaces an order''s labelled additional fees by id (preserving receipts), keeping the amount invariant and recording an order_edits row. Admins only.';

revoke all on function public.admin_set_order_fees(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_order_fees(uuid, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- admin_set_order_fee_receipt(...) — attach or replace one fee's receipt
--
--    The file is uploaded by the admin panel first (private bucket). This RPC
--    validates the metadata and stores the buyer-facing signed URL. It allows a
--    final order on purpose: a receipt is documentation, not a money change.
--    Archived trips are refused like every other edit.
--
--    Returns { changed, receipt }.
--    Error codes: 22023 VALIDATION_ERROR / TRIP_ARCHIVED, P0002 ORDER_NOT_FOUND
--                 / FEE_NOT_FOUND, 42501 FORBIDDEN, P0001 internal.
-- ----------------------------------------------------------------------------
create or replace function public.admin_set_order_fee_receipt(
  p_order_id             uuid,
  p_fee_id               uuid,
  p_object_path          text,
  p_mime_type            text,
  p_byte_size            integer,
  p_signed_url           text,
  p_signed_url_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor          uuid := public.assert_admin();
  v_order          public.orders;
  v_receipt        public.order_fee_receipts;
  v_path           text;
  v_mime           text;
  v_url            text;
  v_before         jsonb;
  v_after          jsonb;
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

  if not exists (
    select 1 from public.order_fees f
     where f.id = p_fee_id
       and f.order_id = p_order_id
  ) then
    raise exception 'Biaya tambahan tidak ditemukan pada pesanan ini.'
      using errcode = 'P0002', hint = 'FEE_NOT_FOUND';
  end if;

  v_path := btrim(coalesce(p_object_path, ''));
  if length(v_path) < 1
     or length(v_path) > 512
     or v_path not like 'orders/' || p_order_id::text || '/' || p_fee_id::text || '/%' then
    raise exception 'Lokasi berkas bukti tidak valid.'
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

  v_after := jsonb_build_object(
    'object_path', v_path,
    'mime_type', v_mime,
    'byte_size', p_byte_size,
    'signed_url', v_url,
    'signed_url_expires_at', p_signed_url_expires_at
  );

  select * into v_receipt
    from public.order_fee_receipts r
   where r.order_fee_id = p_fee_id;

  if found then
    v_before := jsonb_build_object(
      'object_path', v_receipt.object_path,
      'mime_type', v_receipt.mime_type,
      'byte_size', v_receipt.byte_size,
      'signed_url', v_receipt.signed_url,
      'signed_url_expires_at', v_receipt.signed_url_expires_at
    );
    if v_before = v_after then
      return jsonb_build_object(
        'changed', false,
        'receipt', jsonb_build_object(
          'id', v_receipt.id,
          'order_fee_id', v_receipt.order_fee_id,
          'object_path', v_receipt.object_path,
          'mime_type', v_receipt.mime_type,
          'byte_size', v_receipt.byte_size,
          'signed_url', v_receipt.signed_url,
          'signed_url_expires_at', v_receipt.signed_url_expires_at
        )
      );
    end if;
  else
    v_before := null;
  end if;

  insert into public.order_fee_receipts (
    order_fee_id, object_path, mime_type, byte_size,
    signed_url, signed_url_expires_at, uploaded_by
  )
  values (
    p_fee_id, v_path, v_mime, p_byte_size,
    v_url, p_signed_url_expires_at, v_actor
  )
  on conflict (order_fee_id) do update
    set object_path           = excluded.object_path,
        mime_type             = excluded.mime_type,
        byte_size             = excluded.byte_size,
        signed_url            = excluded.signed_url,
        signed_url_expires_at = excluded.signed_url_expires_at,
        uploaded_by           = excluded.uploaded_by,
        updated_at            = now();

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (
    p_order_id,
    v_actor,
    'RECEIPT',
    jsonb_build_object('receipt', v_before),
    jsonb_build_object('receipt', v_after)
  );

  select * into v_receipt
    from public.order_fee_receipts r
   where r.order_fee_id = p_fee_id;

  return jsonb_build_object(
    'changed', true,
    'receipt', jsonb_build_object(
      'id', v_receipt.id,
      'order_fee_id', v_receipt.order_fee_id,
      'object_path', v_receipt.object_path,
      'mime_type', v_receipt.mime_type,
      'byte_size', v_receipt.byte_size,
      'signed_url', v_receipt.signed_url,
      'signed_url_expires_at', v_receipt.signed_url_expires_at
    )
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_set_order_fee_receipt failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menyimpan bukti biaya. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_set_order_fee_receipt(uuid, uuid, text, text, integer, text, timestamptz) is
  'Attaches or replaces one additional fee''s receipt metadata and signed URL, recording an order_edits RECEIPT row. Admins only.';

revoke all on function public.admin_set_order_fee_receipt(uuid, uuid, text, text, integer, text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_order_fee_receipt(uuid, uuid, text, text, integer, text, timestamptz)
  to authenticated;

-- ----------------------------------------------------------------------------
-- admin_clear_order_fee_receipt(order_id uuid, fee_id uuid)
--
--    Removes the metadata row and returns the object path so the panel can
--    delete the file from Storage. A no-op when the fee has no receipt.
--
--    Returns { changed, object_path }.
-- ----------------------------------------------------------------------------
create or replace function public.admin_clear_order_fee_receipt(
  p_order_id uuid,
  p_fee_id   uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor   uuid := public.assert_admin();
  v_order   public.orders;
  v_receipt public.order_fee_receipts;
  v_before  jsonb;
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

  if not exists (
    select 1 from public.order_fees f
     where f.id = p_fee_id
       and f.order_id = p_order_id
  ) then
    raise exception 'Biaya tambahan tidak ditemukan pada pesanan ini.'
      using errcode = 'P0002', hint = 'FEE_NOT_FOUND';
  end if;

  select * into v_receipt
    from public.order_fee_receipts r
   where r.order_fee_id = p_fee_id;

  if not found then
    return jsonb_build_object('changed', false);
  end if;

  v_before := jsonb_build_object(
    'object_path', v_receipt.object_path,
    'mime_type', v_receipt.mime_type,
    'byte_size', v_receipt.byte_size,
    'signed_url', v_receipt.signed_url,
    'signed_url_expires_at', v_receipt.signed_url_expires_at
  );

  delete from public.order_fee_receipts where order_fee_id = p_fee_id;

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (
    p_order_id,
    v_actor,
    'RECEIPT',
    jsonb_build_object('receipt', v_before),
    jsonb_build_object('receipt', null)
  );

  return jsonb_build_object(
    'changed', true,
    'object_path', v_receipt.object_path
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_clear_order_fee_receipt failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menghapus bukti biaya. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_clear_order_fee_receipt(uuid, uuid) is
  'Removes one additional fee''s receipt metadata, returning the object path for Storage cleanup. Admins only.';

revoke all on function public.admin_clear_order_fee_receipt(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_clear_order_fee_receipt(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- lookup_order() — add each fee's receipt to the buyer payload
--
--    The signed URL is returned only after the order code and WhatsApp number
--    match. Still no customer_name, shipping_address or customer_wa. An expired
--    link is returned as url = null with expired = true so the page can say so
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
  'Customer order status by order_code + WhatsApp number. Returns status, amounts, item names/prices, additional fees with their optional receipt links, the admin contact and the trip display timezone only — never customer PII — or null when nothing matches. Callable by anon.';

revoke all on function public.lookup_order(text, text) from public, anon, authenticated;
grant execute on function public.lookup_order(text, text) to anon, authenticated;
