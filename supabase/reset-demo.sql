-- ============================================================================
--  JASTIP LOKAL INDONESIA — DEMO RESET
--  Run this in the Supabase SQL Editor before supabase/seed.sql when you want
--  a clean demo slate.
--
--  It removes every app/demo row but deliberately leaves auth.users and
--  public.admins alone, so the staging accounts (admin-test@example.com and
--  user01@example.com) keep working and the admin stays an admin.
--
--  Order matters: children before parents, and trip_settings before couriers
--  because trip_settings.default_courier references couriers(name).
-- ============================================================================

begin;

-- Rate-limit attempts are ephemeral demo data. The lookup_rate_config row stays
-- so the per-install hash seed (and any tuned limits) survive a reset.
delete from public.lookup_attempts;

-- Receipts and audit history first (the FK cascades would handle them, but an
-- explicit order makes a partial run easy to reason about).
delete from public.order_fee_receipts;
delete from public.order_purchase_receipts;
delete from public.order_edits;
delete from public.order_events;
delete from public.order_fees;
delete from public.order_items;
delete from public.orders;

-- order_items references products with ON DELETE RESTRICT, so orders go first.
delete from public.products;

-- Payment channels are the buyer-facing destinations. The default references
-- one with ON DELETE SET NULL, but clearing it first keeps the reset explicit.
update public.trip_settings set default_payment_channel = null;
delete from public.payment_channels;

-- products.trip_id and orders.trip_id reference trips with ON DELETE RESTRICT.
delete from public.trips;

-- trip_settings.default_courier references couriers(name) with ON DELETE
-- RESTRICT, so the singleton has to go before the courier list.
delete from public.trip_settings;

delete from public.couriers;
delete from public.categories;

-- Optional: the private bucket's object rows are metadata only. Uncomment in a
-- project where the storage schema exists if you also want the demo files gone.
-- delete from storage.objects where bucket_id = 'order-receipts';

-- Identity columns on the two append-only history tables start over, so a fresh
-- seed numbers its events and edits from 1.
alter table public.order_events alter column id restart with 1;
alter table public.order_edits  alter column id restart with 1;

commit;
