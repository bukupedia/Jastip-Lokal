-- ============================================================================
--  0.22.0 — trip search/pagination, trip archive, recent-trip index
--
--  Trips grow one per event. The panel used to load every row and rebuild two
--  native selects from it, which silently truncates at the PostgREST row cap
--  and becomes unusable long before Postgres cares. This delta moves the trip
--  list to one page at a time:
--
--    1. admin_list_trips(search, limit, offset, include_archived) with the
--       order/product counts the Trips list shows,
--    2. admin_set_trip_archive(trip_id, archived) so old trips can be hidden
--       from the pickers without deleting order history,
--    3. a partial index for the common "recent, non-archived" read.
--
--  The active trip is always returned even when include_archived is false, and
--  it cannot be archived: starting a new trip is what archives it.
--
--  A frontend-first deploy is safe: the panel falls back to the old unbounded
--  select when these functions are missing, and the archive button uses a
--  direct UPDATE (trips.archived_at has existed since 0.11.0).
--  Safe to re-run.
-- ============================================================================

begin;

create index if not exists trips_recent_idx
  on public.trips (created_at desc)
  where archived_at is null;

create or replace function public.admin_list_trips(
  p_search           text    default null,
  p_limit            int     default 50,
  p_offset           int     default 0,
  p_include_archived boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_search text;
  v_limit  int;
  v_offset int;
  v_total  int;
  v_rows   jsonb;
begin
  perform public.assert_admin();

  v_search := nullif(btrim(coalesce(p_search, '')), '');
  v_limit  := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset := greatest(coalesce(p_offset, 0), 0);

  select count(*) into v_total
    from public.trips t
   where (p_include_archived or t.archived_at is null or t.is_active)
     and (v_search is null or t.city ilike '%' || v_search || '%');

  select coalesce(
           jsonb_agg(to_jsonb(x) order by x.is_active desc, x.created_at desc),
           '[]'::jsonb
         )
    into v_rows
    from (
      select t.id,
             t.city,
             t.close_date,
             t.arrival_estimate,
             t.is_open,
             t.is_active,
             t.created_at,
             t.archived_at,
             (select count(*) from public.orders o where o.trip_id = t.id)   as order_count,
             (select count(*) from public.products p where p.trip_id = t.id) as product_count
        from public.trips t
       where (p_include_archived or t.archived_at is null or t.is_active)
         and (v_search is null or t.city ilike '%' || v_search || '%')
       order by t.is_active desc, t.created_at desc
       limit v_limit offset v_offset
    ) x;

  return jsonb_build_object('rows', v_rows, 'total', v_total);
end;
$fn$;

comment on function public.admin_list_trips(text, int, int, boolean) is
  'One page of trips with order/product counts. include_archived=false hides archived rows but keeps the active trip. Admins only.';

revoke all on function public.admin_list_trips(text, int, int, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_list_trips(text, int, int, boolean) to authenticated;

create or replace function public.admin_set_trip_archive(
  p_trip_id  uuid,
  p_archived boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_trip public.trips;
begin
  perform public.assert_admin();

  if p_trip_id is null then
    raise exception 'Trip tidak ditemukan.'
      using errcode = 'P0002', hint = 'TRIP_NOT_FOUND';
  end if;

  select * into v_trip from public.trips where id = p_trip_id for update;
  if not found then
    raise exception 'Trip tidak ditemukan.'
      using errcode = 'P0002', hint = 'TRIP_NOT_FOUND';
  end if;

  if v_trip.is_active and coalesce(p_archived, false) then
    raise exception 'Trip aktif tidak bisa diarsipkan. Mulai trip baru untuk mengarsipkannya.'
      using errcode = '22023', hint = 'TRIP_ACTIVE';
  end if;

  update public.trips
     set archived_at = case when coalesce(p_archived, false) then now() else null end
   where id = p_trip_id
   returning * into v_trip;

  return jsonb_build_object(
    'id', v_trip.id,
    'city', v_trip.city,
    'is_active', v_trip.is_active,
    'archived_at', v_trip.archived_at
  );
end;
$fn$;

comment on function public.admin_set_trip_archive(uuid, boolean) is
  'Marks a non-active trip archived or restores it. The active trip cannot be archived. Admins only.';

revoke all on function public.admin_set_trip_archive(uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_trip_archive(uuid, boolean) to authenticated;

commit;
