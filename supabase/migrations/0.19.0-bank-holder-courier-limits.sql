-- ============================================================================
--  0.19.0 — bank holder names, account/courier limits, default courier
--
--  1. bank_accounts.account_holder_name is the name printed after "a.n." in
--     transfer details. It is nullable so a 0.18.0 row keeps working; the panel
--     requires it when an account is created or edited.
--
--  2. At most five bank accounts and ten couriers. The guards are triggers so
--     a direct PostgREST write by an admin hits the same wall as the panel.
--
--  3. A displayed bank account cannot be deleted until it is hidden. Deleting
--     an active account would leave the checkout with a bank the admin thought
--     was gone.
--
--  4. trip_settings.default_courier is the courier checkout preselects. The
--     foreign key cascades a rename and restricts a delete, which is what keeps
--     the selected default from disappearing.
--
--  Apply this BEFORE deploying the 0.19.0 frontend. The panel detects missing
--  pieces and shows a note instead of breaking. Safe to re-run.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. Account holder name
-- ----------------------------------------------------------------------------
alter table public.bank_accounts
  add column if not exists account_holder_name text;

alter table public.bank_accounts
  drop constraint if exists bank_accounts_holder_len_chk;
alter table public.bank_accounts
  add constraint bank_accounts_holder_len_chk check (
    account_holder_name is null or length(btrim(account_holder_name)) between 1 and 80
  );

comment on column public.bank_accounts.account_holder_name is
  'Name on the account, printed as "a.n. <name>" in transfer instructions. Null on pre-0.19 rows until edited.';

-- ----------------------------------------------------------------------------
-- 2. Five bank accounts, ten couriers
-- ----------------------------------------------------------------------------
create or replace function public.enforce_bank_account_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  perform pg_advisory_xact_lock(hashtext('jastip.bank_accounts.max_five'));
  if (select count(*) from public.bank_accounts) >= 5 then
    raise exception 'Maksimal 5 rekening bank. Hapus salah satu dulu.'
      using errcode = '22023', hint = 'BANK_LIMIT_REACHED';
  end if;
  return new;
end;
$fn$;

drop trigger if exists bank_accounts_max_five_trg on public.bank_accounts;
create trigger bank_accounts_max_five_trg
  before insert on public.bank_accounts
  for each row execute function public.enforce_bank_account_limit();

create or replace function public.enforce_courier_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  perform pg_advisory_xact_lock(hashtext('jastip.couriers.max_ten'));
  if (select count(*) from public.couriers) >= 10 then
    raise exception 'Maksimal 10 kurir. Hapus salah satu dulu.'
      using errcode = '22023', hint = 'COURIER_LIMIT_REACHED';
  end if;
  return new;
end;
$fn$;

drop trigger if exists couriers_max_ten_trg on public.couriers;
create trigger couriers_max_ten_trg
  before insert on public.couriers
  for each row execute function public.enforce_courier_limit();

-- ----------------------------------------------------------------------------
-- 3. A displayed account must be hidden before it is deleted
-- ----------------------------------------------------------------------------
create or replace function public.guard_bank_account_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if old.selected_rank is not null then
    raise exception 'Rekening yang sedang ditampilkan tidak bisa dihapus. Matikan dulu.'
      using errcode = '22023', hint = 'BANK_ACTIVE';
  end if;
  return old;
end;
$fn$;

drop trigger if exists bank_accounts_no_delete_active_trg on public.bank_accounts;
create trigger bank_accounts_no_delete_active_trg
  before delete on public.bank_accounts
  for each row execute function public.guard_bank_account_delete();

-- ----------------------------------------------------------------------------
-- 4. Default checkout courier
-- ----------------------------------------------------------------------------
alter table public.trip_settings
  add column if not exists default_courier text;

alter table public.trip_settings
  drop constraint if exists trip_settings_default_courier_fk;
alter table public.trip_settings
  add constraint trip_settings_default_courier_fk
  foreign key (default_courier) references public.couriers (name)
  on update cascade on delete restrict;

alter table public.trip_settings
  drop constraint if exists trip_settings_default_courier_len_chk;
alter table public.trip_settings
  add constraint trip_settings_default_courier_len_chk
  check (default_courier is null or length(btrim(default_courier)) between 2 and 60);

comment on column public.trip_settings.default_courier is
  'Optional courier preselected at checkout. Null means the built-in COURIER_DEFAULT.';

commit;

-- ============================================================================
--  Verification (run manually after applying):
--
--    select account_holder_name from public.bank_accounts limit 1;
--    select default_courier from public.trip_settings where id = 1;
--
--    -- the fifth insert succeeds, the sixth raises 22023/BANK_LIMIT_REACHED
--    -- the tenth courier succeeds, the eleventh raises 22023/COURIER_LIMIT_REACHED
--    -- deleting a row with selected_rank not null raises 22023/BANK_ACTIVE
-- ============================================================================
