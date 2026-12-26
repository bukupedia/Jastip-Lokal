-- ============================================================================
-- 0.39.0 — retire the legacy bank roster (payment-channels D3)
--
-- 0.38.0 copied the ranked bank_accounts into payment_channels and kept the
-- old table as a one-release compatibility layer. This delta finishes the job:
--
--   * copies any bank row whose id is not already a channel, so an account
--     added through the still-visible Bank tab after 0.38 is not lost;
--   * sets the store default from the former rank 1 only when no default
--     exists yet;
--   * drops admin_set_bank_selection(), the table (and with it its indexes,
--     policies, grants and triggers) and the limit/delete-guard helpers.
--
-- The copy uses the same mapping as 0.38.0: selected_rank not null => active,
-- null => inactive. Existing channel rows are never overwritten, so an admin's
-- later edits survive a re-run.
--
-- Safe to re-run. On a database that never applied 0.38.0 it raises
-- PAYMENT_CHANNELS_MISSING and changes nothing.
-- ============================================================================

do $fn$
begin
  if to_regclass('public.payment_channels') is null then
    raise exception 'Jalankan 0.38.0-payment-channels.sql dulu.'
      using errcode = 'P0001', hint = 'PAYMENT_CHANNELS_MISSING';
  end if;
  if to_regclass('public.bank_accounts') is null then
    return;
  end if;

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
      100 + (row_number() over (
        order by b.selected_rank nulls last, b.bank_name, b.id
      ))::int
    )
  from public.bank_accounts b
  where not exists (
    select 1 from public.payment_channels p where p.id = b.id
  );

  if exists (
    select 1 from public.bank_accounts b
    where not exists (
      select 1 from public.payment_channels p where p.id = b.id
    )
  ) then
    raise exception 'Sebagian rekening belum tersalin ke metode pembayaran.'
      using errcode = 'P0001', hint = 'BANK_NOT_MIGRATED';
  end if;

  if not exists (
    select 1 from public.trip_settings where default_payment_channel is not null
  ) then
    update public.trip_settings ts
       set default_payment_channel = (
         select b.id from public.bank_accounts b
          where b.selected_rank = 1
          limit 1
       )
     where ts.id = 1;
  end if;
end
$fn$;

-- admin_set_bank_selection() returns setof public.bank_accounts, so it has to
-- go before the table. Dropping the table also removes its indexes, policies,
-- grants and triggers; there is no FK to bank_accounts anywhere.
drop function if exists public.admin_set_bank_selection(uuid[]);
drop table if exists public.bank_accounts;
drop function if exists public.enforce_bank_account_limit();
drop function if exists public.guard_bank_account_delete();
