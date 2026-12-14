-- ============================================================================
--  0.25.0 — invoice data on the customer lookup
--
--  lookup_order() already returns the buyer's amounts. This adds the line
--  detail the invoice needs: per-item unit price and jastip fee, plus the
--  additional-fee rows and their subtotal. Still no name, address or phone:
--  the payload is exactly what the buyer already knows, keyed by the order
--  code and the matching WhatsApp number.
--
--  A pre-0.25.0 function simply returns no fees/price keys; cek.js hides the
--  price columns and the fee block instead of failing.
--
--  Requires 0.10.0 (and 0.24.0 for order_fees). Safe to re-run.
-- ============================================================================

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
    -- Additional charges and their subtotal. Unit prices above are the buyer's
    -- own order, so they are not a disclosure; the PII rule below is unchanged.
    'fees', coalesce((
      select jsonb_agg(jsonb_build_object('label', f.label, 'amount', f.amount)
                       order by f.created_at, f.id)
        from public.order_fees f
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
  'Customer order status by order_code + WhatsApp number. Returns status, amounts, item names/prices, additional fees, the admin contact and the trip display timezone only — never customer PII — or null when nothing matches. Callable by anon.';

revoke all on function public.lookup_order(text, text) from public, anon, authenticated;
grant execute on function public.lookup_order(text, text) to anon, authenticated;