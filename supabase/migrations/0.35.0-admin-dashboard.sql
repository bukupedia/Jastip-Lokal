-- ============================================================================
--  Jastip Lokal — 0.35.0 admin "Ringkasan" dashboard
--
--  Adds public.admin_dashboard(p_trip_id) — one read-only aggregate for the
--  panel's first tab (awaiting DP vs balance due, status counts, DP aging,
--  low/out-of-stock, recent events) — plus the two partial indexes its
--  money/stock reads use.
--
--  Apply before the frontend for day-one metrics; frontend-first is safe (the
--  tab shows the 0.35.0 note and the panel lands on Pesanan). Safe to re-run.
-- ============================================================================

-- ============================================================================
--  0.35.0 — Admin Ringkasan dashboard
--
--  One read-only aggregate for the panel's first tab. It writes nothing and
--  never sweeps; the storefront still owns release_expired_orders().
--
--    * p_trip_id null scopes to every trip; a uuid scopes orders and events to
--      that trip. Stock always describes the live catalogue (archived_at is
--      null), which is what the operator can restock.
--
--    * Money is split so a PENDING_DP order is not counted twice:
--        awaiting_dp = status PENDING_DP              (Σ dp_amount)
--        balance_due = not PENDING_DP/CANCELLED,
--                      settled_at null, remaining > 0 (Σ remaining_amount)
--
--  Anon and non-admins get 42501. Safe to re-run.
-- ============================================================================
create index if not exists orders_balance_due_idx
  on public.orders (trip_id)
  where settled_at is null
    and status not in ('PENDING_DP', 'CANCELLED')
    and remaining_amount > 0;

create index if not exists products_stock_idx
  on public.products (quota_available)
  where archived_at is null;

create or replace function public.admin_dashboard(p_trip_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  c_low_stock   constant int := 3;
  c_aging_list  constant int := 5;
  c_stock_list  constant int := 10;
  c_events_list constant int := 8;

  v_now         timestamptz := now();
  v_expiry      int;
  v_tz          text;
  v_active_trip public.trips;
  v_scope_trip  public.trips;
  v_result      jsonb;
begin
  perform public.assert_admin();

  select coalesce(ts.pending_dp_expiry_minutes, 0)
    into v_expiry
    from public.trip_settings ts
   where ts.id = 1;

  select coalesce(
           (select name from pg_timezone_names
             where name = nullif(to_jsonb(ts) ->> 'admin_timezone', '')),
           'Asia/Jakarta'
         )
    into v_tz
    from public.trip_settings ts
   where ts.id = 1;

  select * into v_active_trip from public.trips t where t.is_active limit 1;
  if p_trip_id is not null then
    select * into v_scope_trip from public.trips t where t.id = p_trip_id;
  end if;

  with scoped as (
    select o.*
      from public.orders o
     where p_trip_id is null or o.trip_id = p_trip_id
  ),
  status_counts as (
    select jsonb_object_agg(s.status, coalesce(c.n, 0)) as obj
      from (values ('PENDING_DP'), ('DP_PAID'), ('PURCHASED'), ('DISIAPKAN'),
                   ('SHIPPED'), ('COMPLETED'), ('CANCELLED')) as s (status)
      left join (
        select o.status, count(*)::int as n
          from scoped o
         group by o.status
      ) c on c.status = s.status
  ),
  money_totals as (
    select
      count(*) filter (where o.status = 'PENDING_DP')::int as awaiting_dp_count,
      coalesce(sum(o.dp_amount) filter (where o.status = 'PENDING_DP'), 0)::bigint
        as awaiting_dp_amount,
      count(*) filter (
        where o.status not in ('PENDING_DP', 'CANCELLED')
          and o.settled_at is null
          and o.remaining_amount > 0
      )::int as balance_due_count,
      coalesce(sum(o.remaining_amount) filter (
        where o.status not in ('PENDING_DP', 'CANCELLED')
          and o.settled_at is null
          and o.remaining_amount > 0
      ), 0)::bigint as balance_due_amount
      from scoped o
  ),
  aging as (
    select
      count(*) filter (
        where v_expiry > 0
          and extract(epoch from (v_now - o.created_at)) / 60 > v_expiry
      )::int as overdue_count,
      coalesce(sum(o.dp_amount) filter (
        where v_expiry > 0
          and extract(epoch from (v_now - o.created_at)) / 60 > v_expiry
      ), 0)::bigint as overdue_amount,
      min(o.created_at) filter (
        where v_expiry > 0
          and extract(epoch from (v_now - o.created_at)) / 60 > v_expiry
      ) as oldest_at
      from scoped o
     where o.status = 'PENDING_DP'
  ),
  aging_list as (
    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'order_code', t.order_code,
                 'created_at', t.created_at,
                 'age_minutes', floor(extract(epoch from (v_now - t.created_at)) / 60)::int,
                 'dp_amount', t.dp_amount
               ) order by t.created_at
             ), '[]'::jsonb) as rows
      from (
        select o.order_code, o.created_at, o.dp_amount
          from scoped o
         where o.status = 'PENDING_DP'
           and v_expiry > 0
           and extract(epoch from (v_now - o.created_at)) / 60 > v_expiry
         order by o.created_at
         limit c_aging_list
      ) t
  ),
  out_count as (
    select count(*)::int as n
      from public.products p
     where p.archived_at is null and p.quota_available = 0
  ),
  out_list as (
    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'id', t.id, 'name', t.name, 'category', t.category,
                 'quota_available', t.quota_available,
                 'quota_per_trip', t.quota_per_trip
               ) order by t.name
             ), '[]'::jsonb) as rows
      from (
        select p.id, p.name, p.category, p.quota_available, p.quota_per_trip
          from public.products p
         where p.archived_at is null and p.quota_available = 0
         order by p.name
         limit c_stock_list
      ) t
  ),
  low_count as (
    select count(*)::int as n
      from public.products p
     where p.archived_at is null
       and p.quota_available > 0
       and p.quota_available <= c_low_stock
  ),
  low_list as (
    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'id', t.id, 'name', t.name, 'category', t.category,
                 'quota_available', t.quota_available,
                 'quota_per_trip', t.quota_per_trip
               ) order by t.quota_available, t.name
             ), '[]'::jsonb) as rows
      from (
        select p.id, p.name, p.category, p.quota_available, p.quota_per_trip
          from public.products p
         where p.archived_at is null
           and p.quota_available > 0
           and p.quota_available <= c_low_stock
         order by p.quota_available, p.name
         limit c_stock_list
      ) t
  ),
  events as (
    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'order_code', t.order_code,
                 'trip_city', t.trip_city,
                 'from_status', t.from_status,
                 'to_status', t.to_status,
                 'actor', t.actor,
                 'created_at', t.created_at
               ) order by t.created_at desc, t.id desc
             ), '[]'::jsonb) as rows
      from (
        select e.id, e.from_status, e.to_status, e.actor, e.created_at,
               o.order_code, o.trip_city
          from public.order_events e
          join public.orders o on o.id = e.order_id
         where p_trip_id is null or o.trip_id = p_trip_id
         order by e.created_at desc, e.id desc
         limit c_events_list
      ) t
  )
  select jsonb_build_object(
    'generated_at', v_now,
    'timezone', v_tz,
    'expiry_minutes', v_expiry,
    'scope', jsonb_build_object(
      'trip_id', p_trip_id,
      'label', case
        when p_trip_id is null then 'Semua trip'
        else coalesce(v_scope_trip.city, 'Trip tidak ditemukan')
      end
    ),
    'active_trip', case
      when v_active_trip.id is null then null
      else jsonb_build_object(
        'id', v_active_trip.id,
        'city', v_active_trip.city,
        'is_open', v_active_trip.is_open,
        'close_date', v_active_trip.close_date
      )
    end,
    'money', jsonb_build_object(
      'awaiting_dp_count', money_totals.awaiting_dp_count,
      'awaiting_dp_amount', money_totals.awaiting_dp_amount,
      'balance_due_count', money_totals.balance_due_count,
      'balance_due_amount', money_totals.balance_due_amount,
      'outstanding_total',
        money_totals.awaiting_dp_amount + money_totals.balance_due_amount
    ),
    'status_counts', status_counts.obj,
    'dp_aging', jsonb_build_object(
      'overdue_count', aging.overdue_count,
      'overdue_amount', aging.overdue_amount,
      'oldest_at', aging.oldest_at,
      'overdue', aging_list.rows
    ),
    'stock', jsonb_build_object(
      'threshold', c_low_stock,
      'out_of_stock_count', out_count.n,
      'low_stock_count', low_count.n,
      'out_of_stock', out_list.rows,
      'low_stock', low_list.rows
    ),
    'recent_events', events.rows
  )
  into v_result
  from status_counts, money_totals, aging, aging_list,
       out_count, out_list, low_count, low_list, events;

  return v_result;
exception
  when others then
    if sqlstate = '42501' then
      raise;
    end if;
    raise warning 'admin_dashboard failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal memuat ringkasan. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_dashboard(uuid) is
  'Read-only admin aggregates for the Ringkasan tab: awaiting DP vs balance due, status counts, DP aging, low/out-of-stock and recent events. Scoped by p_trip_id (null = all trips). Admins only.';

revoke all on function public.admin_dashboard(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_dashboard(uuid) to authenticated;
