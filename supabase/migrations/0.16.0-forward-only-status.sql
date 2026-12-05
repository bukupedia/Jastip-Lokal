-- ============================================================================
-- 0.16.0 — the order status only moves forward
--
-- apply_order_status() accepted any status → any status. The panel only ever
-- offered the happy path plus "Dibatalkan" and locked final orders, so nothing
-- in the UI produced a backwards move — but the RPC did, and one move was a
-- trap: putting an old order back to PENDING_DP handed it straight to
-- release_expired_orders(), which cancels every PENDING_DP order older than the
-- payment window on the next storefront visit. The admin saw the status change
-- and then the order cancelled itself minutes later.
--
-- Rules now enforced in the one place every status write passes through:
--   * forward only — PENDING_DP → … → COMPLETED, skipping steps is allowed
--   * CANCELLED from anywhere
--   * a cancelled order can be reactivated, but never back to PENDING_DP: that
--     state belongs to a fresh checkout and the sweeper owns it
--   * the same status is still a tracking-only edit
--
-- The reactivation path also reserves stock in a single guarded UPDATE instead
-- of checking and then decrementing, so a concurrent checkout can no longer
-- drive quota_available below zero between the two statements.
--
-- Behavioural test: supabase/tests/0.16.0-status-transitions.sql (scratch DB).
--
-- Safe to re-run.
-- ============================================================================

create or replace function public.order_status_rank(p_status text)
returns int
language sql
immutable
as $fn$
  select case upper(btrim(coalesce(p_status, '')))
           when 'PENDING_DP' then 1
           when 'DP_PAID'    then 2
           when 'PURCHASED'  then 3
           when 'DISIAPKAN'  then 4
           when 'SHIPPED'    then 5
           when 'COMPLETED'  then 6
         end;
$fn$;

comment on function public.order_status_rank(text) is
  'Position of a status in the forward workflow, null for CANCELLED or an unknown value. Internal.';

revoke all on function public.order_status_rank(text) from public, anon, authenticated;

create or replace function public.apply_order_status(
  p_order_id        uuid,
  p_status          text,
  p_actor           uuid,
  p_tracking_number text default null,
  p_tracking_url    text default null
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
  -- move the order backwards to do it.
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

comment on function public.apply_order_status(uuid, text, uuid, text, text) is
  'Internal: forward-only status move + tracking + quota compensation + audit row. No authorisation of its own.';

revoke all on function public.apply_order_status(uuid, text, uuid, text, text)
  from public, anon, authenticated;
