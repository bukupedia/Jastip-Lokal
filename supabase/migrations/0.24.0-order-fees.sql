-- ============================================================================
--  0.24.0 — additional fees (Biaya Tambahan) on an order
--
--  An order total is items + jastip fees + labelled additional charges
--  (parkir, packing, …). The charges are rows, not a column, so the invoice,
--  the panel and lookup_order all derive the same number:
--
--    total_amount = Σ qty*(price+fee)  +  Σ order_fees.amount
--
--  `admin_set_order_fees()` replaces the whole set atomically, moves no stock,
--  and follows the same money rules as the item edit: PENDING_DP recomputes the
--  split, DP_PAID onwards freezes the collected deposit and moves only the
--  balance, and a total below the deposit is refused. Final orders and archived
--  trips are locked; SHIPPED is allowed because fees do not move stock.
--
--  `admin_update_order_items()` is replaced because its old total summed only
--  order_items: the next item edit would have silently dropped every fee.
--
--  Requires 0.23.0. Safe to re-run.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- order_fees — append-only labelled charges, written only by
-- admin_set_order_fees() (SECURITY DEFINER). Clients can read them as an
-- embedded relation on an admin order select and nothing more.
-- ----------------------------------------------------------------------------
create table if not exists public.order_fees (
  id         uuid        primary key default gen_random_uuid(),
  order_id   uuid        not null references public.orders (id) on delete cascade,
  label      text        not null,
  amount     bigint      not null,
  created_at timestamptz not null default now(),
  constraint order_fees_label_chk  check (length(btrim(label)) between 1 and 60),
  constraint order_fees_amount_chk check (amount > 0 and amount <= 50000000)
);

create index if not exists order_fees_order_idx on public.order_fees (order_id, created_at);

alter table public.order_fees enable row level security;

drop policy if exists order_fees_admin_read on public.order_fees;
create policy order_fees_admin_read
  on public.order_fees for select
  to authenticated
  using (public.is_admin());

revoke all on table public.order_fees from anon, authenticated;
grant select on table public.order_fees to authenticated;

comment on table public.order_fees is
  'Labelled additional charges on an order (parkir, packing, …). Included in orders.total_amount. Written only by admin_set_order_fees().';

-- The audit table gains one kind. Existing rows are untouched.
alter table public.order_edits drop constraint if exists order_edits_kind_chk;
alter table public.order_edits add constraint order_edits_kind_chk
  check (kind in ('DETAILS', 'SCHEME', 'ITEMS', 'FEES'));

-- ----------------------------------------------------------------------------
-- order_totals — one definition of the bill. Both money-editing RPCs call it,
-- so an item edit and a fee edit cannot disagree about what the total is.
-- Internal: revoked from every client role.
-- ----------------------------------------------------------------------------
create or replace function public.order_totals(p_order_id uuid)
returns table (items_total bigint, fees_total bigint, total bigint)
language sql
stable
security definer
set search_path = ''
as $fn$
  with items as (
    select coalesce(sum(oi.quantity * (oi.price_at_purchase + oi.fee_at_purchase)), 0)::bigint as amount
      from public.order_items oi
     where oi.order_id = p_order_id
  ), fees as (
    select coalesce(sum(f.amount), 0)::bigint as amount
      from public.order_fees f
     where f.order_id = p_order_id
  )
  select i.amount, f.amount, (i.amount + f.amount)::bigint
    from items i, fees f;
$fn$;

comment on function public.order_totals(uuid) is
  'Item total + additional fees + grand total for one order. Internal.';

revoke all on function public.order_totals(uuid) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- admin_set_order_fees(order_id uuid, fees jsonb)
--
--    Replaces an order's additional charges with:
--      [{ "label": "Biaya parkir", "amount": 5000 }, …]   (max 20, amount 1..50 000 000)
--
--    An empty array clears every charge. The order row is locked first, so a
--    fee edit serialises with an item or scheme edit. Quota is never touched.
--
--    Money follows the order's state:
--      * PENDING_DP  -> recompute dp/remaining from the new total;
--      * DP_PAID …    -> keep the collected deposit, move only the balance, and
--                        refuse a total below the deposit (that is a refund).
--
--    Refused on an archived trip and on a final order. SHIPPED is allowed.
--    Every change writes one order_edits row of kind FEES.
--
--    Returns { changed, fees_amount, fees, total_amount, dp_amount, remaining_amount }.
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

  v_actor       uuid := public.assert_admin();
  v_order       public.orders;
  v_elem        jsonb;
  v_label       text;
  v_amount      bigint;
  v_rows        jsonb := '[]'::jsonb;
  v_before_fees jsonb := '[]'::jsonb;
  v_after_fees  jsonb := '[]'::jsonb;
  v_before_sum  bigint := 0;
  v_items       bigint := 0;
  v_fees        bigint := 0;
  v_total       bigint := 0;
  v_dp          bigint := 0;
  v_rem         bigint := 0;
  v_before      jsonb;
  v_after       jsonb;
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

    v_rows := v_rows || jsonb_build_object('label', v_label, 'amount', v_amount);
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object('label', f.label, 'amount', f.amount)
                            order by f.created_at, f.id), '[]'::jsonb),
         coalesce(sum(f.amount), 0)::bigint
    into v_before_fees, v_before_sum
    from public.order_fees f
   where f.order_id = p_order_id;

  v_before := jsonb_build_object(
    'fees', v_before_fees,
    'fees_amount', v_before_sum,
    'total_amount', v_order.total_amount,
    'dp_amount', v_order.dp_amount,
    'remaining_amount', v_order.remaining_amount
  );

  if v_before_fees = v_rows then
    return jsonb_build_object(
      'changed', false,
      'fees_amount', v_before_sum,
      'fees', v_before_fees,
      'total_amount', v_order.total_amount,
      'dp_amount', v_order.dp_amount,
      'remaining_amount', v_order.remaining_amount
    );
  end if;

  delete from public.order_fees where order_id = p_order_id;

  for v_elem in select value from jsonb_array_elements(v_rows) loop
    insert into public.order_fees (order_id, label, amount)
    values (p_order_id, v_elem ->> 'label', (v_elem ->> 'amount')::bigint);
  end loop;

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

  select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'label', f.label, 'amount', f.amount)
                            order by f.created_at, f.id), '[]'::jsonb)
    into v_after_fees
    from public.order_fees f
   where f.order_id = p_order_id;

  v_after := jsonb_build_object(
    'fees', v_after_fees,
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
  'Replaces an order''s labelled additional fees, keeping the amount invariant and recording an order_edits row. Admins only.';

revoke all on function public.admin_set_order_fees(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_order_fees(uuid, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- admin_update_order_items — replaced so the total includes order_fees.
-- Everything else (quota delta, snapshots, locks) is unchanged from 0.23.3.
-- ----------------------------------------------------------------------------
create or replace function public.admin_update_order_items(
  p_order_id uuid,
  p_items    jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  c_max_items constant int := 50;
  c_max_qty   constant int := 999;

  v_actor        uuid := public.assert_admin();
  v_order        public.orders;
  v_elem         jsonb;
  v_pid          uuid;
  v_qty          int;
  v_notes        text;
  v_seen         uuid[] := '{}';
  v_new          jsonb := '{}'::jsonb;
  v_old          jsonb := '{}'::jsonb;
  v_before_items jsonb := '[]'::jsonb;
  v_after_items  jsonb := '[]'::jsonb;
  v_before       jsonb;
  v_after        jsonb;
  v_key          text;
  v_old_qty      int;
  v_new_qty      int;
  v_delta        int;
  v_prod         record;
  v_avail        int;
  v_price        bigint;
  v_fee          bigint;
  v_before_fees  bigint := 0;
  v_fees_total   bigint := 0;
  v_total        bigint := 0;
  v_dp           bigint := 0;
  v_rem          bigint := 0;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 then
    raise exception 'Pesanan harus berisi minimal 1 produk.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  if jsonb_array_length(p_items) > c_max_items then
    raise exception 'Maksimal % produk per pesanan.', c_max_items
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
  elsif v_order.status = 'SHIPPED' then
    raise exception 'Pesanan yang sudah dikirim tidak bisa diubah produknya.'
      using errcode = '22023', hint = 'ORDER_LOCKED';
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

  -- ---- validate every element before building the map ----------------------
  for v_elem in select value from jsonb_array_elements(p_items) loop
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

  -- ---- snapshot the old lines and the audit "before" -----------------------
  select coalesce(jsonb_object_agg(
           s.product_id::text,
           jsonb_build_object('quantity', s.quantity, 'price', s.price,
                              'fee', s.fee, 'notes', s.notes)
         ), '{}'::jsonb)
    into v_old
    from (
      select product_id,
             sum(quantity)::int as quantity,
             max(price_at_purchase) as price,
             max(fee_at_purchase) as fee,
             max(notes) as notes
        from public.order_items
       where order_id = p_order_id
       group by product_id
    ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id', oi.product_id,
           'quantity', oi.quantity,
           'notes', oi.notes,
           'price_at_purchase', oi.price_at_purchase,
           'fee_at_purchase', oi.fee_at_purchase
         ) order by oi.product_id), '[]'::jsonb)
    into v_before_items
    from public.order_items oi
   where oi.order_id = p_order_id;

  select coalesce(sum(f.amount), 0)::bigint into v_before_fees
    from public.order_fees f
   where f.order_id = p_order_id;

  v_before := jsonb_build_object(
    'items', v_before_items,
    'fees_amount', v_before_fees,
    'total_amount', v_order.total_amount,
    'dp_amount', v_order.dp_amount,
    'remaining_amount', v_order.remaining_amount
  );

  select jsonb_object_agg(
           lower(e.value ->> 'product_id'),
           jsonb_build_object(
             'quantity', (e.value ->> 'quantity')::int,
             'notes', nullif(btrim(coalesce(e.value ->> 'notes', '')), ''),
             'has_notes', (e.value ? 'notes')
           )
         )
    into v_new
    from jsonb_array_elements(p_items) e;

  -- ---- move quota by the delta, ascending product_id -----------------------
  for v_key in
    select k from (
      select jsonb_object_keys(v_old) as k
      union
      select jsonb_object_keys(v_new) as k
    ) keys
    order by k
  loop
    v_pid := v_key::uuid;
    v_old_qty := coalesce((v_old -> v_key ->> 'quantity')::int, 0);
    v_new_qty := coalesce((v_new -> v_key ->> 'quantity')::int, 0);
    v_delta := v_new_qty - v_old_qty;
    if v_delta = 0 then
      continue;
    end if;

    if v_delta > 0 then
      select p.name, p.price, p.jastip_fee, p.archived_at, p.trip_id
        into v_prod
        from public.products p
       where p.id = v_pid;
      if not found then
        raise exception 'Salah satu produk tidak ditemukan atau sudah dihapus.'
          using errcode = 'P0002', hint = 'PRODUCT_NOT_FOUND';
      end if;

      -- A product already on the order may be archived; a newly added one may
      -- not, and must belong to the order's trip when both are tagged.
      if v_old_qty = 0 then
        if v_prod.archived_at is not null then
          raise exception 'Produk "%" sudah diarsipkan dan tidak bisa ditambahkan.', v_prod.name
            using errcode = 'P0002', hint = 'PRODUCT_NOT_FOUND';
        end if;
        if v_order.trip_id is not null
           and v_prod.trip_id is not null
           and v_prod.trip_id <> v_order.trip_id then
          raise exception 'Produk "%" bukan bagian dari trip pesanan ini.', v_prod.name
            using errcode = '22023', hint = 'PRODUCT_OTHER_TRIP';
        end if;
      end if;

      update public.products p
         set quota_available = p.quota_available - v_delta
       where p.id = v_pid
         and p.quota_available >= v_delta;
      if not found then
        select p.quota_available into v_avail from public.products p where p.id = v_pid;
        raise exception 'Stok "%" tidak mencukupi (tersisa %).', v_prod.name, coalesce(v_avail, 0)
          using errcode = 'P0003', hint = 'OUT_OF_STOCK';
      end if;
    else
      update public.products p
         set quota_available = p.quota_available + (-v_delta)
       where p.id = v_pid;
    end if;
  end loop;

  -- ---- replace the lines, keeping the old unit snapshots -------------------
  delete from public.order_items where order_id = p_order_id;

  for v_key in select k from jsonb_object_keys(v_new) as k order by k loop
    v_pid := v_key::uuid;
    v_qty := (v_new -> v_key ->> 'quantity')::int;
    if (v_new -> v_key ->> 'has_notes')::boolean then
      v_notes := nullif(btrim(coalesce(v_new -> v_key ->> 'notes', '')), '');
    else
      v_notes := v_old -> v_key ->> 'notes';
    end if;
    v_price := coalesce(
      (v_old -> v_key ->> 'price')::bigint,
      (select p.price from public.products p where p.id = v_pid)
    );
    v_fee := coalesce(
      (v_old -> v_key ->> 'fee')::bigint,
      (select p.jastip_fee from public.products p where p.id = v_pid)
    );
    insert into public.order_items (
      order_id, product_id, quantity, notes, price_at_purchase, fee_at_purchase
    ) values (
      p_order_id, v_pid, v_qty, v_notes, coalesce(v_price, 0), coalesce(v_fee, 0)
    );
  end loop;

  -- Items plus the additional fees that were not touched by this edit.
  select t.fees_total, t.total into v_fees_total, v_total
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

  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id', oi.product_id,
           'quantity', oi.quantity,
           'notes', oi.notes,
           'price_at_purchase', oi.price_at_purchase,
           'fee_at_purchase', oi.fee_at_purchase
         ) order by oi.product_id), '[]'::jsonb)
    into v_after_items
    from public.order_items oi
   where oi.order_id = p_order_id;

  v_after := jsonb_build_object(
    'items', v_after_items,
    'fees_amount', v_fees_total,
    'total_amount', v_total,
    'dp_amount', v_dp,
    'remaining_amount', v_rem
  );

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (p_order_id, v_actor, 'ITEMS', v_before, v_after);

  return jsonb_build_object(
    'changed', true,
    'fees_amount', v_fees_total,
    'total_amount', v_total,
    'dp_amount', v_dp,
    'remaining_amount', v_rem,
    'items', v_after_items
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', 'P0003', '42501') then
      raise;
    end if;
    raise warning 'admin_update_order_items failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menyimpan perubahan produk. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_update_order_items(uuid, jsonb) is
  'Replaces an order''s product lines, moving quota by the per-product delta and keeping unit price snapshots. Admins only.';

revoke all on function public.admin_update_order_items(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_update_order_items(uuid, jsonb) to authenticated;
