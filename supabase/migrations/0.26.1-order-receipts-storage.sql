-- ============================================================================
--  0.26.1 — private Storage bucket for additional-fee receipts
--
--  Run this on Supabase only (PGlite has no `storage` schema). The DB side is
--  0.26.0-order-fee-receipts.sql.
--
--  The bucket is private and has no anon policy on purpose:
--    * the admin panel uploads with a signed-in admin session;
--    * the buyer receives a signed URL stored by admin_set_order_fee_receipt(),
--      which works without any anon Storage policy and cannot be listed.
--
--  Granting anon SELECT here would also let anon list the bucket, which would
--  expose every receipt name. Do not add one.
--
--  Safe to re-run.
-- ============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'order-receipts',
  'order-receipts',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
)
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Admins manage the files. Buyers never touch Storage directly; they only open
-- the signed URL returned by lookup_order().
drop policy if exists order_receipts_admin_read on storage.objects;
create policy order_receipts_admin_read
  on storage.objects for select
  to authenticated
  using (bucket_id = 'order-receipts' and name like 'orders/%' and public.is_admin());

drop policy if exists order_receipts_admin_insert on storage.objects;
create policy order_receipts_admin_insert
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'order-receipts' and name like 'orders/%' and public.is_admin());

drop policy if exists order_receipts_admin_update on storage.objects;
create policy order_receipts_admin_update
  on storage.objects for update
  to authenticated
  using (bucket_id = 'order-receipts' and name like 'orders/%' and public.is_admin())
  with check (bucket_id = 'order-receipts' and name like 'orders/%' and public.is_admin());

drop policy if exists order_receipts_admin_delete on storage.objects;
create policy order_receipts_admin_delete
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'order-receipts' and name like 'orders/%' and public.is_admin());
