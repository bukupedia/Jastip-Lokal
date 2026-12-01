-- ============================================================================
-- Jastip Lokal — 0.10.0 customer order lookup ("Cek pesanan")
--
-- Apply this ONCE in the Supabase SQL Editor, BEFORE deploying the 0.10.0
-- frontend. cek.html calls lookup_order(); without this function the page fails
-- with 42883 and shows its "layanan belum siap" state. Idempotent: re-running is
-- harmless.
--
-- supabase/schema.sql remains the source of truth; this file is the delta for
-- an existing project.
-- ============================================================================

-- The customer knows two things: the order code from the success screen, and the
-- WhatsApp number they typed. Both must match, so a guessed code alone reveals
-- nothing, and a miss returns null rather than an error. The response
-- carries only what the buyer already knows — status,
-- amounts, item names — and never the name, address or phone, because `anon`
-- still has no SELECT on public.orders.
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
  v_wa := regexp_replace(coalesce(p_wa, ''), '\D', '', 'g');
  if v_wa like '0%' then
    v_wa := '62' || substr(v_wa, 2);
  elsif v_wa not like '62%' then
    v_wa := '62' || v_wa;
  end if;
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
    'created_at',       v_order.created_at,
    'updated_at',       v_order.updated_at,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('name', p.name, 'quantity', oi.quantity) order by p.name)
        from public.order_items oi
        join public.products p on p.id = oi.product_id
       where oi.order_id = v_order.id
    ), '[]'::jsonb),
    -- The admin's number is already public on the storefront; carrying it here
    -- keeps the page to one round trip.
    'admin_whatsapp', (select ts.admin_whatsapp from public.trip_settings ts where ts.id = 1)
  );
end;
$fn$;

comment on function public.lookup_order(text, text) is
  'Customer order status by order_code + WhatsApp number. Returns status, amounts, item names and the admin contact only — never customer PII — or null when nothing matches. Callable by anon.';

revoke all on function public.lookup_order(text, text) from public, anon, authenticated;
grant execute on function public.lookup_order(text, text) to anon, authenticated;
