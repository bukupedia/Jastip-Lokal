-- ============================================================================
--  0.38.1 — public payment-assets bucket for static QRIS images
--
--  Run this on Supabase only (PGlite has no `storage` schema). The DB side is
--  0.38.0-payment-channels.sql.
--
--  Buyer pages must render the QRIS image without a signed URL, so the bucket is
--  public. Writes stay admin-only. Paths are restricted to qris/% and every
--  object is limited to a 2 MB PNG/JPEG/WebP image.
--
--  Safe to re-run.
-- ============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'payment-assets',
  'payment-assets',
  true,
  2097152,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Public read is intentional: a QRIS image is buyer-facing copy, not a secret.
drop policy if exists payment_assets_public_read on storage.objects;
create policy payment_assets_public_read
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'payment-assets' and name like 'qris/%');

drop policy if exists payment_assets_admin_insert on storage.objects;
create policy payment_assets_admin_insert
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'payment-assets'
    and name like 'qris/%'
    and public.is_admin()
  );

drop policy if exists payment_assets_admin_update on storage.objects;
create policy payment_assets_admin_update
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'payment-assets'
    and name like 'qris/%'
    and public.is_admin()
  )
  with check (
    bucket_id = 'payment-assets'
    and name like 'qris/%'
    and public.is_admin()
  );

drop policy if exists payment_assets_admin_delete on storage.objects;
create policy payment_assets_admin_delete
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'payment-assets'
    and name like 'qris/%'
    and public.is_admin()
  );
