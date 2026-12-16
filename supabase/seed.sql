-- ============================================================================
--  JASTIP LOKAL INDONESIA — DEV SEED DATA
--  Run AFTER supabase/schema.sql. Safe to re-run (idempotent upserts).
--  Do NOT run on production unless you really want these demo rows.
-- ============================================================================

insert into public.trip_settings (
  id, destination_city, is_open, close_date, arrival_estimate, dp_percentage,
  admin_whatsapp, footer_tagline, default_payment_scheme, pending_dp_expiry_minutes,
  branding
) values (
  1, 'Bandung', true, now() + interval '10 days',
  'Estimasi tiba di Jakarta: 3 hari setelah order ditutup', 50, '6281234567890',
  'Titip beli produk lokal langsung dari kota tujuan. Bayar DP 50% atau lunas di muka.',
  'DP', 60,
  '{"site_name":"Jastip Lokal Indonesia","header_subtitle":"Indonesia","title_template":"Jastip {city} — {site}","banner_icon":"fa-solid fa-plane-departure","banner_label":"Jastip Spesial","footer_brand":"Jastip Lokal Indonesia","theme":"teal"}'::jsonb
)
on conflict (id) do update set
  destination_city = excluded.destination_city,
  is_open          = excluded.is_open,
  close_date       = excluded.close_date,
  arrival_estimate = excluded.arrival_estimate,
  dp_percentage    = excluded.dp_percentage,
  admin_whatsapp   = excluded.admin_whatsapp,
  footer_tagline   = excluded.footer_tagline,
  default_payment_scheme      = excluded.default_payment_scheme,
  pending_dp_expiry_minutes   = excluded.pending_dp_expiry_minutes,
  branding                    = excluded.branding;

insert into public.products (id, name, category, store_location, price, jastip_fee, quota_available, quota_per_trip, image_url, description)
values
  ('11111111-1111-4111-8111-111111111111', 'Brownies Kukus Amanda',      'Kuliner',    'Kartika Sari Dago',      65000, 10000, 20, 20, null,
   E'Brownies kukus khas Bandung dengan cokelat pekat dan tekstur lembut.\nSatu loyang ukuran 20x10 cm, tahan 3 hari di suhu ruang.'),
  ('22222222-2222-4222-8222-222222222222', 'Bakpia Pathok 25 Isi 10',    'Oleh-oleh',  'Bakpia Pathok 25',       45000, 10000, 15, 15, null,
   'Isi 10 buah per kemasan. Varian kacang hijau, keju, dan cokelat — tulis pilihanmu di catatan pesanan.'),
  ('33333333-3333-4333-8333-333333333333', 'Kaos Oblong Distro Cihampelas', 'Fashion', 'Jl. Cihampelas No. 12', 85000, 15000,  5,  5, null,
   E'Bahan cotton combed 30s, tersedia ukuran M sampai XL.\nSertakan ukuran dan warna pilihan di catatan pesanan.'),
  ('44444444-4444-4444-8444-444444444444', 'Keripik Ma Icih Pedas',      'Kuliner',    'Toko Ma Icih Cihampelas', 32000, 10000, 30, 30, null,
   'Keripik singkong pedas khas Cihampelas. Level pedas 1 sampai 5, tulis level pilihanmu di catatan.'),
  ('55555555-5555-4555-8555-555555555555', 'Wayang Golek Miniatur',      'Kerajinan',  'Sentra Kerajinan Cibiru', 175000, 20000,  3,  3, null,
   E'Wayang golek miniatur kayu, tinggi sekitar 30 cm, buatan pengrajin Cibiru.\nTiap unit sedikit berbeda karena dikerjakan manual.'),
  ('66666666-6666-4666-8666-666666666666', 'Peuyeum Bandung Premium',    'Oleh-oleh',  'Pasar Baru Bandung',      28000, 10000, 25, 25, null,
   'Peuyeum singkong fermentasi, manis sedikit asam. Kemasan 500 gram, paling enak dihabiskan dalam 2 hari.')
on conflict (id) do nothing;
