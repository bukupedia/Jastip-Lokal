-- ============================================================================
--  0.23.1 — order edits, part 2: contact + courier
--
--  admin_update_order_details(order_id, patch) edits the buyer's WhatsApp
--  number, the shipping address and the courier. These fields do not move
--  stock or money, so the RPC allows any non-terminal status and an archived
--  trip. Every change writes one public.order_edits row with before/after.
--
--  Requires 0.23.0 (order_edits + normalize_wa). Safe to re-run.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 6a2. admin_update_order_details(order_id uuid, patch jsonb)
--
--    Edits the non-financial fields of an order: the buyer's WhatsApp number,
--    the shipping address and the courier. These do not move stock or money, so
--    they are safe at any non-terminal status and on an archived trip.
--
--    The phone is normalised with normalize_wa() and becomes the lookup key on
--    cek.html: changing it changes which number the buyer must type. The panel
--    warns about that; the audit row records the old and new value.
--
--    Patch keys are optional; an absent key is left alone. Returns
--    { changed, customer_wa, shipping_address, courier }.
--
--    Error codes: 22023 VALIDATION_ERROR or ORDER_FINAL, P0002 ORDER_NOT_FOUND,
--                 42501 FORBIDDEN, P0001 internal.
-- ----------------------------------------------------------------------------
create or replace function public.admin_update_order_details(
  p_order_id uuid,
  p_patch    jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor    uuid := public.assert_admin();
  v_order    public.orders;
  v_wa       text;
  v_address  text;
  v_courier  text;
  v_before   jsonb;
  v_after    jsonb;
  v_has_wa   boolean := false;
  v_has_addr boolean := false;
  v_has_cour boolean := false;
  v_changed  boolean := false;
begin
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'Data perubahan tidak valid.'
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

  if p_patch ? 'customer_wa' then
    v_has_wa := true;
    v_wa := public.normalize_wa(p_patch ->> 'customer_wa');
    if length(v_wa) < 10 or length(v_wa) > 15 then
      raise exception 'Nomor WhatsApp tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if p_patch ? 'shipping_address' then
    v_has_addr := true;
    v_address := btrim(coalesce(p_patch ->> 'shipping_address', ''));
    if length(v_address) < 10 or length(v_address) > 400 then
      raise exception 'Alamat pengiriman harus 10-400 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if p_patch ? 'courier' then
    v_has_cour := true;
    v_courier := btrim(coalesce(p_patch ->> 'courier', ''));
    if length(v_courier) < 2 or length(v_courier) > 60 then
      raise exception 'Kurir wajib dipilih.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    -- From 0.15.0 the couriers table is the menu. When it has rows, a new label
    -- must be one of them; an un-migrated project (empty table) may still use
    -- the free-text label a legacy order already carries. An unchanged legacy
    -- label is never re-validated, so editing only the address cannot fail.
    if v_courier is distinct from v_order.courier
       and exists (select 1 from public.couriers)
       and not exists (select 1 from public.couriers c where c.name = v_courier) then
      raise exception 'Kurir "%" tidak ada di daftar kurir.', v_courier
        using errcode = '22023', hint = 'COURIER_NOT_FOUND';
    end if;
  end if;

  v_before := jsonb_build_object(
    'customer_wa',      v_order.customer_wa,
    'shipping_address', v_order.shipping_address,
    'courier',          v_order.courier
  );
  v_after := v_before;

  if v_has_wa and v_wa is distinct from v_order.customer_wa then
    v_after := jsonb_set(v_after, '{customer_wa}', to_jsonb(v_wa));
    v_changed := true;
  end if;
  if v_has_addr and v_address is distinct from v_order.shipping_address then
    v_after := jsonb_set(v_after, '{shipping_address}', to_jsonb(v_address));
    v_changed := true;
  end if;
  if v_has_cour and v_courier is distinct from v_order.courier then
    v_after := jsonb_set(v_after, '{courier}', to_jsonb(v_courier));
    v_changed := true;
  end if;

  if not v_changed then
    return jsonb_build_object('changed', false);
  end if;

  update public.orders
     set customer_wa      = case when v_has_wa   then v_wa      else customer_wa end,
         shipping_address = case when v_has_addr then v_address else shipping_address end,
         courier          = case when v_has_cour then v_courier else courier end
   where id = p_order_id;

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (p_order_id, v_actor, 'DETAILS', v_before, v_after);

  return jsonb_build_object(
    'changed',          true,
    'customer_wa',      v_after ->> 'customer_wa',
    'shipping_address', v_after ->> 'shipping_address',
    'courier',          v_after ->> 'courier'
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_update_order_details failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menyimpan perubahan pesanan. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_update_order_details(uuid, jsonb) is
  'Edits an order''s WhatsApp number, address and courier. Non-terminal orders only; records an order_edits row. Admins only.';

revoke all on function public.admin_update_order_details(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_update_order_details(uuid, jsonb) to authenticated;
