-- ============================================================================
--  0.38.0 — manual payment channels (bank transfer, static QRIS, e-wallet)
--
--  Adds payment_channels, the order snapshot/default columns, public RLS, the
--  admin CRUD RPCs, and replaces submit_jastip_order()/lookup_order().
--
--  The visible ranked bank accounts are copied into the new table once; hidden
--  accounts are copied inactive. bank_accounts stays read-only for one release.
--
--  Requires 0.37.0. Safe to re-run.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. payment_channels — admin-managed manual destinations (0.38.0)
--    BANK / QRIS / EWALLET. Public buyers read active rows only; every write
--    goes through an admin RPC. The order stores a snapshot, so editing a row
--    never rewrites an old invoice.
-- ----------------------------------------------------------------------------
create table if not exists public.payment_channels (
  id                  uuid        primary key default gen_random_uuid(),
  kind                text        not null,
  provider            text        not null,
  label               text        not null,
  account_number      text,
  account_holder_name text,
  qr_object_path      text,
  qr_image_url        text,
  instructions        text,
  is_active           boolean     not null default true,
  sort_order          integer     not null default 0,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint payment_channels_kind_chk check (kind in ('BANK', 'QRIS', 'EWALLET')),
  constraint payment_channels_provider_len_chk check (length(btrim(provider)) between 1 and 60),
  constraint payment_channels_label_len_chk check (length(btrim(label)) between 1 and 80),
  constraint payment_channels_number_len_chk check (
    account_number is null or length(btrim(account_number)) between 4 and 40
  ),
  constraint payment_channels_holder_len_chk check (
    account_holder_name is null or length(btrim(account_holder_name)) between 1 and 80
  ),
  constraint payment_channels_qr_path_len_chk check (
    qr_object_path is null
    or (length(btrim(qr_object_path)) between 1 and 512 and qr_object_path like 'qris/%')
  ),
  constraint payment_channels_qr_url_chk check (
    qr_image_url is null
    or (length(btrim(qr_image_url)) between 8 and 4096
        and qr_image_url ~* '^https?://[^[:space:]]+$')
  ),
  constraint payment_channels_instructions_len_chk check (
    instructions is null or length(btrim(instructions)) <= 500
  ),
  constraint payment_channels_sort_chk check (sort_order between 0 and 1000000),
  constraint payment_channels_shape_chk check (
    (kind in ('BANK', 'EWALLET')
      and account_number is not null
      and length(btrim(account_number)) between 4 and 40
      and account_holder_name is not null
      and length(btrim(account_holder_name)) between 1 and 80
      and qr_object_path is null
      and qr_image_url is null)
    or
    (kind = 'QRIS'
      and qr_image_url is not null
      and account_number is null
      and account_holder_name is null)
  )
);

create index if not exists payment_channels_active_idx
  on public.payment_channels (sort_order, created_at)
  where is_active;

-- One static QRIS merchant in Phase 1. A second active row fails here, not in
-- the panel alone.
create unique index if not exists payment_channels_one_active_qris_idx
  on public.payment_channels (kind)
  where kind = 'QRIS' and is_active;

comment on table public.payment_channels is
  'Manual payment destinations for checkout: BANK, QRIS or EWALLET. Active rows are public; all writes go through admin_save_payment_channel() and its sibling RPCs.';
comment on column public.payment_channels.qr_object_path is
  'Optional public payment-assets object path (qris/...). Set when uploaded through the admin panel; null for an external URL.';
comment on column public.payment_channels.qr_image_url is
  'Public QRIS image URL. Snapshotted on orders.payment_channel; http(s) only.';

-- 0.38.0: add the channel default to an existing project. The FK is added in a
-- guarded block because PostgreSQL has no `add constraint if not exists`.
alter table public.trip_settings
  add column if not exists default_payment_channel uuid;
do $fn$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'trip_settings_default_payment_channel_fk'
       and conrelid = 'public.trip_settings'::regclass
  ) then
    alter table public.trip_settings
      add constraint trip_settings_default_payment_channel_fk
      foreign key (default_payment_channel)
      references public.payment_channels (id) on delete set null;
  end if;
end
$fn$;

comment on column public.trip_settings.default_payment_channel is
  'Store-wide default payment channel preselected at checkout. Null falls back to the first active channel.';

-- Existing deployments: add the channel columns and their FK. The snapshot is
-- JSONB so an old order keeps the exact account/QRIS instructions it saw.
alter table public.orders add column if not exists payment_channel_id uuid;
alter table public.orders add column if not exists payment_channel jsonb;
do $fn$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'orders_payment_channel_id_fk'
       and conrelid = 'public.orders'::regclass
  ) then
    alter table public.orders
      add constraint orders_payment_channel_id_fk
      foreign key (payment_channel_id)
      references public.payment_channels (id) on delete set null;
  end if;
end
$fn$;

alter table public.orders drop constraint if exists orders_payment_channel_chk;
alter table public.orders add constraint orders_payment_channel_chk
  check (
    payment_channel is null
    or (jsonb_typeof(payment_channel) = 'object' and pg_column_size(payment_channel) <= 8192)
  );

create index if not exists orders_payment_channel_idx
  on public.orders (payment_channel_id);

comment on column public.orders.payment_channel is
  'Immutable public payment-channel snapshot at order time. Used by invoices and cek.html; never resolved from the live payment_channels row.';
comment on column public.orders.payment_channel_id is
  'Reference to the channel chosen at checkout. Null on pre-0.38.0 orders and after a channel is deleted; the JSON snapshot still renders.';

-- 0.38.0: the same advisory-locked cap for payment channels. Inactive rows still
-- count, so the panel must delete an unused test row instead of silently
-- exceeding the limit.
create or replace function public.enforce_payment_channel_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  perform pg_advisory_xact_lock(hashtext('jastip.payment_channels.max_ten'));
  if (select count(*) from public.payment_channels) >= 10 then
    raise exception 'Maksimal 10 metode pembayaran. Hapus salah satu dulu.'
      using errcode = '22023', hint = 'CHANNEL_LIMIT_REACHED';
  end if;
  return new;
end;
$fn$;

drop trigger if exists payment_channels_max_ten_trg on public.payment_channels;
create trigger payment_channels_max_ten_trg
  before insert on public.payment_channels
  for each row execute function public.enforce_payment_channel_limit();

-- payment_channels (0.38.0) -------------------------------------------------
-- Buyers only see active destinations. Admins see inactive rows so they can
-- restore them. No client role holds INSERT/UPDATE/DELETE; the admin RPCs are
-- the only write paths.
alter table public.payment_channels enable row level security;
drop policy if exists payment_channels_public_read on public.payment_channels;
create policy payment_channels_public_read
  on public.payment_channels for select
  to anon, authenticated
  using (is_active);

drop policy if exists payment_channels_admin_read on public.payment_channels;
create policy payment_channels_admin_read
  on public.payment_channels for select
  to authenticated
  using (public.is_admin());

-- Explicit grants as well as policies: Supabase's default privileges cover new
-- tables, but a project that hardened them should not lose the lists.
grant select on public.categories, public.couriers to anon, authenticated;
grant insert, update, delete on public.categories, public.couriers to authenticated;
-- 0.39.0 drops bank_accounts. Guard the legacy grants so this file stays
-- replayable on a newer schema; a 0.38-only project still gets them.
do $fn$
begin
  if to_regclass('public.bank_accounts') is not null then
    execute 'grant select on public.bank_accounts to anon, authenticated';
    execute 'grant insert, update, delete on public.bank_accounts to authenticated';
  end if;
end
$fn$;
grant select on public.payment_channels to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 0.38.0 — payment channel administration
--
-- All writes go through these SECURITY DEFINER functions. Clients hold SELECT
-- only, and the public policy hides inactive rows.
-- ----------------------------------------------------------------------------
create or replace function public.admin_save_payment_channel(p_patch jsonb)
returns public.payment_channels
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_id       uuid;
  v_kind     text;
  v_provider text;
  v_label    text;
  v_number   text;
  v_holder   text;
  v_qr_path  text;
  v_qr_url   text;
  v_instr    text;
  v_active   boolean := true;
  v_sort     int;
  v_row      public.payment_channels;
begin
  perform public.assert_admin();

  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'Data metode pembayaran tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if nullif(btrim(coalesce(p_patch ->> 'id', '')), '') is not null then
    if (p_patch ->> 'id')
         !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'ID metode pembayaran tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_id := (p_patch ->> 'id')::uuid;
  end if;

  v_kind := upper(btrim(coalesce(p_patch ->> 'kind', '')));
  if v_kind not in ('BANK', 'QRIS', 'EWALLET') then
    raise exception 'Jenis metode pembayaran tidak dikenal.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_provider := btrim(coalesce(p_patch ->> 'provider', ''));
  v_label    := btrim(coalesce(p_patch ->> 'label', ''));
  if length(v_provider) < 1 or length(v_provider) > 60 then
    raise exception 'Nama penyedia harus 1-60 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  if length(v_label) < 1 or length(v_label) > 80 then
    raise exception 'Label metode pembayaran harus 1-80 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_instr := nullif(btrim(coalesce(p_patch ->> 'instructions', '')), '');
  if v_instr is not null and length(v_instr) > 500 then
    raise exception 'Instruksi maksimal 500 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if p_patch ? 'is_active' then
    if jsonb_typeof(p_patch -> 'is_active') = 'boolean' then
      v_active := (p_patch ->> 'is_active')::boolean;
    else
      raise exception 'Status aktif tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  v_sort := null;
  if p_patch ? 'sort_order' then
    if (p_patch ->> 'sort_order') !~ '^[0-9]{1,7}$' then
      raise exception 'Urutan metode pembayaran tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_sort := (p_patch ->> 'sort_order')::int;
    if v_sort < 0 or v_sort > 1000000 then
      raise exception 'Urutan metode pembayaran tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if v_kind in ('BANK', 'EWALLET') then
    v_number := btrim(coalesce(p_patch ->> 'account_number', ''));
    v_holder := btrim(coalesce(p_patch ->> 'account_holder_name', ''));
    if length(v_number) < 4 or length(v_number) > 40 then
      raise exception 'Nomor rekening/dompet harus 4-40 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    if length(v_holder) < 1 or length(v_holder) > 80 then
      raise exception 'Nama pemilik harus 1-80 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_qr_path := null;
    v_qr_url  := null;
  else
    v_number  := null;
    v_holder  := null;
    v_qr_path := nullif(btrim(coalesce(p_patch ->> 'qr_object_path', '')), '');
    v_qr_url  := nullif(btrim(coalesce(p_patch ->> 'qr_image_url', '')), '');

    if v_qr_url is null or length(v_qr_url) < 8 or length(v_qr_url) > 4096
       or v_qr_url !~* '^https?://[^[:space:]]+$' then
      raise exception 'URL gambar QRIS harus http(s) dan valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    if v_qr_path is not null
       and (length(v_qr_path) > 512 or v_qr_path not like 'qris/%') then
      raise exception 'Path gambar QRIS tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if v_id is null then
    insert into public.payment_channels (
      kind, provider, label, account_number, account_holder_name,
      qr_object_path, qr_image_url, instructions, is_active, sort_order
    ) values (
      v_kind, v_provider, v_label, v_number, v_holder,
      v_qr_path, v_qr_url, v_instr, v_active, coalesce(v_sort, 0)
    )
    returning * into v_row;
  else
    update public.payment_channels
       set kind = v_kind,
           provider = v_provider,
           label = v_label,
           account_number = v_number,
           account_holder_name = v_holder,
           qr_object_path = v_qr_path,
           qr_image_url = v_qr_url,
           instructions = v_instr,
           is_active = v_active,
           sort_order = coalesce(v_sort, sort_order),
           updated_at = now()
     where id = v_id
    returning * into v_row;

    if v_row.id is null then
      raise exception 'Metode pembayaran tidak ditemukan.'
        using errcode = 'P0002', hint = 'PAYMENT_CHANNEL_NOT_FOUND';
    end if;
  end if;

  return v_row;
exception
  when unique_violation then
    raise exception 'Hanya satu QRIS yang boleh aktif.'
      using errcode = '23505', hint = 'QRIS_ACTIVE_CONFLICT';
end;
$fn$;

comment on function public.admin_save_payment_channel(jsonb) is
  'Creates or updates one BANK/QRIS/EWALLET destination. Admins only.';

revoke all on function public.admin_save_payment_channel(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_save_payment_channel(jsonb) to authenticated;

create or replace function public.admin_set_payment_channel_active(p_id uuid, p_active boolean)
returns public.payment_channels
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_row public.payment_channels;
begin
  perform public.assert_admin();

  select * into v_row from public.payment_channels where id = p_id for update;
  if not found then
    raise exception 'Metode pembayaran tidak ditemukan.'
      using errcode = 'P0002', hint = 'PAYMENT_CHANNEL_NOT_FOUND';
  end if;

  update public.payment_channels
     set is_active = coalesce(p_active, false),
         updated_at = now()
   where id = p_id
  returning * into v_row;

  if not coalesce(p_active, false) then
    update public.trip_settings
       set default_payment_channel = null
     where id = 1 and default_payment_channel = p_id;
  end if;

  return v_row;
exception
  when unique_violation then
    raise exception 'Hanya satu QRIS yang boleh aktif.'
      using errcode = '23505', hint = 'QRIS_ACTIVE_CONFLICT';
end;
$fn$;

comment on function public.admin_set_payment_channel_active(uuid, boolean) is
  'Activates or deactivates a payment channel. Deactivating the default clears it. Admins only.';

revoke all on function public.admin_set_payment_channel_active(uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_payment_channel_active(uuid, boolean) to authenticated;

create or replace function public.admin_delete_payment_channel(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_row public.payment_channels;
begin
  perform public.assert_admin();

  select * into v_row from public.payment_channels where id = p_id for update;
  if not found then
    raise exception 'Metode pembayaran tidak ditemukan.'
      using errcode = 'P0002', hint = 'PAYMENT_CHANNEL_NOT_FOUND';
  end if;
  if v_row.is_active then
    raise exception 'Nonaktifkan metode pembayaran sebelum menghapus.'
      using errcode = '22023', hint = 'CHANNEL_ACTIVE';
  end if;
  if exists (select 1 from public.orders o where o.payment_channel_id = p_id) then
    raise exception 'Metode pembayaran sudah dipakai pesanan dan tidak bisa dihapus.'
      using errcode = '22023', hint = 'CHANNEL_IN_USE';
  end if;

  update public.trip_settings
     set default_payment_channel = null
   where id = 1 and default_payment_channel = p_id;

  delete from public.payment_channels where id = p_id;

  return jsonb_build_object(
    'deleted', true,
    'id', p_id,
    'qr_object_path', v_row.qr_object_path
  );
end;
$fn$;

comment on function public.admin_delete_payment_channel(uuid) is
  'Deletes an inactive, unused payment channel and returns its QRIS object path for Storage cleanup. Admins only.';

revoke all on function public.admin_delete_payment_channel(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_delete_payment_channel(uuid) to authenticated;

create or replace function public.admin_set_default_payment_channel(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_row public.payment_channels;
begin
  perform public.assert_admin();

  if p_id is null then
    update public.trip_settings
       set default_payment_channel = null
     where id = 1;
    return jsonb_build_object('default_payment_channel', null);
  end if;

  select * into v_row from public.payment_channels where id = p_id;
  if not found then
    raise exception 'Metode pembayaran tidak ditemukan.'
      using errcode = 'P0002', hint = 'PAYMENT_CHANNEL_NOT_FOUND';
  end if;
  if not v_row.is_active then
    raise exception 'Metode pembayaran harus aktif untuk dijadikan default.'
      using errcode = '22023', hint = 'PAYMENT_DEFAULT_INACTIVE';
  end if;

  update public.trip_settings
     set default_payment_channel = p_id
   where id = 1;

  return jsonb_build_object('default_payment_channel', p_id);
end;
$fn$;

comment on function public.admin_set_default_payment_channel(uuid) is
  'Sets or clears the store-wide default payment channel. Admins only.';

revoke all on function public.admin_set_default_payment_channel(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_default_payment_channel(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 0.38.0 — one-time backfill from the legacy bank list
--
-- Only the two ranked/visible accounts were public before this version. Hidden
-- rows are copied as inactive, so an admin can restore them without exposing a
-- private account. Re-use the bank id, which makes a re-run idempotent and lets
-- an order reference the migrated row. Run only while the channel table is
-- empty, so a later admin edit or delete is never overwritten by a re-run.
-- ----------------------------------------------------------------------------
do $fn$
begin
  if to_regclass('public.bank_accounts') is not null
     and not exists (select 1 from public.payment_channels) then
    insert into public.payment_channels (
      id, kind, provider, label, account_number, account_holder_name,
      is_active, sort_order
    )
    select
      b.id,
      'BANK',
      btrim(b.bank_name),
      btrim(b.bank_name),
      btrim(b.account_number),
      coalesce(nullif(btrim(b.account_holder_name), ''), btrim(b.bank_name)),
      b.selected_rank is not null,
      coalesce(
        b.selected_rank::int,
        100 + row_number() over (
          order by b.selected_rank nulls last, b.bank_name, b.id
        )::int
      )
    from public.bank_accounts b
    on conflict (id) do nothing;

    update public.trip_settings ts
       set default_payment_channel = (
         select b.id from public.bank_accounts b where b.selected_rank = 1
       )
     where ts.id = 1
       and ts.default_payment_channel is null
       and exists (
         select 1 from public.bank_accounts b where b.selected_rank = 1
       );
  end if;
end
$fn$;

create or replace function public.submit_jastip_order(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  c_max_items constant int := 50;
  c_max_qty   constant int := 999;
  c_dp_pct    constant int := 50;

  v_settings   public.trip_settings;
  v_trip_id    uuid;
  v_trip_city  text;
  v_trip_tz    text;
  v_order_tz   text;
  v_scheme     text;
  v_pct        int;
  v_channel_id uuid;
  v_channel    public.payment_channels;
  v_channel_snapshot jsonb;
  v_terms_ok   boolean := false;
  v_terms_ver  text;
  v_name       text;
  v_wa         text;
  v_address    text;
  v_courier    text;
  v_items      jsonb;
  v_elem       jsonb;
  v_pid        uuid;
  v_qty        int;
  v_seen       uuid[] := '{}';
  v_found      int;
  v_locked     int := 0;
  v_row        record;
  v_subtotal   bigint := 0;
  v_total_fee  bigint := 0;
  v_total      bigint := 0;
  v_dp         bigint := 0;
  v_remaining  bigint := 0;
  v_order_id   uuid   := gen_random_uuid();
  v_order_code text;
  v_attempt    int    := 0;
begin
  -- ---- payload validation --------------------------------------------------
  if payload is null or jsonb_typeof(payload) <> 'object' then
    raise exception 'Data pesanan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_name := btrim(coalesce(payload ->> 'customer_name', ''));
  if length(v_name) < 3 or length(v_name) > 100 then
    raise exception 'Nama pemesan harus 3-100 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_wa := public.normalize_wa(payload ->> 'customer_wa');
  if length(v_wa) < 10 or length(v_wa) > 15 then
    raise exception 'Nomor WhatsApp tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_address := btrim(coalesce(payload ->> 'shipping_address', ''));
  if length(v_address) < 10 or length(v_address) > 400 then
    raise exception 'Alamat pengiriman harus 10-400 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_courier := btrim(coalesce(payload ->> 'courier', ''));
  if length(v_courier) < 2 or length(v_courier) > 60 then
    raise exception 'Kurir wajib dipilih.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Two payment options only. A missing key falls back to "DP" so a client
  -- cached before 0.9.0 keeps working; anything else is rejected outright.
  v_scheme := upper(btrim(coalesce(payload ->> 'payment_scheme', 'DP')));
  if v_scheme not in ('DP', 'FULL') then
    raise exception 'Metode pembayaran tidak dikenal.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  v_pct := case when v_scheme = 'FULL' then 100 else c_dp_pct end;

  -- 0.38.0: payment channel is orthogonal to the scheme. Validate the UUID
  -- shape before casting so a junk value never surfaces as a raw 22P02.
  if nullif(btrim(coalesce(payload ->> 'payment_channel_id', '')), '') is not null then
    if (payload ->> 'payment_channel_id')
         !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'Metode pembayaran tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_channel_id := (payload ->> 'payment_channel_id')::uuid;
  end if;

  -- Consent is recorded, not enforced: a client cached before 0.17.0 must still
  -- be able to check out, and the storefront is what requires the checkbox.
  -- Anything that is not an explicit yes leaves both columns null.
  v_terms_ok := lower(btrim(coalesce(payload ->> 'terms_accepted', 'false')))
                in ('true', 't', '1', 'yes');
  if v_terms_ok then
    v_terms_ver := left(nullif(btrim(coalesce(payload ->> 'terms_version', '')), ''), 64);
  end if;

  v_items := payload -> 'items';
  if v_items is null or jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) = 0 then
    raise exception 'Pesanan harus berisi minimal 1 produk.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  if jsonb_array_length(v_items) > c_max_items then
    raise exception 'Maksimal % produk per pesanan.', c_max_items
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- validate every element before casting so we never surface a raw 22P02
  for v_elem in select value from jsonb_array_elements(v_items) loop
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

  -- ---- trip availability ---------------------------------------------------
  select * into v_settings from public.trip_settings where id = 1;
  if not found then
    raise exception 'Pengaturan trip belum dikonfigurasi oleh admin.'
      using errcode = 'P0005', hint = 'TRIP_NOT_CONFIGURED';
  end if;
  if not coalesce(v_settings.is_open, false) then
    raise exception 'Trip sedang ditutup. Silakan cek kembali nanti.'
      using errcode = 'P0004', hint = 'TRIP_CLOSED';
  end if;
  if v_settings.close_date is not null and v_settings.close_date <= now() then
    raise exception 'Batas waktu pemesanan sudah berakhir.'
      using errcode = 'P0004', hint = 'TRIP_CLOSED';
  end if;

  -- ---- payment channel ------------------------------------------------------
  -- Explicit choice wins. Otherwise use the store default when it is active,
  -- then the first active channel. An inactive default is ignored rather than
  -- blocking checkout, because an admin can write trip_settings directly.
  if v_channel_id is not null then
    select * into v_channel
      from public.payment_channels
     where id = v_channel_id;
    if not found then
      raise exception 'Metode pembayaran tidak ditemukan.'
        using errcode = 'P0002', hint = 'PAYMENT_CHANNEL_NOT_FOUND';
    end if;
    if not v_channel.is_active then
      raise exception 'Metode pembayaran sudah tidak aktif.'
        using errcode = '22023', hint = 'PAYMENT_CHANNEL_INACTIVE';
    end if;
  else
    if v_settings.default_payment_channel is not null then
      select * into v_channel
        from public.payment_channels
       where id = v_settings.default_payment_channel
         and is_active;
      if not found then
        v_channel := null;
      end if;
    end if;

    if v_channel.id is null then
      select * into v_channel
        from public.payment_channels
       where is_active
       order by sort_order, created_at, id
       limit 1;
    end if;
  end if;

  if v_channel.id is not null then
    v_channel_id := v_channel.id;
    v_channel_snapshot := jsonb_build_object(
      'id',                  v_channel.id,
      'kind',                v_channel.kind,
      'provider',            v_channel.provider,
      'label',               v_channel.label,
      'account_number',      v_channel.account_number,
      'account_holder_name', v_channel.account_holder_name,
      'qr_image_url',        v_channel.qr_image_url,
      'instructions',        v_channel.instructions
    );
  else
    v_channel_id := null;
    v_channel_snapshot := null;
  end if;

  -- ---- which trip is this? -------------------------------------------------
  -- Every order must belong to a trip: an unattributed order is exactly the
  -- problem this column exists to solve, so refuse rather than store null.
  -- The trip's zone is the order's display zone and the source of the order-code
  -- date prefix; the current setting is only a fallback for a bad row.
  select t.id, t.city, t.timezone into v_trip_id, v_trip_city, v_trip_tz
    from public.trips t
   where t.is_active;

  if v_trip_id is null then
    raise exception 'Pengaturan trip belum dikonfigurasi oleh admin.'
      using errcode = 'P0005', hint = 'TRIP_NOT_CONFIGURED';
  end if;

  v_order_tz := public.safe_timezone(
    coalesce(v_trip_tz, v_settings.admin_timezone)
  );

  -- ---- products must exist and still be on sale ----------------------------
  -- 0.21.0: an archived product is treated like a missing one. A stale cart or
  -- a direct RPC call must not buy a product the admin has retired.
  select count(*) into v_found
    from public.products p
   where p.id = any (v_seen)
     and p.archived_at is null;
  if v_found <> array_length(v_seen, 1) then
    raise exception 'Salah satu produk tidak ditemukan, sudah dihapus, atau tidak tersedia di trip ini.'
      using errcode = 'P0002', hint = 'PRODUCT_NOT_FOUND';
  end if;

  -- ---- reclaim quota held by abandoned orders ------------------------------
  -- Runs before the stock check, so a customer who arrives after a burst of
  -- unpaid orders is not blocked by phantom stock. If this checkout fails, the
  -- whole transaction (sweep included) rolls back, which is fine: the storefront
  -- also calls release_expired_orders() on load, in its own transaction.
  perform public.release_expired_orders();

  -- ---- lock rows (ordered by id -> no deadlocks), price server-side -------
  for v_row in
    select p.id, p.name, p.price, p.jastip_fee, p.quota_available,
           (e.value ->> 'quantity')::int as quantity
      from jsonb_array_elements(v_items) as e (value)
      join public.products p
        on p.id = (e.value ->> 'product_id')::uuid
       and p.archived_at is null
     order by p.id
       for update of p
  loop
    v_locked := v_locked + 1;

    if v_row.quota_available < v_row.quantity then
      raise exception 'Stok "%" tidak mencukupi (tersisa %).',
                      v_row.name, v_row.quota_available
        using errcode = 'P0003', hint = 'OUT_OF_STOCK';
    end if;

    v_subtotal  := v_subtotal  + (v_row.price * v_row.quantity);
    v_total_fee := v_total_fee + (v_row.jastip_fee * v_row.quantity);
  end loop;

  -- A row archived between the count above and the lock would silently drop out
  -- of the join; refuse instead of creating an order with fewer items.
  if v_locked <> array_length(v_seen, 1) then
    raise exception 'Salah satu produk tidak tersedia lagi. Muat ulang halaman.'
      using errcode = 'P0002', hint = 'PRODUCT_NOT_FOUND';
  end if;

  v_total := v_subtotal + v_total_fee;
  if v_total <= 0 then
    raise exception 'Total pesanan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Whole-rupiah arithmetic only. The split lives in order_amounts() so the
  -- checkout, the scheme edit and the item edit cannot disagree: 50% DP is
  -- rounded UP to the nearest Rp 100 (never under-pay) and capped at the total;
  -- 100% is simply the total. js/config.js calcAmountDue() mirrors it.
  select a.dp_amount, a.remaining_amount into v_dp, v_remaining
    from public.order_amounts(v_total, v_scheme) a;

  -- ---- create the order (retry on the unlikely order_code collision) ------
  loop
    v_attempt := v_attempt + 1;
    v_order_code := 'JL'
      || to_char((now() at time zone v_order_tz), 'YYMMDD')
      || '-'
      || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

    begin
      insert into public.orders (
        id, order_code, customer_name, customer_wa, shipping_address, courier,
        total_amount, dp_amount, remaining_amount, payment_scheme, status,
        terms_accepted_at, terms_version,
        trip_id, trip_city, trip_timezone,
        payment_channel_id, payment_channel
      ) values (
        v_order_id, v_order_code, v_name, v_wa, v_address, v_courier,
        v_total, v_dp, v_remaining, v_scheme, 'PENDING_DP',
        case when v_terms_ok then now() else null end, v_terms_ver,
        v_trip_id, v_trip_city, v_order_tz,
        v_channel_id, v_channel_snapshot
      );
      exit;
    exception when unique_violation then
      if v_attempt >= 5 then
        raise exception 'Gagal membuat kode pesanan. Silakan coba lagi.'
          using errcode = '23505', hint = 'ORDER_CODE_FAILED';
      end if;
    end;
  end loop;

  -- ---- persist items and deduct quota -------------------------------------
  for v_row in
    select p.id, p.name, p.price, p.jastip_fee,
           (e.value ->> 'quantity')::int as quantity,
           nullif(btrim(coalesce(e.value ->> 'notes', '')), '') as notes
      from jsonb_array_elements(v_items) as e (value)
      join public.products p on p.id = (e.value ->> 'product_id')::uuid
     order by p.id
  loop
    insert into public.order_items (
      order_id, product_id, quantity, notes, price_at_purchase, fee_at_purchase
    ) values (
      v_order_id, v_row.id, v_row.quantity, v_row.notes, v_row.price, v_row.jastip_fee
    );

    update public.products
       set quota_available = quota_available - v_row.quantity
     where id = v_row.id
       and quota_available >= v_row.quantity;

    if not found then
      raise exception 'Stok "%" tidak mencukupi.', v_row.name
        using errcode = 'P0003', hint = 'OUT_OF_STOCK';
    end if;
  end loop;

  -- ---- status history ------------------------------------------------------
  insert into public.order_events (order_id, from_status, to_status, actor)
  values (v_order_id, null, 'PENDING_DP', null);

  return jsonb_build_object(
    'order_id',         v_order_id,
    'order_code',       v_order_code,
    'customer_name',    v_name,
    'total_amount',     v_total,
    'dp_amount',        v_dp,
    'dp_percentage',    v_pct,
    'remaining_amount', v_remaining,
    'payment_scheme',   v_scheme,
    'payment_channel_id', v_channel_id,
    'payment_channel',  v_channel_snapshot,
    'status',           'PENDING_DP',
    'terms_accepted',   v_terms_ok,
    'terms_version',    v_terms_ver,
    'trip_id',          v_trip_id,
    'trip_city',        v_trip_city,
    'trip_timezone',    v_order_tz
  );

exception
  when others then
    -- Never leak schema/constraint internals to the browser.
    if sqlstate in ('22023', 'P0002', 'P0003', 'P0004', 'P0005', '23505') then
      raise;
    end if;
    raise warning 'submit_jastip_order failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Terjadi kesalahan saat memproses pesanan. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.submit_jastip_order(jsonb) is
  'Atomically creates an order (server-side pricing + quota deduction + optional terms consent). Callable by anon.';

-- Supabase's default privileges hand EXECUTE to anon/authenticated at CREATE
-- time, which `revoke ... from public` does not undo: name the roles explicitly
-- so the ACL is the same on a bare PostgreSQL as it is on Supabase.
revoke all on function public.submit_jastip_order(jsonb)
  from public, anon, authenticated;
grant execute on function public.submit_jastip_order(jsonb) to anon, authenticated;

create or replace function public.lookup_order(p_code text, p_wa text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_code      text;
  v_wa        text;
  v_order     public.orders;
  v_phone_key bigint;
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

  -- Rate-limit before touching the order table. The guard stores hashes only
  -- and returns the phone key so a hit can clear this phone's window.
  v_phone_key := public.lookup_rate_guard(v_wa, public.lookup_client_ip());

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

  -- A successful lookup clears the phone's window; IP attempts stay for the
  -- broader abuse backstop.
  perform public.lookup_rate_reset(v_phone_key);

  return jsonb_build_object(
    'order_code',       v_order.order_code,
    'status',           v_order.status,
    'payment_scheme',   v_order.payment_scheme,
    'payment_channel_id', v_order.payment_channel_id,
    'payment_channel',  v_order.payment_channel,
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
    -- The order's own snapshot, so an old order keeps its zone after a later
    -- trip or a setting change. Fall back to the current setting for pre-0.37
    -- rows; safe_timezone() keeps an invalid value from breaking Intl.
    'trip_timezone', public.safe_timezone(coalesce(
      v_order.trip_timezone,
      (select ts.admin_timezone from public.trip_settings ts where ts.id = 1)
    )),
    -- Legacy key for cached cek.js clients: the current setting, not the order
    -- snapshot. New clients prefer trip_timezone above.
    'admin_timezone', (
      select to_jsonb(ts) ->> 'admin_timezone'
        from public.trip_settings ts where ts.id = 1
    )
  );
end;
$fn$;

comment on function public.lookup_order(text, text) is
  'Customer order status by order_code + WhatsApp number. Returns status, amounts, settlement state, item names/prices, additional fees and purchase receipts with their optional live links, the admin contact, the order''s trip timezone snapshot and the current admin zone only — never customer PII — or null when nothing matches. Callable by anon.';

revoke all on function public.lookup_order(text, text) from public, anon, authenticated;
grant execute on function public.lookup_order(text, text) to anon, authenticated;

