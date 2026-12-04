-- ============================================================================
-- 0.15.0 — Disiapkan status, tracking on Dikirim, WhatsApp templates, and
--          admin-managed categories and couriers
--
-- Four changes that have to land together, because three of them are the same
-- migration in the panel's eyes: the status enum grows a value, a SHIPPED order
-- must carry a tracking number or link, the WhatsApp wording becomes data, and
-- the two closed lists the shop offers (categories, couriers) move from
-- js/config.js into tables.
--
-- Safe to re-run: every object is created or replaced behind an existence check.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. DISIAPKAN — between PURCHASED and SHIPPED
--    The CHECK constraints are dropped and rebuilt; nothing else about the
--    workflow changes, so existing rows stay valid.
-- ----------------------------------------------------------------------------
alter table public.orders drop constraint if exists orders_status_chk;
alter table public.orders add constraint orders_status_chk
  check (status in ('PENDING_DP', 'DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED', 'CANCELLED'));

alter table public.order_events drop constraint if exists order_events_to_chk;
alter table public.order_events add constraint order_events_to_chk
  check (to_status in ('PENDING_DP', 'DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED', 'CANCELLED'));

alter table public.order_events drop constraint if exists order_events_from_chk;
alter table public.order_events add constraint order_events_from_chk
  check (from_status is null or from_status in ('PENDING_DP', 'DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED', 'CANCELLED'));

comment on column public.orders.status is
  'PENDING_DP -> DP_PAID -> PURCHASED -> DISIAPKAN -> SHIPPED -> COMPLETED, plus CANCELLED from anywhere.';

-- ----------------------------------------------------------------------------
-- 2. Tracking — a Dikirim order must say how it travels
--    Nullable because every order placed before this migration has no tracking,
--    and because the requirement is enforced at the transition, not by NOT NULL.
-- ----------------------------------------------------------------------------
alter table public.orders add column if not exists tracking_number text;
alter table public.orders add column if not exists tracking_url text;

alter table public.orders drop constraint if exists orders_tracking_len_chk;
alter table public.orders add constraint orders_tracking_len_chk
  check (
    (tracking_number is null or length(btrim(tracking_number)) between 1 and 60)
    and (tracking_url is null or length(btrim(tracking_url)) between 1 and 300)
  );

comment on column public.orders.tracking_number is
  'Courier receipt (nomor resi), captured when the order moves to SHIPPED.';
comment on column public.orders.tracking_url is
  'Optional tracking page, http(s) only. Shown on cek.html so the buyer can follow the parcel.';

-- ----------------------------------------------------------------------------
-- 3. WhatsApp templates — site copy, so it lives with the other site settings
--    Only overrides are stored: a missing key means "use the default in
--    js/config.js", which is what lets the panel reset a template and lets a
--    future template ship without a migration.
-- ----------------------------------------------------------------------------
alter table public.trip_settings
  add column if not exists message_templates jsonb not null default '{}'::jsonb;

alter table public.trip_settings drop constraint if exists trip_settings_templates_chk;
alter table public.trip_settings add constraint trip_settings_templates_chk
  check (jsonb_typeof(message_templates) = 'object');

comment on column public.trip_settings.message_templates is
  'Admin overrides for the WhatsApp message templates, keyed by template id. Missing keys fall back to js/config.js.';

-- ----------------------------------------------------------------------------
-- 4. Categories and couriers — the two lists the panel may edit
--    Both are read by the storefront, so they are public-read / admin-write.
-- ----------------------------------------------------------------------------
create table if not exists public.categories (
  id         uuid        primary key default gen_random_uuid(),
  name       text        not null unique,
  created_at timestamptz not null default now(),
  constraint categories_name_len_chk check (length(btrim(name)) between 1 and 40)
);

create table if not exists public.couriers (
  id         uuid        primary key default gen_random_uuid(),
  name       text        not null unique,
  created_at timestamptz not null default now(),
  constraint couriers_name_len_chk check (length(btrim(name)) between 1 and 40)
);

comment on table public.categories is
  'Product categories. products.category references this by name, so a rename cascades.';
comment on table public.couriers is
  'Shipping couriers offered at checkout. orders.courier references this by name, so a rename keeps old orders matching their filter.';

insert into public.categories (name) values
  ('Kuliner'), ('Oleh-oleh'), ('Fashion'), ('Kerajinan')
on conflict (name) do nothing;

insert into public.couriers (name) values
  ('GoSend'), ('Grab Express'), ('J&T'), ('JNE'), ('Lalamove'), ('Paxel')
on conflict (name) do nothing;

alter table public.categories enable row level security;
alter table public.couriers   enable row level security;

drop policy if exists categories_public_read on public.categories;
create policy categories_public_read
  on public.categories for select
  to anon, authenticated
  using (true);

drop policy if exists categories_admin_insert on public.categories;
create policy categories_admin_insert
  on public.categories for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists categories_admin_update on public.categories;
create policy categories_admin_update
  on public.categories for update
  to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists categories_admin_delete on public.categories;
create policy categories_admin_delete
  on public.categories for delete
  to authenticated
  using (public.is_admin());

drop policy if exists couriers_public_read on public.couriers;
create policy couriers_public_read
  on public.couriers for select
  to anon, authenticated
  using (true);

drop policy if exists couriers_admin_insert on public.couriers;
create policy couriers_admin_insert
  on public.couriers for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists couriers_admin_update on public.couriers;
create policy couriers_admin_update
  on public.couriers for update
  to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists couriers_admin_delete on public.couriers;
create policy couriers_admin_delete
  on public.couriers for delete
  to authenticated
  using (public.is_admin());

-- Explicit grants as well as policies: Supabase's default privileges cover new
-- tables, but a project that hardened them should not lose the two lists.
grant select on public.categories, public.couriers to anon, authenticated;
grant insert, update, delete on public.categories, public.couriers to authenticated;

-- ----------------------------------------------------------------------------
-- 5. products.category — the four hard-coded values become a real reference
--    The old CHECK could not admit a category the admin added. The foreign key
--    can, cascades a rename into products, and refuses to delete a category
--    that is still in use. It is added only when no product is orphaned, so a
--    project carrying an unexpected value keeps working instead of failing the
--    whole migration.
-- ----------------------------------------------------------------------------
alter table public.products drop constraint if exists products_category_chk;

do $do$
begin
  if exists (select 1 from public.products p
              where not exists (select 1 from public.categories c where c.name = p.category)) then
    raise notice 'products.category has values outside public.categories — skipping the foreign key';
  elsif not exists (select 1 from pg_constraint where conname = 'products_category_fk') then
    alter table public.products
      add constraint products_category_fk
      foreign key (category) references public.categories (name)
      on update cascade on delete restrict;
  end if;
end;
$do$;

-- orders.courier is the same idea, but historical: a label the shop no longer
-- offers must not invalidate an old order, so the key is only added when every
-- stored value is a known courier.
do $do$
begin
  if exists (select 1 from public.orders o
              where not exists (select 1 from public.couriers c where c.name = o.courier)) then
    raise notice 'orders.courier has labels outside public.couriers — skipping the foreign key';
  elsif not exists (select 1 from pg_constraint where conname = 'orders_courier_fk') then
    alter table public.orders
      add constraint orders_courier_fk
      foreign key (courier) references public.couriers (name)
      on update cascade on delete restrict;
  end if;
end;
$do$;

-- ----------------------------------------------------------------------------
-- 6. RPCs
--    The old signatures are dropped rather than left beside the new ones: with
--    default arguments PostgREST would see two candidates for a two-argument
--    call and answer "could not choose the best candidate function".
-- ----------------------------------------------------------------------------
drop function if exists public.admin_set_order_status(uuid, text);
drop function if exists public.apply_order_status(uuid, text, uuid);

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
  v_order    public.orders;
  v_status   text;
  v_short    text;
  v_item     record;
  v_tracking text;
  v_url      text;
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
    select p.name into v_short
      from public.order_items i
      join public.products p on p.id = i.product_id
     where i.order_id = p_order_id
       and p.quota_available < i.quantity
     limit 1;

    if v_short is not null then
      raise exception 'Stok "%" sudah habis, pesanan ini tidak bisa diaktifkan lagi.', v_short
        using errcode = 'P0003', hint = 'OUT_OF_STOCK';
    end if;

    for v_item in
      select i.product_id, sum(i.quantity)::int as quantity
        from public.order_items i
       where i.order_id = p_order_id
       group by i.product_id
       order by i.product_id
    loop
      update public.products
         set quota_available = quota_available - v_item.quantity
       where id = v_item.product_id;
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
  'Internal: status move + tracking + quota compensation + audit row. No authorisation of its own.';

revoke all on function public.apply_order_status(uuid, text, uuid, text, text)
  from public, anon, authenticated;

create or replace function public.admin_set_order_status(
  p_order_id        uuid,
  p_status          text,
  p_tracking_number text default null,
  p_tracking_url    text default null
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
    p_order_id, p_status, public.assert_admin(), p_tracking_number, p_tracking_url
  );

exception
  when others then
    if sqlstate in ('22023', 'P0002', 'P0003', '42501') then
      raise;
    end if;
    raise warning 'admin_set_order_status failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal mengubah status pesanan. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_set_order_status(uuid, text, text, text) is
  'Moves an order status, stores tracking when given, compensates product quota and records an audit event. Admins only.';

revoke all on function public.admin_set_order_status(uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_order_status(uuid, text, text, text) to authenticated;

-- ----------------------------------------------------------------------------
-- 7. lookup_order — carry the tracking fields to cek.html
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
    'tracking_number',  v_order.tracking_number,
    'tracking_url',     v_order.tracking_url,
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
  'Public order lookup by code + WhatsApp number. Returns null on a miss, tracking fields included.';
