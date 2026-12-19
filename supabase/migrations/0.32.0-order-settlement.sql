-- ============================================================================
--  Jastip Lokal — 0.32.0 order settlement ("Tandai Lunas") + Dikirim guard
--
--  A DP order collects 50% up front and the balance later. Nothing recorded
--  that the balance had been collected, and nothing stopped an unpaid DP order
--  from moving to Dikirim. This migration adds both, without a new status and
--  without rewriting the amount split:
--
--    * orders.settled_at / settled_by  — when and by whom the balance was
--      collected. Nullable, no backfill: `settled_at is null` is today's
--      behaviour for every existing order. `remaining_amount` keeps meaning
--      "balance that was billed"; `settled_at` says it has been collected.
--      orders_amount_sum_chk is untouched.
--
--    * admin_settle_order()  — records the balance as received. Refused before
--      the first payment (PENDING_DP) and on a cancelled order. Idempotent.
--      Allowed on an archived trip: it records money already collected and
--      does not change the bill.
--
--    * apply_order_status()  — refuses SHIPPED for a DP order with an
--      outstanding balance unless the caller passes p_allow_unpaid. The
--      override writes an order_edits row of kind UNPAID_SHIP.
--
--    * a BEFORE UPDATE trigger freezes total/dp/remaining once settled_at is
--      set, so no later item/fee edit can silently re-open a paid bill.
--
--    * lookup_order() returns `settled` / `settled_at` (still no customer PII).
--
--  Apply before deploying the 0.32.0 frontend if you want the action on day
--  one. A frontend-first deploy is safe: the panel probes admin_settle_order
--  and hides the control, and never sends p_allow_unpaid to the old function.
--
--  Safe to re-run. Requires the 0.27.0 schema (order_edits_kind_chk).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Settlement columns. Nullable on purpose: an order placed before this
--    migration has no balance-collected record, and `null` means exactly that.
-- ----------------------------------------------------------------------------
alter table public.orders add column if not exists settled_at timestamptz;
alter table public.orders add column if not exists settled_by uuid;

comment on column public.orders.settled_at is
  'When the remaining balance was confirmed collected (Tandai Lunas). Null means not settled; remaining_amount still reads as the billed balance.';
comment on column public.orders.settled_by is
  'auth.uid() of the admin who confirmed settlement. Plain uuid, like order_edits.actor.';

-- ----------------------------------------------------------------------------
-- 2. Two new audit kinds. order_edits is append-only; widening the CHECK is
--    the documented way to add one.
-- ----------------------------------------------------------------------------
alter table public.order_edits drop constraint if exists order_edits_kind_chk;
alter table public.order_edits add constraint order_edits_kind_chk
  check (kind in ('DETAILS', 'SCHEME', 'ITEMS', 'FEES', 'RECEIPT', 'PURCHASE_RECEIPT',
                  'SETTLEMENT', 'UNPAID_SHIP'));

-- ----------------------------------------------------------------------------
-- 3. Freeze the money columns once settled.
--
--    admin_update_order_items() and admin_set_order_fees() both re-derive
--    remaining_amount from total - dp. After settlement that would move a bill
--    the buyer has already paid, and settled_at would then describe a different
--    number. A trigger enforces this for every write path, including any RPC
--    added later, instead of trusting two function bodies to remember.
--
--    admin_settle_order() itself only sets settled_at/settled_by, so it passes.
--    The raise is 22023 so the existing RPC exception blocks re-raise it.
-- ----------------------------------------------------------------------------
create or replace function public.freeze_settled_amounts()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  if old.settled_at is not null
     and (new.total_amount     is distinct from old.total_amount
          or new.dp_amount        is distinct from old.dp_amount
          or new.remaining_amount is distinct from old.remaining_amount) then
    raise exception 'Pesanan yang sudah lunas tidak bisa diubah nominalnya.'
      using errcode = '22023', hint = 'ORDER_SETTLED';
  end if;
  return new;
end;
$fn$;

comment on function public.freeze_settled_amounts() is
  'BEFORE UPDATE guard on orders: refuses a total/dp/remaining change once settled_at is set. Internal.';

drop trigger if exists orders_freeze_settled on public.orders;
create trigger orders_freeze_settled
  before update on public.orders
  for each row execute function public.freeze_settled_amounts();

-- ----------------------------------------------------------------------------
-- 4. apply_order_status — the internal move implementation gains the Dikirim
--    payment guard and an explicit, audited override.
--
--    Signature changes from 5 to 6 arguments, so the old function is dropped
--    first: `create or replace` with a new arg list would leave both overloads
--    and PostgREST would answer PGRST203. release_expired_orders() calls this
--    positionally with three arguments, which still resolves to the new form.
-- ----------------------------------------------------------------------------
drop function if exists public.apply_order_status(uuid, text, uuid, text, text);

create or replace function public.apply_order_status(
  p_order_id        uuid,
  p_status          text,
  p_actor           uuid,
  p_tracking_number text    default null,
  p_tracking_url    text    default null,
  p_allow_unpaid    boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_order     public.orders;
  v_status    text;
  v_from_rank int;
  v_to_rank   int;
  v_name      text;
  v_item      record;
  v_tracking  text;
  v_url       text;
begin
  v_status := upper(btrim(coalesce(p_status, '')));
  if v_status not in ('PENDING_DP', 'DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED', 'CANCELLED') then
    raise exception 'Status pesanan tidak dikenal.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_tracking := nullif(btrim(coalesce(p_tracking_number, '')), '');
  v_url      := nullif(btrim(coalesce(p_tracking_url, '')), '');

  if v_tracking is not null and length(v_tracking) > 60 then
    raise exception 'Nomor resi maksimal 60 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if v_url is not null then
    if length(v_url) > 300 or v_url !~* '^https?://[^[:space:]]+$' then
      raise exception 'Link tracking harus berupa URL http:// atau https://.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  -- A Dikirim order the buyer cannot track is the bug this column pair exists
  -- to prevent: one of the two, either supplied now or already on the row.
  if v_status = 'SHIPPED'
     and coalesce(v_tracking, v_order.tracking_number) is null
     and coalesce(v_url, v_order.tracking_url) is null then
    raise exception 'Nomor resi atau link tracking wajib diisi untuk status Dikirim.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Same status, new tracking: an operator fixing a typo should not have to
  -- move the order backwards to do it. Returned before the payment guard so
  -- re-saving a resi on an already-shipped order never trips it.
  if v_order.status = v_status then
    if v_tracking is null and v_url is null then
      return jsonb_build_object('status', v_order.status, 'previous', v_order.status, 'changed', false);
    end if;

    update public.orders
       set tracking_number = coalesce(v_tracking, tracking_number),
           tracking_url    = coalesce(v_url, tracking_url)
     where id = p_order_id;

    return jsonb_build_object(
      'status', v_status, 'previous', v_order.status, 'changed', true,
      'tracking_number', coalesce(v_tracking, v_order.tracking_number),
      'tracking_url', coalesce(v_url, v_order.tracking_url)
    );
  end if;

  -- ---- transition rules -----------------------------------------------------
  -- Cancelling is always allowed; reactivating a cancelled order is allowed.
  -- Everything else has to move forward: a backwards step re-opens a state the
  -- workflow has already left, and PENDING_DP in particular belongs to a fresh
  -- checkout that release_expired_orders() will cancel on its next run.
  if v_order.status = 'CANCELLED' then
    if v_status = 'PENDING_DP' then
      raise exception 'Pesanan yang sudah dibatalkan tidak bisa diaktifkan kembali ke Menunggu DP.'
        using errcode = '22023', hint = 'INVALID_TRANSITION';
    end if;
  elsif v_status <> 'CANCELLED' then
    v_from_rank := public.order_status_rank(v_order.status);
    v_to_rank   := public.order_status_rank(v_status);
    if v_from_rank is null or v_to_rank is null or v_to_rank <= v_from_rank then
      raise exception 'Status pesanan hanya bisa maju. Pilih langkah berikutnya atau batalkan pesanan.'
        using errcode = '22023', hint = 'INVALID_TRANSITION';
    end if;
  end if;

  -- ---- Dikirim payment guard ------------------------------------------------
  -- A DP order may not ship while it still owes money. FULL orders never reach
  -- this branch (their remaining_amount is 0 by construction). The override is
  -- an explicit operator decision and is recorded, so "why did this ship
  -- unpaid?" is answerable later.
  if v_status = 'SHIPPED'
     and v_order.payment_scheme = 'DP'
     and v_order.settled_at is null
     and v_order.remaining_amount > 0 then
    if not coalesce(p_allow_unpaid, false) then
      raise exception 'Sisa pelunasan % belum lunas. Tandai lunas dulu, atau centang kirim tanpa pelunasan.',
                      to_char(v_order.remaining_amount, 'FM999G999G999G999')
        using errcode = 'P0006', hint = 'BALANCE_OUTSTANDING';
    end if;

    insert into public.order_edits (order_id, actor, kind, before, after)
    values (
      p_order_id, p_actor, 'UNPAID_SHIP',
      jsonb_build_object('status', v_order.status,
                         'remaining_amount', v_order.remaining_amount,
                         'settled_at', v_order.settled_at),
      jsonb_build_object('status', v_status,
                         'remaining_amount', v_order.remaining_amount,
                         'settled_at', v_order.settled_at,
                         'override', true)
    );
  end if;

  -- ---- quota compensation ---------------------------------------------------
  -- Product by product, ascending id: submit_jastip_order() locks products in
  -- that same order, so a cancel can never deadlock against a checkout.
  if v_status = 'CANCELLED' then
    for v_item in
      select i.product_id, sum(i.quantity)::int as quantity
        from public.order_items i
       where i.order_id = p_order_id
       group by i.product_id
       order by i.product_id
    loop
      update public.products
         set quota_available = quota_available + v_item.quantity
       where id = v_item.product_id;
    end loop;

  elsif v_order.status = 'CANCELLED' then
    -- Reserving stock again. The guard lives inside the UPDATE so the check and
    -- the decrement cannot be split by a checkout that takes the last unit in
    -- between; a plain check-then-update could drive quota_available negative.
    for v_item in
      select i.product_id, sum(i.quantity)::int as quantity
        from public.order_items i
       where i.order_id = p_order_id
       group by i.product_id
       order by i.product_id
    loop
      update public.products p
         set quota_available = p.quota_available - v_item.quantity
       where p.id = v_item.product_id
         and p.quota_available >= v_item.quantity;

      if not found then
        select p.name into v_name from public.products p where p.id = v_item.product_id;
        raise exception 'Stok "%" sudah habis, pesanan ini tidak bisa diaktifkan lagi.',
                        coalesce(v_name, 'produk')
          using errcode = 'P0003', hint = 'OUT_OF_STOCK';
      end if;
    end loop;
  end if;

  update public.orders
     set status          = v_status,
         tracking_number = coalesce(v_tracking, tracking_number),
         tracking_url    = coalesce(v_url, tracking_url)
   where id = p_order_id;

  insert into public.order_events (order_id, from_status, to_status, actor)
  values (p_order_id, v_order.status, v_status, p_actor);

  return jsonb_build_object(
    'status', v_status, 'previous', v_order.status, 'changed', true,
    'tracking_number', coalesce(v_tracking, v_order.tracking_number),
    'tracking_url', coalesce(v_url, v_order.tracking_url)
  );
end;
$fn$;

comment on function public.apply_order_status(uuid, text, uuid, text, text, boolean) is
  'Internal: forward-only status move + tracking + quota compensation + audit row. Refuses SHIPPED on an unpaid DP order unless p_allow_unpaid. No authorisation of its own.';

revoke all on function public.apply_order_status(uuid, text, uuid, text, text, boolean)
  from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 5. admin_set_order_status — same public shape plus the override flag.
--    The old 4-argument function is dropped so no ambiguous overload remains.
-- ----------------------------------------------------------------------------
drop function if exists public.admin_set_order_status(uuid, text, text, text);

create or replace function public.admin_set_order_status(
  p_order_id        uuid,
  p_status          text,
  p_tracking_number text    default null,
  p_tracking_url    text    default null,
  p_allow_unpaid    boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  -- assert_admin() raises 42501 unless the caller is on the roster, and hands
  -- back the id to record as the event actor.
  return public.apply_order_status(
    p_order_id, p_status, public.assert_admin(),
    p_tracking_number, p_tracking_url, p_allow_unpaid
  );

exception
  when others then
    if sqlstate in ('22023', 'P0002', 'P0003', 'P0006', '42501') then
      raise;
    end if;
    raise warning 'admin_set_order_status failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal mengubah status pesanan. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_set_order_status(uuid, text, text, text, boolean) is
  'Moves an order status, stores tracking when given, compensates product quota and records an audit event. Refuses SHIPPED on an unpaid DP order unless p_allow_unpaid. Admins only.';

revoke all on function public.admin_set_order_status(uuid, text, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_order_status(uuid, text, text, text, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- 6. admin_settle_order — record that the remaining balance was collected.
--
--    Not a status change: the workflow stays where it is, the money record
--    moves. `dp_amount` is untouched (it is the deposit), and
--    remaining_amount stays the billed balance; settled_at says it is paid.
--
--    Refused:
--      * PENDING_DP  — there is no balance before the first payment
--                      (22023 / PAYMENT_PENDING);
--      * CANCELLED   — a void order owes nothing (22023 / ORDER_FINAL).
--    Idempotent: already settled, or remaining_amount = 0, returns
--    { changed: false } and writes nothing.
--
--    Allowed on an archived trip on purpose: this records money already
--    collected and does not change the bill, so it is the one money action that
--    must still work after the catalogue is archived.
--
--    Returns { changed, settled_at, settled_by, remaining_amount }.
--    Error codes: 22023 PAYMENT_PENDING / ORDER_FINAL, P0002 ORDER_NOT_FOUND,
--                 42501 FORBIDDEN, P0001 internal.
-- ----------------------------------------------------------------------------
create or replace function public.admin_settle_order(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor       uuid := public.assert_admin();
  v_order       public.orders;
  v_settled_at  timestamptz;
  v_before      jsonb;
  v_after       jsonb;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.status = 'PENDING_DP' then
    raise exception 'Pesanan belum menerima pembayaran pertama.'
      using errcode = '22023', hint = 'PAYMENT_PENDING';
  end if;

  if v_order.status = 'CANCELLED' then
    raise exception 'Pesanan yang sudah dibatalkan tidak punya sisa tagihan.'
      using errcode = '22023', hint = 'ORDER_FINAL';
  end if;

  -- Idempotent: nothing to record.
  if v_order.settled_at is not null or v_order.remaining_amount <= 0 then
    return jsonb_build_object(
      'changed', false,
      'settled_at', v_order.settled_at,
      'settled_by', v_order.settled_by,
      'remaining_amount', v_order.remaining_amount
    );
  end if;

  v_before := jsonb_build_object(
    'settled_at', null,
    'remaining_amount', v_order.remaining_amount
  );

  update public.orders
     set settled_at = now(),
         settled_by = v_actor
   where id = p_order_id
  returning settled_at into v_settled_at;

  v_after := jsonb_build_object(
    'settled_at', v_settled_at,
    'remaining_amount', v_order.remaining_amount
  );

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (p_order_id, v_actor, 'SETTLEMENT', v_before, v_after);

  return jsonb_build_object(
    'changed', true,
    'settled_at', v_settled_at,
    'settled_by', v_actor,
    'remaining_amount', v_order.remaining_amount
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_settle_order failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menandai lunas. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_settle_order(uuid) is
  'Records the remaining balance as collected (settled_at/settled_by) and writes an order_edits row of kind SETTLEMENT. Idempotent; refused before the first payment and on a cancelled order. Admins only.';

revoke all on function public.admin_settle_order(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_settle_order(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 7. lookup_order — carry the settlement state to the buyer's page.
--    Still no customer_name / shipping_address / customer_wa. A pre-0.32
--    function simply omits the keys, and cek.js treats that as not settled.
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
  'Customer order status by order_code + WhatsApp number. Returns status, amounts, settlement state, item names/prices, additional fees and purchase receipts with their optional live links, the admin contact and the trip display timezone only — never customer PII — or null when nothing matches. Callable by anon.';

revoke all on function public.lookup_order(text, text) from public, anon, authenticated;
grant execute on function public.lookup_order(text, text) to anon, authenticated;
