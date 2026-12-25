-- ============================================================================
--  Jastip Lokal — 0.36.0 lookup_order() rate limiting
--
--  Adds the private lookup_rate_config + lookup_attempts tables, the
--  lookup_client_ip() / lookup_rate_guard() / lookup_rate_reset() helpers, the
--  prune_lookup_attempts() retention job and a rate-limited lookup_order().
--
--  Keys are keyed hashes (per-install seed); no raw phone, IP or code is
--  stored. Over-limit callers get PT429 / RATE_LIMITED (HTTP 429 via PostgREST)
--  with retry_after_seconds in the detail JSON. No pg_sleep.
--
--  Apply before the frontend for the countdown UI; frontend-first is safe (the
--  old function simply never raises 429). Safe to re-run.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- lookup rate limiting (0.36.0)
--
-- Two private tables back a sliding-window limiter for the public lookup:
-- lookup_rate_config holds the per-deployment hash seed and the tunable
-- limits; lookup_attempts holds one row per attempt, keyed by a hash of the
-- normalized phone (and a best-effort hash of the client IP). No raw code,
-- phone or IP is stored. Clients hold no privilege on either table; only
-- lookup_order() (SECURITY DEFINER) writes them through the helpers below.
-- ----------------------------------------------------------------------------
create table if not exists public.lookup_rate_config (
  id              smallint primary key default 1
                  constraint lookup_rate_config_one_row_chk check (id = 1),
  seed            bigint not null default hashtextextended(gen_random_uuid()::text, 0),
  phone_limit     int not null default 20
                  constraint lookup_rate_config_phone_chk check (phone_limit between 1 and 1000),
  ip_limit        int not null default 100
                  constraint lookup_rate_config_ip_chk check (ip_limit between 0 and 10000),
  window_seconds  int not null default 900
                  constraint lookup_rate_config_window_chk check (window_seconds between 30 and 86400),
  retention_hours int not null default 24
                  constraint lookup_rate_config_retention_chk check (retention_hours between 1 and 168),
  constraint lookup_rate_config_retention_window_chk
    check (retention_hours * 3600 >= window_seconds)
);

insert into public.lookup_rate_config (id) values (1)
on conflict (id) do nothing;

create table if not exists public.lookup_attempts (
  id           bigint generated always as identity primary key,
  phone_hash   bigint not null,
  ip_hash      bigint,
  attempted_at timestamptz not null default now()
);

create index if not exists lookup_attempts_phone_idx
  on public.lookup_attempts (phone_hash, attempted_at desc);

create index if not exists lookup_attempts_ip_idx
  on public.lookup_attempts (ip_hash, attempted_at desc)
  where ip_hash is not null;

create index if not exists lookup_attempts_time_idx
  on public.lookup_attempts (attempted_at);

alter table public.lookup_rate_config enable row level security;
alter table public.lookup_attempts enable row level security;

revoke all on table public.lookup_rate_config from public, anon, authenticated, service_role;
revoke all on table public.lookup_attempts from public, anon, authenticated, service_role;

comment on table public.lookup_rate_config is
  'Private 0.36.0 rate-limit config: hash seed and phone/IP window limits for lookup_order(). No client grants.';
comment on table public.lookup_attempts is
  'Private 0.36.0 sliding-window attempts for lookup_order(): hashes only, no raw phone/IP/code. No client grants.';

-- The client IP is best-effort: prefer the proxy-set headers, else the last
-- x-forwarded-for token. A missing or malformed header yields null (phone-only
-- enforcement). This is never exposed to the client.
create or replace function public.lookup_client_ip()
returns text
language plpgsql
stable
set search_path = ''
as $fn$
declare
  v_raw  text;
  v_json jsonb;
  v_ip   text;
begin
  v_raw := current_setting('request.headers', true);
  if v_raw is null or btrim(v_raw) = '' then
    return null;
  end if;

  begin
    v_json := v_raw::jsonb;
  exception
    when others then
      return null;
  end;

  v_ip := nullif(btrim(coalesce(v_json ->> 'cf-connecting-ip',
                                v_json ->> 'x-real-ip')), '');
  if v_ip is null then
    v_ip := nullif(btrim(split_part(coalesce(v_json ->> 'x-forwarded-for', ''), ',', -1)), '');
  end if;
  if v_ip is null or length(v_ip) > 64 then
    return null;
  end if;
  return v_ip;
end;
$fn$;

-- The guard serializes per phone (then per IP), prunes that key's expired rows,
-- checks the sliding window, and inserts the attempt. It raises PT429 (mapped
-- to HTTP 429 by PostgREST) with a JSON detail carrying retry_after_seconds.
-- It deliberately checks before the order query: an over-limit caller never
-- reaches the order table. Returns the phone key so lookup_order() can clear
-- the phone's window on a successful match.
create or replace function public.lookup_rate_guard(p_wa text, p_ip text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_cfg          public.lookup_rate_config;
  v_phone_key    bigint;
  v_ip_key       bigint;
  v_window       interval;
  v_phone_count  int;
  v_ip_count     int;
  v_phone_oldest timestamptz;
  v_ip_oldest    timestamptz;
  v_phone_retry  int := 0;
  v_ip_retry     int := 0;
  v_retry        int;
  v_scope        text;
begin
  if p_wa is null or btrim(p_wa) = '' then
    raise exception 'Nomor WhatsApp tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  select * into v_cfg
    from public.lookup_rate_config
   where id = 1;
  if not found then
    raise exception 'Konfigurasi pembatasan cek pesanan belum tersedia.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
  end if;

  v_phone_key := hashtextextended(p_wa, v_cfg.seed);
  v_ip_key := case
    when p_ip is null or btrim(p_ip) = '' then null
    else hashtextextended(btrim(p_ip), v_cfg.seed)
  end;
  v_window := make_interval(secs => v_cfg.window_seconds);

  perform pg_advisory_xact_lock(v_phone_key);
  if v_ip_key is not null then
    perform pg_advisory_xact_lock(v_ip_key);
  end if;

  delete from public.lookup_attempts
   where phone_hash = v_phone_key
     and attempted_at <= now() - v_window;

  if v_ip_key is not null then
    delete from public.lookup_attempts
     where ip_hash = v_ip_key
       and attempted_at <= now() - v_window;
  end if;

  select count(*), min(attempted_at)
    into v_phone_count, v_phone_oldest
    from public.lookup_attempts
   where phone_hash = v_phone_key
     and attempted_at > now() - v_window;

  if v_ip_key is not null then
    select count(*), min(attempted_at)
      into v_ip_count, v_ip_oldest
      from public.lookup_attempts
     where ip_hash = v_ip_key
       and attempted_at > now() - v_window;
  end if;

  if v_phone_count >= v_cfg.phone_limit then
    v_phone_retry := ceil(extract(epoch from (v_phone_oldest + v_window - now())))::int;
  end if;
  if v_ip_key is not null and v_cfg.ip_limit > 0 and v_ip_count >= v_cfg.ip_limit then
    v_ip_retry := ceil(extract(epoch from (v_ip_oldest + v_window - now())))::int;
  end if;

  if v_phone_retry > 0 or v_ip_retry > 0 then
    v_retry := least(greatest(v_phone_retry, v_ip_retry, 1), v_cfg.window_seconds);
    v_scope := case
      when v_phone_retry > 0 and v_ip_retry > 0 then 'phone+ip'
      when v_phone_retry > 0 then 'phone'
      else 'ip'
    end;

    raise exception 'Terlalu banyak percobaan. Coba lagi dalam % menit.',
      greatest(1, ceil(v_retry / 60.0)::int)
      using errcode = 'PT429',
            hint = 'RATE_LIMITED',
            detail = jsonb_build_object(
              'scope', v_scope,
              'retry_after_seconds', v_retry,
              'window_seconds', v_cfg.window_seconds,
              'limit', case when v_scope = 'ip' then v_cfg.ip_limit else v_cfg.phone_limit end
            )::text;
  end if;

  insert into public.lookup_attempts (phone_hash, ip_hash)
  values (v_phone_key, v_ip_key);

  return v_phone_key;
end;
$fn$;

create or replace function public.lookup_rate_reset(p_phone_key bigint)
returns void
language sql
security definer
set search_path = ''
as $fn$
  delete from public.lookup_attempts where phone_hash = p_phone_key;
$fn$;

create or replace function public.prune_lookup_attempts()
returns integer
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_retention int;
  v_deleted   int;
begin
  select retention_hours into v_retention
    from public.lookup_rate_config
   where id = 1;
  if v_retention is null then
    return 0;
  end if;

  delete from public.lookup_attempts
   where attempted_at < now() - make_interval(hours => v_retention);
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$fn$;

comment on function public.lookup_client_ip() is
  'Best-effort client IP from PostgREST request.headers; null when absent/malformed. Internal only.';
comment on function public.lookup_rate_guard(text, text) is
  'Sliding-window guard for lookup_order(): hashes the phone/IP, raises PT429/RATE_LIMITED over the limit, returns the phone key. Internal only.';
comment on function public.lookup_rate_reset(bigint) is
  'Clears a phone key after a successful lookup. Internal only.';
comment on function public.prune_lookup_attempts() is
  'Deletes lookup_attempts older than lookup_rate_config.retention_hours. Run daily.';

revoke all on function public.lookup_client_ip()
  from public, anon, authenticated, service_role;
revoke all on function public.lookup_rate_guard(text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.lookup_rate_reset(bigint)
  from public, anon, authenticated, service_role;
revoke all on function public.prune_lookup_attempts()
  from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- lookup_order() — rate-limited buyer payload
--
--    A sliding-window guard (0.36.0) runs before the order query and raises
--    PT429 / RATE_LIMITED when the phone (or client IP) is over the limit. A
--    hit clears the phone's window. The signed URL is returned only after the
--    order code and WhatsApp number match. Still no customer_name,
--    shipping_address or customer_wa. An expired link is returned as url =
--    null with expired = true so the page can say so instead of showing a
--    broken link.
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- Verify after apply:
--   select * from public.lookup_rate_config;   -- one row: 20 / 100 / 900 / 24
--   select count(*) from public.lookup_attempts;
--
-- Optional daily retention (pg_cron):
--   select cron.schedule('prune-lookup-attempts', '17 3 * * *',
--                        $$select public.prune_lookup_attempts()$$);
-- ----------------------------------------------------------------------------
