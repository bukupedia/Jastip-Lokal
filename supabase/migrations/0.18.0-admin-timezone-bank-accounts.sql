-- ============================================================================
--  0.18.0 — admin timezone + selected bank accounts
--
--  1. trip_settings.admin_timezone is the IANA zone the admin panel formats
--     dates in and uses for datetime-local inputs. It defaults to Asia/Jakarta;
--     the browser falls back to that zone when the value is blank, invalid or
--     the column is absent, so a frontend-first deploy cannot blank dates.
--
--  2. public.bank_accounts stores the admin's transfer accounts. selected_rank
--     is 1 or 2 for the accounts shown to buyers and null for hidden ones. A
--     partial unique index enforces "at most two selected" in the database,
--     and admin_set_bank_selection() assigns the ranks atomically in display
--     order. Buyers can read only the selected rows; admins can manage all.
--
--  Apply this BEFORE deploying the 0.18.0 frontend if you want the new fields
--  active immediately. The panel detects each missing object and shows a note
--  instead of breaking, but timezone/bank settings cannot be saved until this
--  runs. The migration is safe to re-run.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. Admin display timezone
-- ----------------------------------------------------------------------------
alter table public.trip_settings
  add column if not exists admin_timezone text not null default 'Asia/Jakarta';

alter table public.trip_settings
  drop constraint if exists trip_settings_timezone_len_chk;
alter table public.trip_settings
  add constraint trip_settings_timezone_len_chk
  check (length(btrim(admin_timezone)) between 1 and 64);

comment on column public.trip_settings.admin_timezone is
  'IANA timezone used by the admin panel for dates and datetime-local inputs. Defaults to Asia/Jakarta.';

-- ----------------------------------------------------------------------------
-- 2. Bank accounts
-- ----------------------------------------------------------------------------
create table if not exists public.bank_accounts (
  id             uuid        primary key default gen_random_uuid(),
  bank_name      text        not null,
  account_number text        not null,
  selected_rank  smallint,
  created_at     timestamptz not null default now(),
  constraint bank_accounts_name_len_chk check (length(btrim(bank_name)) between 1 and 60),
  constraint bank_accounts_number_len_chk check (length(btrim(account_number)) between 4 and 40),
  constraint bank_accounts_rank_chk check (selected_rank is null or selected_rank in (1, 2))
);

create unique index if not exists bank_accounts_selected_rank_idx
  on public.bank_accounts (selected_rank)
  where selected_rank is not null;

comment on table public.bank_accounts is
  'Admin-managed transfer accounts. selected_rank 1/2 marks the at-most-two accounts shown to buyers.';
comment on column public.bank_accounts.selected_rank is
  '1 or 2 for a selected account; null when the account is kept but hidden. A partial unique index enforces the maximum of two.';

alter table public.bank_accounts enable row level security;

drop policy if exists bank_accounts_public_read on public.bank_accounts;
create policy bank_accounts_public_read
  on public.bank_accounts for select
  to anon, authenticated
  using (selected_rank is not null);

drop policy if exists bank_accounts_admin_read on public.bank_accounts;
create policy bank_accounts_admin_read
  on public.bank_accounts for select
  to authenticated
  using (public.is_admin());

drop policy if exists bank_accounts_admin_insert on public.bank_accounts;
create policy bank_accounts_admin_insert
  on public.bank_accounts for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists bank_accounts_admin_update on public.bank_accounts;
create policy bank_accounts_admin_update
  on public.bank_accounts for update
  to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists bank_accounts_admin_delete on public.bank_accounts;
create policy bank_accounts_admin_delete
  on public.bank_accounts for delete
  to authenticated
  using (public.is_admin());

grant select on public.bank_accounts to anon, authenticated;
grant insert, update, delete on public.bank_accounts to authenticated;

-- ----------------------------------------------------------------------------
-- 3. Select up to two accounts, in display order
-- ----------------------------------------------------------------------------
create or replace function public.admin_set_bank_selection(p_ids uuid[] default '{}')
returns setof public.bank_accounts
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_count int := coalesce(array_length(p_ids, 1), 0);
  v_found int;
begin
  perform public.assert_admin();

  if v_count > 2 then
    raise exception 'Maksimal 2 rekening bank yang bisa ditampilkan.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if v_count > 0 then
    select count(*) into v_found
      from public.bank_accounts
     where id = any(p_ids);
    if v_found <> v_count then
      raise exception 'Ada rekening bank yang tidak ditemukan.'
        using errcode = 'P0002', hint = 'BANK_NOT_FOUND';
    end if;
  end if;

  update public.bank_accounts
     set selected_rank = null
   where selected_rank is not null;

  if v_count >= 1 then
    update public.bank_accounts set selected_rank = 1 where id = p_ids[1];
  end if;
  if v_count >= 2 then
    update public.bank_accounts set selected_rank = 2 where id = p_ids[2];
  end if;

  return query
    select b.*
      from public.bank_accounts b
     order by b.selected_rank nulls last, b.bank_name;
end;
$fn$;

comment on function public.admin_set_bank_selection(uuid[]) is
  'Selects up to two bank accounts for buyers, in display order. Admins only.';

revoke all on function public.admin_set_bank_selection(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_bank_selection(uuid[]) to authenticated;

commit;

-- ============================================================================
--  Verification (run manually after applying):
--
--    select admin_timezone from public.trip_settings where id = 1;  -- Asia/Jakarta
--
--    -- anon sees only selected accounts:
--    set role anon;
--    select bank_name, account_number, selected_rank from public.bank_accounts;
--    reset role;
--
--    -- the unique index is the two-account guard:
--    select indexdef from pg_indexes
--     where schemaname = 'public' and indexname = 'bank_accounts_selected_rank_idx';
-- ============================================================================
