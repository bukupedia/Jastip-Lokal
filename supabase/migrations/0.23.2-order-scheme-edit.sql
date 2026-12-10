-- ============================================================================
--  0.23.2 — order edits, part 3: payment scheme
--
--  admin_set_order_scheme(order_id, scheme) switches a PENDING_DP order between
--  DP and FULL and recomputes the split with order_amounts(). Once the first
--  payment is recorded the deposit is history, so the RPC refuses; an archived
--  trip is refused too. Every change writes an order_edits row.
--
--  Requires 0.23.0. Safe to re-run.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 6a3. admin_set_order_scheme(order_id uuid, scheme text)
--
--    Switches an unpaid order between the two payment options and recomputes
--    the split through order_amounts(), so `dp_amount + remaining_amount =
--    total_amount` still holds.
--
--    Only PENDING_DP is editable. `dp_amount` is the amount due, not a record
--    of money received; once DP_PAID the buyer has actually paid a deposit and
--    recomputing it to a new percentage would rewrite history. An archived trip
--    is also refused: its catalogue no longer sells, so its orders are history.
--
--    Returns { changed, payment_scheme, dp_amount, remaining_amount }.
--    Error codes: 22023 VALIDATION_ERROR / SCHEME_LOCKED / TRIP_ARCHIVED,
--                 P0002 ORDER_NOT_FOUND, 42501 FORBIDDEN, P0001 internal.
-- ----------------------------------------------------------------------------
create or replace function public.admin_set_order_scheme(
  p_order_id uuid,
  p_scheme   text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor  uuid := public.assert_admin();
  v_order  public.orders;
  v_scheme text;
  v_dp     bigint;
  v_rem    bigint;
  v_before jsonb;
  v_after  jsonb;
begin
  v_scheme := upper(btrim(coalesce(p_scheme, '')));
  if v_scheme not in ('DP', 'FULL') then
    raise exception 'Metode pembayaran tidak dikenal.'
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

  if v_order.status <> 'PENDING_DP' then
    raise exception 'Metode pembayaran hanya bisa diubah sebelum pembayaran pertama.'
      using errcode = '22023', hint = 'SCHEME_LOCKED';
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

  if v_scheme = v_order.payment_scheme then
    return jsonb_build_object(
      'changed', false,
      'payment_scheme', v_order.payment_scheme,
      'dp_amount', v_order.dp_amount,
      'remaining_amount', v_order.remaining_amount
    );
  end if;

  select a.dp_amount, a.remaining_amount into v_dp, v_rem
    from public.order_amounts(v_order.total_amount, v_scheme) a;

  v_before := jsonb_build_object(
    'payment_scheme',   v_order.payment_scheme,
    'dp_amount',        v_order.dp_amount,
    'remaining_amount', v_order.remaining_amount
  );
  v_after := jsonb_build_object(
    'payment_scheme',   v_scheme,
    'dp_amount',        v_dp,
    'remaining_amount', v_rem
  );

  update public.orders
     set payment_scheme   = v_scheme,
         dp_amount        = v_dp,
         remaining_amount = v_rem
   where id = p_order_id;

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (p_order_id, v_actor, 'SCHEME', v_before, v_after);

  return jsonb_build_object(
    'changed', true,
    'payment_scheme', v_scheme,
    'dp_amount', v_dp,
    'remaining_amount', v_rem
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_set_order_scheme failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal mengubah metode pembayaran. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_set_order_scheme(uuid, text) is
  'Switches a PENDING_DP order between DP and FULL, recomputing the amount split. Admins only.';

revoke all on function public.admin_set_order_scheme(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_order_scheme(uuid, text) to authenticated;
