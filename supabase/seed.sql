-- ============================================================================
--  JASTIP LOKAL INDONESIA — COMPREHENSIVE DEMO SEED
--  Run AFTER supabase/schema.sql. Safe to re-run (idempotent demo upserts).
--  Do NOT run on production unless you really want these demo rows.
--
--  Clean slate:
--    1. Run supabase/reset-demo.sql in the SQL Editor. It removes app/demo
--       rows but keeps auth.users and public.admins.
--    2. Run this file.
--
--  Staging accounts: this file never inserts into auth.users and never deletes
--  public.admins. If admin-test@example.com exists in auth.users it is ensured
--  in public.admins; user01@example.com is left untouched.
--
--  What the dataset demonstrates:
--    * 5 trips: active Bali (WITA), upcoming Tokyo (JST), closed Kupang (WIT),
--      archived Bandung (WIB), archived Surabaya (WIB).
--    * 21 products across all four categories, with full/low/sold-out quotas,
--      descriptions, active and archived rows, and products tagged per trip.
--    * 12 orders covering every status, FULL and DP schemes, settled and
--      unsettled balances, regular and manual couriers, tracking numbers,
--      additional fees, order edits, status events, terms consent and receipts.
--    * A branded storefront (navy preset), two selected bank accounts and a
--      default courier.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 0. Temp staging tables (dropped automatically at commit)
-- ----------------------------------------------------------------------------
drop table if exists _seed_admin;
create temp table _seed_admin on commit drop as
select u.id
  from auth.users u
 where lower(u.email) = 'admin-test@example.com'
 limit 1;

drop table if exists _seed_orders;
create temp table _seed_orders (
  id               uuid primary key,
  order_code       text not null,
  trip_id          uuid not null,
  trip_city        text not null,
  customer_name    text not null,
  customer_wa      text not null,
  shipping_address text not null,
  courier          text not null,
  payment_scheme   text not null,
  status           text not null,
  progress_status  text not null,
  tracking_number  text,
  tracking_url     text,
  terms_accepted   boolean not null default true,
  terms_version    text,
  settled          boolean not null default false,
  created_at       timestamptz not null
) on commit drop;

drop table if exists _seed_items;
create temp table _seed_items (
  order_id   uuid not null,
  product_id uuid not null,
  quantity   int  not null,
  notes      text
) on commit drop;

drop table if exists _seed_fees;
create temp table _seed_fees (
  id       uuid primary key,
  order_id uuid not null,
  label    text not null,
  amount   bigint not null
) on commit drop;

-- ----------------------------------------------------------------------------
-- 1. The demo owns the active-trip pointer. Other trips stay, just inactive.
--    (The partial unique index trips_one_active_idx allows exactly one active.)
-- ----------------------------------------------------------------------------
update public.trips
   set is_active = false,
       is_open   = false
 where is_active;

-- Remove only the demo orders this file owns; FK cascades clear their children.
delete from public.orders
 where id in (
   'c1000000-0000-4000-8000-000000000001',
   'c1000000-0000-4000-8000-000000000002',
   'c1000000-0000-4000-8000-000000000003',
   'c1000000-0000-4000-8000-000000000004',
   'c1000000-0000-4000-8000-000000000005',
   'c1000000-0000-4000-8000-000000000006',
   'c1000000-0000-4000-8000-000000000007',
   'c1000000-0000-4000-8000-000000000008',
   'c1000000-0000-4000-8000-000000000009',
   'c1000000-0000-4000-8000-000000000010',
   'c1000000-0000-4000-8000-000000000011',
   'c1000000-0000-4000-8000-000000000012'
 );

-- ----------------------------------------------------------------------------
-- 2. Categories and couriers (the lists the admin may edit)
-- ----------------------------------------------------------------------------
insert into public.categories (name) values
  ('Kuliner'), ('Oleh-oleh'), ('Fashion'), ('Kerajinan')
on conflict (name) do nothing;

-- Guarded like schema.sql: a project already at the ten-courier limit can still
-- re-run this file without hitting COURIER_LIMIT_REACHED.
insert into public.couriers (name)
select v.name
from (values
  ('GoSend'),
  ('Grab Express'),
  ('J&T'),
  ('JNE'),
  ('Lalamove'),
  ('Paxel'),
  ('Tanpa kurir (Ambil sendiri)'),
  ('Tanpa kurir (Diantar langsung)')
) as v(name)
where not exists (select 1 from public.couriers c where c.name = v.name)
  and (select count(*) from public.couriers) < 10;

-- ----------------------------------------------------------------------------
-- 3. Payment channels: two active banks, plus inactive e-wallet and QRIS rows
--    so the demo covers all three kinds. Fixed ids match the retired bank seed,
--    so a database that ran the 0.38 backfill updates the same rows.
-- ----------------------------------------------------------------------------
insert into public.payment_channels (
  id, kind, provider, label, account_number, account_holder_name,
  qr_object_path, qr_image_url, instructions, is_active, sort_order
) values
  ('f1000000-0000-4000-8000-000000000001', 'BANK', 'BCA',
   'Transfer BCA', '1234567890', 'Jastip Lokal Bali', null, null, null, true, 1),
  ('f1000000-0000-4000-8000-000000000002', 'BANK', 'Mandiri',
   'Transfer Mandiri', '9876543210', 'Jastip Lokal Bali', null, null, null, true, 2),
  ('f1000000-0000-4000-8000-000000000003', 'EWALLET', 'GoPay',
   'GoPay Demo', '081234567890', 'Jastip Lokal Bali', null, null,
   'Kirim ke nomor GoPay di atas, lalu simpan bukti pembayaran.', false, 100),
  ('f1000000-0000-4000-8000-000000000004', 'QRIS', 'QRIS Demo',
   'QRIS Demo', null, null, null,
   'https://placehold.co/600x600/png?text=QRIS+Demo',
   'Scan gambar QRIS ini, lalu simpan bukti pembayaran.', false, 101)
on conflict (id) do update set
  kind               = excluded.kind,
  provider           = excluded.provider,
  label              = excluded.label,
  account_number     = excluded.account_number,
  account_holder_name = excluded.account_holder_name,
  qr_object_path     = excluded.qr_object_path,
  qr_image_url       = excluded.qr_image_url,
  instructions       = excluded.instructions,
  is_active          = excluded.is_active,
  sort_order         = excluded.sort_order,
  updated_at         = now();

-- ----------------------------------------------------------------------------
-- 4. Trips: one active, one upcoming, one closed, two archived.
--    Each trip carries its own display zone; trip_settings.admin_timezone is the
--    active Bali trip's mirror (WITA).
-- ----------------------------------------------------------------------------
insert into public.trips (id, city, timezone, close_date, arrival_estimate, is_open, is_active, created_at, archived_at) values
  ('a1000000-0000-4000-8000-000000000001', 'Bali', 'Asia/Makassar',
   now() + interval '14 days', 'Estimasi tiba: 3 hari setelah PO ditutup (WITA)',
   true, true, now() - interval '2 days', null),
  ('a1000000-0000-4000-8000-000000000002', 'Tokyo', 'Asia/Tokyo',
   now() + interval '45 days', 'Estimasi tiba: 7 hari setelah PO ditutup (JST)',
   false, false, now() - interval '1 day', null),
  ('a1000000-0000-4000-8000-000000000003', 'Kupang', 'Asia/Jayapura',
   now() - interval '20 days', 'Estimasi tiba: 4 hari setelah PO ditutup (WIT)',
   false, false, now() - interval '40 days', null),
  ('a1000000-0000-4000-8000-000000000004', 'Bandung', 'Asia/Jakarta',
   now() - interval '70 days', 'Estimasi tiba: 2 hari setelah PO ditutup (WIB)',
   false, false, now() - interval '90 days', now() - interval '60 days'),
  ('a1000000-0000-4000-8000-000000000005', 'Surabaya', 'Asia/Jakarta',
   now() - interval '130 days', 'Estimasi tiba: 2 hari setelah PO ditutup (WIB)',
   false, false, now() - interval '150 days', now() - interval '120 days')
on conflict (id) do update set
  city             = excluded.city,
  timezone         = excluded.timezone,
  close_date       = excluded.close_date,
  arrival_estimate = excluded.arrival_estimate,
  is_open          = excluded.is_open,
  is_active        = excluded.is_active,
  created_at       = excluded.created_at,
  archived_at      = excluded.archived_at;

-- ----------------------------------------------------------------------------
-- 5. Products: active Bali catalogue plus archived rows for every other trip.
--    quota_available is the snapshot AFTER the seeded orders; cancelling a
--    seeded order in the panel returns stock on top of it.
-- ----------------------------------------------------------------------------
insert into public.products (
  id, name, category, store_location, price, jastip_fee,
  quota_available, quota_per_trip, image_url, description, archived_at, trip_id
) values
  -- Active Bali trip: full, low, sold out and one archived row.
  ('b1000000-0000-4000-8000-000000000001', 'Pie Susu Bali Asli', 'Kuliner',
   'Toko Pie Susu Kuta', 45000, 10000, 37, 40, null,
   'Pie susu mini dengan isi krim susu manis dan kulit renyah. Satu kotak berisi 10 buah. Cocok untuk oleh-oleh keluarga.',
   null, 'a1000000-0000-4000-8000-000000000001'),
  ('b1000000-0000-4000-8000-000000000002', 'Kopi Bali Kintamani 250g', 'Kuliner',
   'Kopi Kintamani Ubud', 65000, 12000, 17, 20, null,
   'Kopi arabika Kintamani single origin, sangrai medium. Kemasan 250 gram, sudah digiling atau biji utuh sesuai catatan.',
   null, 'a1000000-0000-4000-8000-000000000001'),
  ('b1000000-0000-4000-8000-000000000003', 'Batik Bali Motif Ukir', 'Fashion',
   'Batik Semarapura', 185000, 25000, 0, 8, null,
   'Batik tulis motif ukir khas Bali. Bahan katun primisima, ukuran 2x1 meter. Warna dan motif dapat berbeda sedikit karena tulis tangan.',
   null, 'a1000000-0000-4000-8000-000000000001'),
  ('b1000000-0000-4000-8000-000000000004', 'Ukiran Kayu Patung Garuda', 'Kerajinan',
   'Ukir Kayu Mas', 275000, 30000, 3, 4, null,
   'Patung Garuda ukiran kayu jati, tinggi sekitar 35 cm. Dikerjakan pengrajin Mas, tiap unit punya karakter kayu berbeda.',
   null, 'a1000000-0000-4000-8000-000000000001'),
  ('b1000000-0000-4000-8000-000000000005', 'Sandal Kulit Canggu', 'Fashion',
   'Canggu Leather', 95000, 15000, 11, 12, null,
   'Sandal kulit sapi asli buatan Canggu. Tersedia ukuran 38-44. Tulis ukuran dan warna di catatan pesanan.',
   null, 'a1000000-0000-4000-8000-000000000001'),
  ('b1000000-0000-4000-8000-000000000006', 'Lempeng Pisang Bali', 'Kuliner',
   'Pasar Gianyar', 25000, 8000, 27, 30, null,
   'Lempeng pisang bakar khas Gianyar, manis dan sedikit gurih. Kemasan 5 keping, paling enak dimakan hangat.',
   null, 'a1000000-0000-4000-8000-000000000001'),
  ('b1000000-0000-4000-8000-000000000007', 'Kain Endek Tenun', 'Fashion',
   'Tenun Endek Klungkung', 220000, 30000, 5, 6, null,
   'Kain endek tenun Klungkung, pewarna alami. Ukuran 2x1 meter. Motif dan warna tergantung stok pengrajin.',
   null, 'a1000000-0000-4000-8000-000000000001'),
  ('b1000000-0000-4000-8000-000000000008', 'Minyak Kelapa Bali 100ml', 'Oleh-oleh',
   'Pasar Ubud', 38000, 9000, 45, 50, null,
   'Minyak kelapa murni cold-pressed dari Ubud. Botol 100 ml, cocok untuk masak atau perawatan kulit.',
   null, 'a1000000-0000-4000-8000-000000000001'),
  ('b1000000-0000-4000-8000-000000000009', 'Bokor Perak Celuk', 'Kerajinan',
   'Perak Celuk', 450000, 50000, 2, 2, null,
   'Bokor perak buatan Celuk dengan ukiran tradisional. Tinggi sekitar 15 cm, berat sekitar 250 gram. Termasuk kotak kayu.',
   null, 'a1000000-0000-4000-8000-000000000001'),
  ('b1000000-0000-4000-8000-000000000010', 'Kue Klepon Bali', 'Kuliner',
   'Pasar Badung', 20000, 8000, 25, 25, null,
   'Klepon Bali isi gula merah, taburan kelapa parut. Kemasan 10 buah. Tahan 1 hari di suhu ruang.',
   now() - interval '1 day', 'a1000000-0000-4000-8000-000000000001'),

  -- Archived Bandung trip.
  ('b1000000-0000-4000-8000-000000000011', 'Brownies Kukus Amanda', 'Kuliner',
   'Kartika Sari Dago', 65000, 10000, 19, 20, null,
   'Brownies kukus khas Bandung dengan cokelat pekat dan tekstur lembut. Satu loyang ukuran 20x10 cm, tahan 3 hari.',
   now() - interval '60 days', 'a1000000-0000-4000-8000-000000000004'),
  ('b1000000-0000-4000-8000-000000000012', 'Bakpia Pathok 25 Isi 10', 'Oleh-oleh',
   'Bakpia Pathok 25', 45000, 10000, 13, 15, null,
   'Bakpia Pathok isi 10 buah. Varian kacang hijau, keju, dan cokelat. Tulis pilihan rasa di catatan pesanan.',
   now() - interval '60 days', 'a1000000-0000-4000-8000-000000000004'),
  ('b1000000-0000-4000-8000-000000000013', 'Kaos Oblong Distro Cihampelas', 'Fashion',
   'Cihampelas Walk', 85000, 15000, 5, 5, null,
   'Kaos oblong cotton combed 30s dari distro Cihampelas. Ukuran M sampai XL. Sertakan ukuran dan warna.',
   now() - interval '60 days', 'a1000000-0000-4000-8000-000000000004'),
  ('b1000000-0000-4000-8000-000000000014', 'Wayang Golek Miniatur', 'Kerajinan',
   'Sentra Cibiru', 175000, 20000, 3, 3, null,
   'Wayang golek miniatur kayu, tinggi sekitar 30 cm, buatan pengrajin Cibiru. Tiap unit sedikit berbeda karena manual.',
   now() - interval '60 days', 'a1000000-0000-4000-8000-000000000004'),
  ('b1000000-0000-4000-8000-000000000015', 'Keripik Ma Icih Pedas', 'Kuliner',
   'Ma Icih Cihampelas', 32000, 10000, 30, 30, null,
   'Keripik singkong pedas khas Cihampelas. Level pedas 1 sampai 5, tulis level pilihanmu di catatan.',
   now() - interval '60 days', 'a1000000-0000-4000-8000-000000000004'),

  -- Closed Kupang trip.
  ('b1000000-0000-4000-8000-000000000016', 'Tenun Ikat Kupang', 'Kerajinan',
   'Tenun Ikat Oebelo', 350000, 40000, 4, 5, null,
   'Tenun ikat Kupang motif tradisional, pewarna alami. Ukuran 2x1 meter. Warna tergantung stok penenun.',
   now() - interval '20 days', 'a1000000-0000-4000-8000-000000000003'),
  ('b1000000-0000-4000-8000-000000000017', 'Kopi Timor 250g', 'Kuliner',
   'Kopi Timor Leste', 55000, 10000, 20, 20, null,
   'Kopi Timor arabika, sangrai medium. Kemasan 250 gram, aroma kuat dengan sedikit rasa rempah.',
   now() - interval '20 days', 'a1000000-0000-4000-8000-000000000003'),

  -- Upcoming Tokyo trip (archived so the storefront stays on Bali).
  ('b1000000-0000-4000-8000-000000000018', 'Tokyo Banana 8pcs', 'Kuliner',
   'Tokyo Station', 120000, 20000, 10, 10, null,
   'Tokyo Banana isi krim pisang, kotak 8 buah. Oleh-oleh khas Tokyo, tahan sekitar 7 hari.',
   now() - interval '1 day', 'a1000000-0000-4000-8000-000000000002'),
  ('b1000000-0000-4000-8000-000000000019', 'Matcha Kit Kat 12pcs', 'Oleh-oleh',
   'Don Quijote Shibuya', 85000, 15000, 20, 20, null,
   'Matcha Kit Kat edisi Jepang, isi 12 batang. Rasa matcha pekat, cocok untuk oleh-oleh.',
   now() - interval '1 day', 'a1000000-0000-4000-8000-000000000002'),

  -- Archived Surabaya trip.
  ('b1000000-0000-4000-8000-000000000020', 'Sate Klopo Surabaya Frozen', 'Kuliner',
   'Pasar Wonokromo', 48000, 12000, 0, 10, null,
   'Sate klopo frozen khas Surabaya, isi 10 tusuk. Simpan di freezer, goreng atau bakar sebelum disajikan.',
   now() - interval '120 days', 'a1000000-0000-4000-8000-000000000005'),
  ('b1000000-0000-4000-8000-000000000021', 'Tas Kulit Tanggulangin', 'Fashion',
   'Tanggulangin Sidoarjo', 210000, 25000, 0, 4, null,
   'Tas kulit asli Tanggulangin, ukuran sedang. Warna dan model tergantung stok pengrajin.',
   now() - interval '120 days', 'a1000000-0000-4000-8000-000000000005')
on conflict (id) do update set
  name             = excluded.name,
  category         = excluded.category,
  store_location   = excluded.store_location,
  price            = excluded.price,
  jastip_fee       = excluded.jastip_fee,
  quota_available  = excluded.quota_available,
  quota_per_trip   = excluded.quota_per_trip,
  image_url        = excluded.image_url,
  description      = excluded.description,
  archived_at      = excluded.archived_at,
  trip_id          = excluded.trip_id;

-- Spread created_at so the Produk tab's Terbaru/Terlama sorts are meaningful.
-- P01 is the oldest row, P21 the newest.
update public.products p
   set created_at = now() - (21 - right(p.id::text, 2)::int) * interval '1 day'
 where p.id::text like 'b1000000-0000-4000-8000-0000000000%';

-- ----------------------------------------------------------------------------
-- 6. Settings singleton: mirrors the active Bali trip and carries the demo
--    branding, templates, timezone (WITA) and terms consent text.
--    'DP', 60 is intentionally adjacent — tests/regression.test.mjs checks it.
-- ----------------------------------------------------------------------------
insert into public.trip_settings (
  id, destination_city, is_open, close_date, arrival_estimate, dp_percentage,
  admin_whatsapp, footer_tagline, default_payment_scheme, pending_dp_expiry_minutes,
  message_templates, terms_text, admin_timezone, branding, default_courier,
  default_payment_channel
)
select
  1, t.city, t.is_open, t.close_date, t.arrival_estimate, 50,
  '6281234567890',
  'Demo data: Bali, Bandung, Kupang, Tokyo, dan Surabaya. Titip beli produk lokal langsung dari kota tujuan.',
  'DP', 60,
  $templates${
    "confirmed": "Halo {{nama}}, pesanan {{kode}} sudah masuk. Total {{total}}, dibayar sekarang {{dibayar}}. Bayar lewat {{metode_pembayaran}} ya. Terima kasih!",
    "shipped": "Halo {{nama}}, paket {{kode}} sudah dikirim via {{kurir}}. Resi: {{resi}}. Lacak di {{link}}."
  }$templates$::jsonb,
  $demo_terms$Syarat & Ketentuan Jastip Lokal (demo)

Dengan menekan "Buat Pesanan", kamu menyatakan sudah membaca dan menyetujui Syarat & Ketentuan berikut.

1. Pembayaran
- DP 50% dibayar saat pesanan dibuat; sisanya dilunasi setelah barang tiba atau saat tagihan akhir dikirim.
- Full Payment dibayar 100% saat pesanan dibuat.
- Pesanan PENDING_DP yang belum dibayar sampai batas waktu dibatalkan otomatis dan stoknya dilepas.
- Sisa pelunasan wajib diselesaikan paling lambat 1x24 jam setelah tagihan akhir.
- Tidak ada pelunasan, tidak ada pengiriman. Admin hanya bisa mengirim lebih dulu dengan centang "kirim tanpa pelunasan" yang tercatat di audit.

2. Biaya tambahan
- Biaya parkir, packing, dan ongkir ditambahkan admin sebelum pelunasan dan dirinci di invoice.
- Total tagihan = harga barang + biaya jastip + biaya tambahan.
- Setelah "Lunas", nominal total, DP, dan sisa tagihan dikunci.

3. Stok dan harga
- Harga di toko adalah perkiraan sampai barang dibeli. Selisih sampai Rp 10.000 per item atau 5% disesuaikan tanpa konfirmasi ulang.
- Kalau barang habis setelah DP dibayar, admin menawarkan pengganti setara, pengembalian dana, atau pembatalan.

4. Pengiriman dan komplain
- Barang dikirim lewat kurir pilihan. Nomor resi dibagikan setelah paket diserahkan ke kurir.
- Komplain kerusakan wajib menyertakan video unboxing tanpa jeda dan dilaporkan maksimal 1x24 jam.
- Tanpa kurir (Ambil sendiri): diambil di lokasi yang disepakati dengan admin.
- Tanpa kurir (Diantar langsung): diantar admin ke alamat yang sudah dikenal.

5. Data pribadi
- Kami mengumpulkan nama, WhatsApp, alamat, item, dan bukti pembayaran untuk memproses pesanan.
- Halaman cek pesanan hanya menampilkan status, item, tagihan, dan bukti; nama, alamat, dan nomor WhatsApp tidak ditampilkan.
- Kami tidak menjual data pembeli.

6. Lain-lain
- Ketentuan dapat diperbarui admin. Versi yang berlaku adalah yang tampil saat checkout.$demo_terms$,
  'Asia/Makassar',
  $branding${
    "site_name": "Jastip Lokal Indonesia",
    "header_subtitle": "Demo Dataset",
    "title_template": "Jastip {city} — {site}",
    "meta_description": "Demo jastip Bali, Bandung, Kupang, dan Tokyo. Titip beli oleh-oleh, kuliner, fashion, dan kerajinan.",
    "meta_keywords": "jastip, demo, bali, bandung, kupang, tokyo, oleh-oleh",
    "header_icon": "fa-solid fa-bag-shopping",
    "logo_url": "",
    "banner_icon": "fa-solid fa-plane-departure",
    "banner_label": "Demo Trip",
    "footer_brand": "Jastip Lokal Indonesia",
    "invoice_note": "Ini data demo. Komplain kerusakan wajib menyertakan video unboxing tanpa jeda.",
    "theme": "navy"
  }$branding$::jsonb,
  'JNE',
  'f1000000-0000-4000-8000-000000000001'
from public.trips t
where t.is_active
on conflict (id) do update set
  destination_city          = excluded.destination_city,
  is_open                   = excluded.is_open,
  close_date                = excluded.close_date,
  arrival_estimate          = excluded.arrival_estimate,
  dp_percentage             = excluded.dp_percentage,
  admin_whatsapp            = excluded.admin_whatsapp,
  footer_tagline            = excluded.footer_tagline,
  default_payment_scheme    = excluded.default_payment_scheme,
  pending_dp_expiry_minutes = excluded.pending_dp_expiry_minutes,
  message_templates         = excluded.message_templates,
  terms_text                = excluded.terms_text,
  admin_timezone            = excluded.admin_timezone,
  branding                  = excluded.branding,
  default_courier           = excluded.default_courier,
  default_payment_channel   = excluded.default_payment_channel;

-- ----------------------------------------------------------------------------
-- 7. Keep the staging admin listed, without touching anyone else.
-- ----------------------------------------------------------------------------
insert into public.admins (user_id, label)
select id, 'admin-test@example.com' from _seed_admin
on conflict (user_id) do nothing;

-- ----------------------------------------------------------------------------
-- 8. Order staging data
--    progress_status is the last non-cancelled step, used to build events.
-- ----------------------------------------------------------------------------
insert into _seed_orders (
  id, order_code, trip_id, trip_city, customer_name, customer_wa,
  shipping_address, courier, payment_scheme, status, progress_status,
  tracking_number, tracking_url, terms_accepted, terms_version, settled, created_at
) values
  ('c1000000-0000-4000-8000-000000000001', 'JL261210-A10001',
   'a1000000-0000-4000-8000-000000000001', 'Bali', 'Budi Santoso', '628111000001',
   'Jl. Raya Kuta No. 12, Kuta, Badung, Bali', 'JNE', 'FULL', 'COMPLETED', 'COMPLETED',
   'JNE-BALI-0001', 'https://track.example.com/JNE-BALI-0001', true, 't8358bec7-1892', true,
   now() - interval '9 days'),
  ('c1000000-0000-4000-8000-000000000002', 'JL261213-A10002',
   'a1000000-0000-4000-8000-000000000001', 'Bali', 'Siti Aminah', '628111000002',
   'Jl. Danau Tamblingan No. 45, Sanur, Denpasar, Bali', 'J&T', 'DP', 'SHIPPED', 'SHIPPED',
   'JT-BALI-0002', 'https://track.example.com/JT-BALI-0002', true, 't8358bec7-1892', true,
   now() - interval '6 days'),
  ('c1000000-0000-4000-8000-000000000003', 'JL261215-A10003',
   'a1000000-0000-4000-8000-000000000001', 'Bali', 'Agus Pratama', '628111000003',
   'Jl. Monkey Forest No. 8, Ubud, Gianyar, Bali', 'Tanpa kurir (Ambil sendiri)', 'DP', 'DISIAPKAN', 'DISIAPKAN',
   null, null, true, 't8358bec7-1892', false,
   now() - interval '4 days'),
  ('c1000000-0000-4000-8000-000000000004', 'JL261216-A10004',
   'a1000000-0000-4000-8000-000000000001', 'Bali', 'Dewi Lestari', '628111000004',
   'Jl. Pantai Berawa No. 21, Canggu, Badung, Bali', 'Grab Express', 'DP', 'PURCHASED', 'PURCHASED',
   null, null, true, 't8358bec7-1892', false,
   now() - interval '3 days'),
  ('c1000000-0000-4000-8000-000000000005', 'JL261217-A10005',
   'a1000000-0000-4000-8000-000000000001', 'Bali', 'Rizky Hidayat', '628111000005',
   'Jl. Uluwatu No. 99, Jimbaran, Badung, Bali', 'Tanpa kurir (Diantar langsung)', 'DP', 'DP_PAID', 'DP_PAID',
   null, null, true, 't8358bec7-1892', false,
   now() - interval '2 days'),
  ('c1000000-0000-4000-8000-000000000006', 'JL261219-A10006',
   'a1000000-0000-4000-8000-000000000001', 'Bali', 'Maya Putri', '628111000006',
   'Jl. Sunset Road No. 66, Seminyak, Badung, Bali', 'Lalamove', 'DP', 'PENDING_DP', 'PENDING_DP',
   null, null, true, 't8358bec7-1892', false,
   now() - interval '10 minutes'),
  ('c1000000-0000-4000-8000-000000000007', 'JL261211-A10007',
   'a1000000-0000-4000-8000-000000000001', 'Bali', 'Fajar Nugroho', '628111000007',
   'Jl. Gatot Subroto No. 5, Denpasar, Bali', 'Paxel', 'DP', 'CANCELLED', 'DP_PAID',
   null, null, true, 't8358bec7-1892', false,
   now() - interval '8 days'),
  ('c1000000-0000-4000-8000-000000000008', 'JL261212-A10008',
   'a1000000-0000-4000-8000-000000000001', 'Bali', 'Ayu Wulandari', '628111000008',
   'Jl. Raya Ubud No. 33, Ubud, Gianyar, Bali', 'Tanpa kurir (Ambil sendiri)', 'DP', 'COMPLETED', 'COMPLETED',
   'Ambil sendiri', null, true, 't8358bec7-1892', true,
   now() - interval '7 days'),
  ('c1000000-0000-4000-8000-000000000009', 'JL261005-B20009',
   'a1000000-0000-4000-8000-000000000004', 'Bandung', 'Hendra Wijaya', '628111000009',
   'Jl. Braga No. 10, Bandung, Jawa Barat', 'JNE', 'FULL', 'COMPLETED', 'COMPLETED',
   'JNE-BDG-0009', 'https://track.example.com/JNE-BDG-0009', true, 't8358bec7-1892', true,
   now() - interval '75 days'),
  ('c1000000-0000-4000-8000-000000000010', 'JL261008-B20010',
   'a1000000-0000-4000-8000-000000000004', 'Bandung', 'Ratna Sari', '628111000010',
   'Jl. Dago No. 77, Bandung, Jawa Barat', 'GoSend', 'DP', 'CANCELLED', 'DP_PAID',
   null, null, false, null, false,
   now() - interval '72 days'),
  ('c1000000-0000-4000-8000-000000000011', 'JL261124-C30011',
   'a1000000-0000-4000-8000-000000000003', 'Kupang', 'Yohanes Bria', '628111000011',
   'Jl. El Tari No. 3, Kupang, Nusa Tenggara Timur', 'Paxel', 'FULL', 'COMPLETED', 'COMPLETED',
   'PAXEL-KPG-0011', 'https://track.example.com/PAXEL-KPG-0011', true, 't8358bec7-1892', true,
   now() - interval '25 days'),
  ('c1000000-0000-4000-8000-000000000012', 'JL261214-A10012',
   'a1000000-0000-4000-8000-000000000001', 'Bali', 'Ni Luh Sari', '628111000012',
   'Jl. Raya Sanur No. 18, Denpasar, Bali', 'Tanpa kurir (Diantar langsung)', 'DP', 'SHIPPED', 'SHIPPED',
   'Diantar langsung', null, true, 't8358bec7-1892', false,
   now() - interval '5 days');

insert into _seed_items (order_id, product_id, quantity, notes) values
  ('c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 2, 'Cokelat pekat, potong 10'),
  ('c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002', 1, null),
  ('c1000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000004', 1, 'Bungkus kayu rapi'),
  ('c1000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000006', 3, 'Tanpa topping keju'),
  ('c1000000-0000-4000-8000-000000000004', 'b1000000-0000-4000-8000-000000000003', 1, 'Ukuran L'),
  ('c1000000-0000-4000-8000-000000000004', 'b1000000-0000-4000-8000-000000000005', 1, 'Warna hitam'),
  ('c1000000-0000-4000-8000-000000000005', 'b1000000-0000-4000-8000-000000000002', 2, 'Biji utuh'),
  ('c1000000-0000-4000-8000-000000000006', 'b1000000-0000-4000-8000-000000000007', 1, 'Motif merah'),
  ('c1000000-0000-4000-8000-000000000007', 'b1000000-0000-4000-8000-000000000009', 1, 'Untuk hadiah'),
  ('c1000000-0000-4000-8000-000000000008', 'b1000000-0000-4000-8000-000000000008', 5, null),
  ('c1000000-0000-4000-8000-000000000009', 'b1000000-0000-4000-8000-000000000011', 1, null),
  ('c1000000-0000-4000-8000-000000000009', 'b1000000-0000-4000-8000-000000000012', 2, 'Campur keju dan cokelat'),
  ('c1000000-0000-4000-8000-000000000010', 'b1000000-0000-4000-8000-000000000014', 1, null),
  ('c1000000-0000-4000-8000-000000000011', 'b1000000-0000-4000-8000-000000000016', 1, 'Warna biru'),
  ('c1000000-0000-4000-8000-000000000012', 'b1000000-0000-4000-8000-000000000001', 1, null);

insert into _seed_fees (id, order_id, label, amount) values
  ('e1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'Packing', 5000),
  ('e1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002', 'Ongkir', 20000),
  ('e1000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000004', 'Parkir', 3000),
  ('e1000000-0000-4000-8000-000000000004', 'c1000000-0000-4000-8000-000000000008', 'Packing', 7000),
  ('e1000000-0000-4000-8000-000000000005', 'c1000000-0000-4000-8000-000000000009', 'Packing', 4000),
  ('e1000000-0000-4000-8000-000000000006', 'c1000000-0000-4000-8000-000000000011', 'Ongkir', 25000);

-- ----------------------------------------------------------------------------
-- 9. Orders: money is derived from the staged items + fees, then split through
--    order_amounts(), the same helper the checkout and the edit RPCs use.
-- ----------------------------------------------------------------------------
insert into public.orders (
  id, order_code, customer_name, customer_wa, shipping_address, courier,
  total_amount, dp_amount, remaining_amount, payment_scheme, status,
  tracking_number, tracking_url, terms_accepted_at, terms_version,
  settled_at, settled_by, trip_id, trip_city, trip_timezone, created_at, updated_at
)
select
  o.id, o.order_code, o.customer_name, o.customer_wa, o.shipping_address, o.courier,
  t.total,
  a.dp_amount,
  a.remaining_amount,
  o.payment_scheme, o.status,
  o.tracking_number, o.tracking_url,
  case when o.terms_accepted then o.created_at + interval '1 minute' end,
  case when o.terms_accepted then o.terms_version end,
  case when o.settled then o.created_at + interval '2 days' end,
  case when o.settled then (select id from _seed_admin) end,
  o.trip_id, o.trip_city,
  (select tr.timezone from public.trips tr where tr.id = o.trip_id),
  o.created_at,
  case
    when o.status = 'CANCELLED'
      then o.created_at + public.order_status_rank(o.progress_status) * interval '12 hours'
    else o.created_at + (public.order_status_rank(o.status) - 1) * interval '12 hours'
  end
from _seed_orders o
cross join lateral (
  select coalesce((
           select sum(i.quantity * (p.price + p.jastip_fee))
             from _seed_items i
             join public.products p on p.id = i.product_id
            where i.order_id = o.id
         ), 0)::bigint
       + coalesce((
           select sum(f.amount) from _seed_fees f where f.order_id = o.id
         ), 0)::bigint as total
) t
cross join lateral public.order_amounts(t.total, o.payment_scheme) a;

insert into public.order_items (
  order_id, product_id, quantity, notes, price_at_purchase, fee_at_purchase
)
select i.order_id, i.product_id, i.quantity, i.notes, p.price, p.jastip_fee
  from _seed_items i
  join public.products p on p.id = i.product_id;

insert into public.order_fees (id, order_id, label, amount, created_at)
select f.id, f.order_id, f.label, f.amount, o.created_at + interval '1 day'
  from _seed_fees f
  join _seed_orders o on o.id = f.order_id;

-- ----------------------------------------------------------------------------
-- 10. Status history: one event per step up to the order's progress, with
--     CANCELLED appended for a cancelled order. Actor is null for the customer
--     checkout and the staging admin for later moves.
-- ----------------------------------------------------------------------------
insert into public.order_events (order_id, from_status, to_status, actor, created_at)
select
  e.order_id,
  lag(e.status) over (partition by e.order_id order by e.ord),
  e.status,
  case when e.ord = 1 then null else (select id from _seed_admin) end,
  e.created_at
from (
  select
    o.id as order_id,
    s.status,
    s.ord,
    o.created_at + (s.ord - 1) * interval '12 hours' as created_at
  from _seed_orders o
  cross join lateral unnest(
    case
      when o.status = 'CANCELLED' then
        (array['PENDING_DP','DP_PAID','PURCHASED','DISIAPKAN','SHIPPED','COMPLETED'])[1:public.order_status_rank(o.progress_status)]
        || 'CANCELLED'::text
      else
        (array['PENDING_DP','DP_PAID','PURCHASED','DISIAPKAN','SHIPPED','COMPLETED'])[1:public.order_status_rank(o.status)]
    end
  ) with ordinality as s(status, ord)
) e
order by e.order_id, e.ord;

-- ----------------------------------------------------------------------------
-- 11. Admin edit audit: every kind the CHECK allows is represented.
-- ----------------------------------------------------------------------------
insert into public.order_edits (order_id, actor, kind, before, after, created_at) values
  ('c1000000-0000-4000-8000-000000000001', (select id from _seed_admin), 'DETAILS',
   '{"shipping_address":"Jl. Raya Kuta No. 10, Kuta, Badung, Bali"}'::jsonb,
   '{"shipping_address":"Jl. Raya Kuta No. 12, Kuta, Badung, Bali"}'::jsonb,
   now() - interval '8 days'),
  ('c1000000-0000-4000-8000-000000000001', (select id from _seed_admin), 'ITEMS',
   '{"items":[{"product_id":"b1000000-0000-4000-8000-000000000001","quantity":1}]}'::jsonb,
   '{"items":[{"product_id":"b1000000-0000-4000-8000-000000000001","quantity":2}]}'::jsonb,
   now() - interval '8 days 6 hours'),
  ('c1000000-0000-4000-8000-000000000001', (select id from _seed_admin), 'FEES',
   '{"fees":[],"total":187000}'::jsonb,
   '{"fees":[{"label":"Packing","amount":5000}],"total":192000}'::jsonb,
   now() - interval '8 days'),
  ('c1000000-0000-4000-8000-000000000002', (select id from _seed_admin), 'DETAILS',
   '{"courier":"J&T"}'::jsonb,
   '{"courier":"J&T","shipping_address":"Jl. Danau Tamblingan No. 45, Sanur, Denpasar, Bali"}'::jsonb,
   now() - interval '5 days'),
  ('c1000000-0000-4000-8000-000000000002', (select id from _seed_admin), 'SETTLEMENT',
   '{"settled_at":null,"remaining_amount":162500}'::jsonb,
   jsonb_build_object('settled_at', now() - interval '4 days', 'remaining_amount', 162500),
   now() - interval '4 days'),
  ('c1000000-0000-4000-8000-000000000004', (select id from _seed_admin), 'ITEMS',
   '{"items":[{"product_id":"b1000000-0000-4000-8000-000000000003","quantity":1}]}'::jsonb,
   '{"items":[{"product_id":"b1000000-0000-4000-8000-000000000003","quantity":1},{"product_id":"b1000000-0000-4000-8000-000000000005","quantity":1}]}'::jsonb,
   now() - interval '2 days'),
  ('c1000000-0000-4000-8000-000000000004', (select id from _seed_admin), 'RECEIPT',
   '{}'::jsonb,
   '{"fee_id":"e1000000-0000-4000-8000-000000000003","mime_type":"image/png"}'::jsonb,
   now() - interval '2 days'),
  ('c1000000-0000-4000-8000-000000000004', (select id from _seed_admin), 'PURCHASE_RECEIPT',
   '{}'::jsonb,
   '{"receipt_id":"d2000000-0000-4000-8000-000000000001","mime_type":"application/pdf"}'::jsonb,
   now() - interval '2 days'),
  ('c1000000-0000-4000-8000-000000000005', (select id from _seed_admin), 'SCHEME',
   '{"payment_scheme":"FULL","dp_amount":154000,"remaining_amount":0}'::jsonb,
   '{"payment_scheme":"DP","dp_amount":77000,"remaining_amount":77000}'::jsonb,
   now() - interval '1 day'),
  ('c1000000-0000-4000-8000-000000000008', (select id from _seed_admin), 'SETTLEMENT',
   '{"settled_at":null,"remaining_amount":121000}'::jsonb,
   jsonb_build_object('settled_at', now() - interval '5 days', 'remaining_amount', 121000),
   now() - interval '5 days'),
  ('c1000000-0000-4000-8000-000000000012', (select id from _seed_admin), 'UNPAID_SHIP',
   '{"status":"DISIAPKAN","remaining_amount":27500,"settled_at":null}'::jsonb,
   '{"status":"SHIPPED","remaining_amount":27500,"settled_at":null,"override":true}'::jsonb,
   now() - interval '4 days');

-- ----------------------------------------------------------------------------
-- 12. Receipts: one fee receipt and one purchase receipt, both with live
--     example URLs. Metadata only; the private bucket is not touched here.
-- ----------------------------------------------------------------------------
insert into public.order_fee_receipts (
  id, order_fee_id, object_path, mime_type, byte_size,
  signed_url, signed_url_expires_at, uploaded_by
) values (
  'd1000000-0000-4000-8000-000000000001',
  'e1000000-0000-4000-8000-000000000003',
  'orders/c1000000-0000-4000-8000-000000000004/e1000000-0000-4000-8000-000000000003/parkir-demo.png',
  'image/png', 12345,
  'https://example.com/receipts/parkir-demo.png',
  now() + interval '7 days',
  (select id from _seed_admin)
);

insert into public.order_purchase_receipts (
  id, order_id, object_path, mime_type, byte_size,
  signed_url, signed_url_expires_at, uploaded_by
) values (
  'd2000000-0000-4000-8000-000000000001',
  'c1000000-0000-4000-8000-000000000004',
  'orders/c1000000-0000-4000-8000-000000000004/purchases/struk-belanja-demo.pdf',
  'application/pdf', 54321,
  'https://example.com/receipts/struk-belanja-demo.pdf',
  now() + interval '7 days',
  (select id from _seed_admin)
);

commit;

-- ============================================================================
--  Optional post-run checks (run manually):
--
--    select city, is_active, is_open, archived_at from public.trips order by created_at;
--    select status, count(*) from public.orders group by status order by status;
--    select payment_scheme, count(*) from public.orders group by payment_scheme;
--    select count(*) filter (where archived_at is null) as active_products,
--           count(*) filter (where archived_at is not null) as archived_products
--      from public.products;
--    select public.lookup_order('JL261213-A10002', '628111000002');
-- ============================================================================
