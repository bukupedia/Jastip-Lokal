-- ============================================================================
-- supabase/tests/0.16.0-status-transitions.sql
--
-- Behavioural test for the forward-only rules in apply_order_status(). The JS
-- suite can only assert that the SQL text contains them; this runs them.
--
--   createdb jl_status_test
--   psql -v ON_ERROR_STOP=1 -d jl_status_test -f supabase/tests/0.16.0-status-transitions.sql
--
-- It builds its own stub tables and refuses to run against a database that
-- already has public.orders, so it cannot touch a real project. Every check
-- prints "ok - …" and a failure aborts psql with a non-zero exit code.
-- ============================================================================
\set ON_ERROR_STOP on
\pset pager off

do $$
begin
  if to_regclass('public.orders') is not null then
    raise exception 'This suite needs an empty scratch database, not a live one.';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

create table products (
  id uuid primary key default gen_random_uuid(),
  name text,
  price bigint not null default 0,
  jastip_fee bigint not null default 0,
  quota_available int not null default 0
);

create table orders (
  id uuid primary key default gen_random_uuid(),
  order_code text unique,
  status text not null,
  tracking_number text,
  tracking_url text
);

create table order_items (
  order_id uuid references orders (id) on delete cascade,
  product_id uuid references products (id),
  quantity int not null
);

create table order_events (
  id bigserial primary key,
  order_id uuid,
  from_status text,
  to_status text,
  actor uuid,
  created_at timestamptz not null default now()
);

\ir ../migrations/0.16.0-forward-only-status.sql

create or replace function expect_error(cmd text, want text, label text)
returns void language plpgsql as $$
declare got text;
begin
  begin
    execute cmd;
  exception when others then
    got := sqlstate;
  end;
  if got is null then
    raise exception 'FAIL %: expected %, but the call succeeded', label, want;
  end if;
  if got <> want then
    raise exception 'FAIL %: expected % got %', label, want, got;
  end if;
  raise notice 'ok - % (rejected, %)', label, got;
end $$;

create or replace function expect_ok(cmd text, label text)
returns void language plpgsql as $$
begin
  execute cmd;
  raise notice 'ok - %', label;
exception when others then
  raise exception 'FAIL %: % [%]', label, sqlerrm, sqlstate;
end $$;

-- ---------------------------------------------------------------- fixtures
insert into products (id, name, quota_available) values
  ('11111111-1111-4111-8111-111111111111', 'Peuyeum', 5),
  ('22222222-2222-4222-8222-222222222222', 'Bakpia', 0);

insert into orders (id, order_code, status) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'T-FRESH', 'PENDING_DP'),
  ('aaaaaaaa-0000-4000-8000-000000000002', 'T-SHIPPED', 'SHIPPED'),
  ('aaaaaaaa-0000-4000-8000-000000000003', 'T-DONE', 'COMPLETED'),
  ('aaaaaaaa-0000-4000-8000-000000000005', 'T-NOSTOCK', 'CANCELLED');

insert into order_items (order_id, product_id, quantity) values
  ('aaaaaaaa-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 2),
  ('aaaaaaaa-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 1),
  ('aaaaaaaa-0000-4000-8000-000000000005', '22222222-2222-4222-8222-222222222222', 1);

-- ---------------------------------------------------------------- rank map
do $$
begin
  if public.order_status_rank('PENDING_DP') <> 1 then raise exception 'rank PENDING_DP'; end if;
  if public.order_status_rank('completed') <> 6 then raise exception 'rank must ignore case'; end if;
  if public.order_status_rank('CANCELLED') is not null then raise exception 'rank CANCELLED must be null'; end if;
  if public.order_status_rank(null) is not null then raise exception 'rank null must be null'; end if;
  raise notice 'ok - order_status_rank map';
end $$;

-- ---------------------------------------------------------------- forward
select expect_ok($q$ select public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000001','DP_PAID',null) $q$,
                 'PENDING_DP -> DP_PAID moves forward');
select expect_ok($q$ select public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000001','SHIPPED',null,'RESI1','https://track/x') $q$,
                 'DP_PAID -> SHIPPED may skip steps');

-- ---------------------------------------------------------------- backwards
select expect_error($q$ select public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000002','PURCHASED',null) $q$,
                    '22023', 'SHIPPED -> PURCHASED is refused');
select expect_error($q$ select public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000003','PENDING_DP',null) $q$,
                    '22023', 'COMPLETED -> PENDING_DP is refused (the sweeper trap)');
select expect_error($q$ select public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000001','DP_PAID',null) $q$,
                    '22023', 'SHIPPED -> DP_PAID is refused');
select expect_error($q$ select public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000003','SHIPPED',null,'RESI2',null) $q$,
                    '22023', 'a backwards move stays refused even when tracking is supplied');

-- ---------------------------------------------------------------- tracking
do $$
declare r jsonb;
begin
  r := public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000002','SHIPPED',null,'RESI-EDIT',null);
  if (r ->> 'changed')::boolean is not true then raise exception 'same status + tracking must change'; end if;
  if r ->> 'tracking_number' <> 'RESI-EDIT' then raise exception 'tracking not stored'; end if;

  r := public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000002','SHIPPED',null);
  if (r ->> 'changed')::boolean is not false then raise exception 'same status alone must be a no-op'; end if;
  raise notice 'ok - same status stays a tracking-only edit';
end $$;

select expect_error($q$ select public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000001','COMPLETED',null,'x','javascript:alert(1)') $q$,
                    '22023', 'javascript: tracking link is refused');
select expect_ok($q$ select public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000001','COMPLETED',null) $q$,
                 'DP_PAID -> COMPLETED');

-- ---------------------------------------------------------------- cancel
do $$
declare q int;
begin
  perform public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000002','CANCELLED',null);
  select quota_available into q from products where name = 'Peuyeum';
  if q <> 7 then raise exception 'cancel must return 2 units, got %', q; end if;
  raise notice 'ok - cancel returns quota (5 -> 7)';
end $$;

do $$
declare q int; r jsonb;
begin
  r := public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000002','CANCELLED',null);
  if (r ->> 'changed')::boolean is not false then raise exception 'double cancel must be a no-op'; end if;
  select quota_available into q from products where name = 'Peuyeum';
  if q <> 7 then raise exception 'double cancel refunded twice: %', q; end if;
  raise notice 'ok - cancelling twice does not refund twice';
end $$;

-- ---------------------------------------------------------------- revive
select expect_error($q$ select public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000002','PENDING_DP',null) $q$,
                    '22023', 'revive to PENDING_DP is refused');
do $$
declare q int;
begin
  perform public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000002','DP_PAID',null);
  select quota_available into q from products where name = 'Peuyeum';
  if q <> 5 then raise exception 'revive must reserve 2 units again, got %', q; end if;
  raise notice 'ok - revive reserves quota again (7 -> 5)';
end $$;

select expect_error($q$ select public.apply_order_status('aaaaaaaa-0000-4000-8000-000000000005','DP_PAID',null) $q$,
                    'P0003', 'revive with no stock is refused');
do $$
declare q int;
begin
  select quota_available into q from products where name = 'Bakpia';
  if q <> 0 then raise exception 'a failed revive left quota at %', q; end if;
  raise notice 'ok - failed revive leaves quota untouched';
end $$;

-- ---------------------------------------------------------------- audit trail
do $$
declare n int;
begin
  select count(*) into n from order_events;
  if n <> 5 then raise exception 'expected 5 audit rows, found %', n; end if;
  raise notice 'ok - every accepted move wrote an order_events row (% rows)', n;
  raise notice 'ALL STATUS TRANSITION CHECKS PASSED';
end $$;
