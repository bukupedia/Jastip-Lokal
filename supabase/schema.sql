-- ============================================================================
--  JASTIP LOKAL INDONESIA — SCHEMA, RLS & RPC
--  Target : Supabase (PostgreSQL 15+)
--  Run in : Supabase Dashboard -> SQL Editor -> New query -> Run
--  Notes  : Idempotent — safe to run more than once. Re-running it on an
--           existing project applies the hardening from v0.5.0 (see below).
--           Only the anon key is used by the frontend; all write protection
--           is enforced here by RLS + SECURITY DEFINER functions.
--
--  Write paths (nothing else may write):
--    anon            -> submit_jastip_order()          creates an order
--    anon            -> release_expired_orders()       cancels expired orders
--    admin           -> admin_set_order_status()       moves an order
--    admin           -> direct DML on trip_settings/products
--  "admin" means a user whose id is listed in public.admins. The authenticated
--  role alone grants nothing: this project allows public sign-up, so treating
--  `authenticated` as an authorisation would make every self-registered account
--  an admin. is_admin() is the single check, used by both the policies and the
--  RPCs, and the admin roster is unreadable by clients.
--  Clients hold no INSERT/UPDATE privilege on orders/order_items, so a forged
--  order or a hand-edited total is rejected by the database, not by the UI.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. payment_channels — admin-managed manual destinations (0.38.0)
--    BANK / QRIS / EWALLET. Public buyers read active rows only; every write
--    goes through an admin RPC. The order stores a snapshot, so editing a row
--    never rewrites an old invoice.
-- ----------------------------------------------------------------------------
create table if not exists public.payment_channels (
  id                  uuid        primary key default gen_random_uuid(),
  kind                text        not null,
  provider            text        not null,
  label               text        not null,
  account_number      text,
  account_holder_name text,
  qr_object_path      text,
  qr_image_url        text,
  instructions        text,
  is_active           boolean     not null default true,
  sort_order          integer     not null default 0,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint payment_channels_kind_chk check (kind in ('BANK', 'QRIS', 'EWALLET')),
  constraint payment_channels_provider_len_chk check (length(btrim(provider)) between 1 and 60),
  constraint payment_channels_label_len_chk check (length(btrim(label)) between 1 and 80),
  constraint payment_channels_number_len_chk check (
    account_number is null or length(btrim(account_number)) between 4 and 40
  ),
  constraint payment_channels_holder_len_chk check (
    account_holder_name is null or length(btrim(account_holder_name)) between 1 and 80
  ),
  constraint payment_channels_qr_path_len_chk check (
    qr_object_path is null
    or (length(btrim(qr_object_path)) between 1 and 512 and qr_object_path like 'qris/%')
  ),
  constraint payment_channels_qr_url_chk check (
    qr_image_url is null
    or (length(btrim(qr_image_url)) between 8 and 4096
        and qr_image_url ~* '^https?://[^[:space:]]+$')
  ),
  constraint payment_channels_instructions_len_chk check (
    instructions is null or length(btrim(instructions)) <= 500
  ),
  constraint payment_channels_sort_chk check (sort_order between 0 and 1000000),
  constraint payment_channels_shape_chk check (
    (kind in ('BANK', 'EWALLET')
      and account_number is not null
      and length(btrim(account_number)) between 4 and 40
      and account_holder_name is not null
      and length(btrim(account_holder_name)) between 1 and 80
      and qr_object_path is null
      and qr_image_url is null)
    or
    (kind = 'QRIS'
      and qr_image_url is not null
      and account_number is null
      and account_holder_name is null)
  )
);

create index if not exists payment_channels_active_idx
  on public.payment_channels (sort_order, created_at)
  where is_active;

-- One static QRIS merchant in Phase 1. A second active row fails here, not in
-- the panel alone.
create unique index if not exists payment_channels_one_active_qris_idx
  on public.payment_channels (kind)
  where kind = 'QRIS' and is_active;

comment on table public.payment_channels is
  'Manual payment destinations for checkout: BANK, QRIS or EWALLET. Active rows are public; all writes go through admin_save_payment_channel() and its sibling RPCs.';
comment on column public.payment_channels.qr_object_path is
  'Optional public payment-assets object path (qris/...). Set when uploaded through the admin panel; null for an external URL.';
comment on column public.payment_channels.qr_image_url is
  'Public QRIS image URL. Snapshotted on orders.payment_channel; http(s) only.';

-- ----------------------------------------------------------------------------
-- 2. trip_settings — singleton row (id is always 1) describing the active trip
-- ----------------------------------------------------------------------------
create table if not exists public.trip_settings (
  id                int         primary key default 1,
  destination_city  text,
  is_open           boolean     not null default true,
  close_date        timestamptz,
  arrival_estimate  text,
  dp_percentage     int         not null default 50,
  admin_whatsapp    text,
  -- Unpaid PENDING_DP orders are auto-cancelled after this many minutes and
  -- their quota returns to the catalog. 0 disables the sweep.
  pending_dp_expiry_minutes int not null default 60,
  -- Footer line on the storefront and cek.html. Null or blank renders nothing.
  footer_tagline    text,
  -- Preselected at checkout; the buyer can still switch.
  default_payment_scheme text not null default 'DP',
  -- 0.38.0: store-wide default payment channel. Null = first active channel.
  default_payment_channel uuid references public.payment_channels (id) on delete set null,
  -- Admin overrides for the WhatsApp templates, keyed by id. Missing key = default.
  message_templates jsonb       not null default '{}'::jsonb,
  -- Store rules the buyer must accept at checkout. Null/blank hides the
  -- consent block; the default below is only the seed an upgrade lands with.
  terms_text        text        default $terms$Syarat & Ketentuan Jastip Lokal

Dengan menekan "Buat Pesanan", kamu menyatakan sudah membaca dan menyetujui Syarat & Ketentuan berikut.

1. Pembayaran, pelunasan, dan pengiriman
- DP 50%: bayar 50% saat pesanan dibuat. Sisa pelunasan dibayar setelah barang tiba atau saat tagihan akhir dikirim.
- Full Payment: bayar 100% saat pesanan dibuat.
- Pesanan yang belum dibayar sampai batas waktu di checkout dibatalkan otomatis dan stoknya dilepas.
- Sisa pelunasan DP wajib diselesaikan paling lambat 1x24 jam setelah tagihan akhir (termasuk biaya tambahan), kecuali disepakati lain.
- Tidak ada pelunasan, tidak ada pengiriman. Pesanan DP yang masih punya sisa tagihan tidak dipindahkan ke "Dikirim" sampai admin menandai "Lunas". Pengecualian untuk ambil sendiri atau pembeli terpercaya dicatat oleh admin.
- Kalau belum dilunasi sampai batas waktu, admin dapat membatalkan pesanan. DP hangus, barang tidak dikirim, dan barang yang sudah dibeli menjadi milik admin. Kalau admin membatalkan karena barang tidak tersedia atau event batal, DP dikembalikan penuh.

2. Biaya tambahan dan penguncian tagihan
- Biaya tambahan (parkir, packing, ongkir) ditambahkan admin sebelum pelunasan dan dirinci di invoice. Bukti biaya dan bukti belanja, jika ada, tampil di halaman cek pesanan.
- Total tagihan = harga barang + biaya jastip + biaya tambahan. DP yang sudah dibayar tidak berubah; hanya sisa pelunasan yang menyesuaikan.
- Setelah "Lunas", nominal total, DP, dan sisa tagihan dikunci. Biaya baru harus disepakati sebagai pesanan atau tagihan terpisah.

3. Stok, perubahan harga, dan pengembalian dana
- Jastip bergantung pada ketersediaan barang di kota, toko, event, atau lokasi.
- Harga di toko adalah perkiraan sampai barang dibeli. Kalau harga berubah, tagihan menyesuaikan harga beli.
- Selisih harga sampai Rp 10.000 per item (atau 5%, mana yang lebih kecil) disesuaikan tanpa konfirmasi ulang. Di atas itu, admin wajib menghubungi kamu untuk persetujuan.
- Kalau tidak setuju, kamu boleh mengganti barang atau membatalkan pesanan. DP dikembalikan sesuai kesepakatan, dikurangi biaya yang sudah timbul.
- Kalau barang habis setelah DP dibayar, admin menawarkan pengganti setara, pengembalian dana, atau pembatalan. Kalau admin membatalkan karena barang tidak tersedia, dana dikembalikan penuh.
- Pembatalan setelah barang dibeli hanya bisa kalau memungkinkan; barang yang sudah dibeli tidak selalu bisa dikembalikan.

4. Pengiriman, serah terima, dan komplain
- Barang dikirim lewat kurir pilihanmu. Nomor resi dibagikan setelah paket diserahkan ke kurir.
- Setelah diserahkan ke kurir, keterlambatan, kehilangan, atau kerusakan mengikuti ketentuan kurir. Admin membantu klaim, tetapi tidak menanggung risiko kurir.
- Komplain kerusakan atau kekurangan wajib menyertakan video unboxing tanpa jeda sejak paket masih tersegel, memperlihatkan label pengiriman, dan dilaporkan maksimal 1x24 jam setelah diterima. Tanpa video, komplain sulit diproses.
- Untuk ambil sendiri atau diantar langsung, periksa barang saat serah terima. Setelah dibawa pergi, kerusakan atau kehilangan di luar cacat tersembunyi menjadi tanggung jawab pembeli.
- Barang non-konsumsi harus diambil dalam 7 hari sejak pemberitahuan. Barang konsumsi atau berumur simpan pendek (makanan/minuman) harus diambil dalam 2x24 jam. Lewat dari itu, penurunan kualitas atau kedaluwarsa menjadi tanggung jawab pembeli. Admin dapat membatalkan pesanan (DP hangus, barang menjadi milik admin) atau membebankan biaya penyimpanan untuk barang non-konsumsi.

5. Kurir tanpa kurir
- Tanpa kurir (Ambil sendiri): pesanan diambil langsung di lokasi yang disepakati dengan admin. Tidak ada ongkos kirim.
- Tanpa kurir (Diantar langsung): admin mengantar pesanan langsung ke alamat yang sudah dikenal. Ongkos kirim, jika ada, disepakati lewat WhatsApp.
- Pilih opsi ini hanya jika sudah berkoordinasi dengan admin. Status "Dikirim" untuk opsi ini berarti siap diambil atau sedang diantar, bukan pengiriman lewat ekspedisi.

6. Data pribadi dan halaman cek pesanan
- Kami mengumpulkan nama, nomor WhatsApp, alamat, item, catatan, dan bukti pembayaran. Data ini dipakai untuk memproses pesanan, pembelian dan pengiriman, komunikasi WhatsApp, dan status pesanan.
- Halaman cek pesanan hanya menampilkan status, item, tagihan, dan bukti. Untuk membukanya, kamu perlu kode pesanan dan nomor WhatsApp yang cocok. Nama, alamat, dan nomor WhatsApp tidak ditampilkan.
- Kami tidak menjual data pembeli. Data hanya dibagikan kepada admin, kurir, atau pihak yang diperlukan untuk pesanan, atau kalau diwajibkan hukum.
- Data pesanan disimpan sebagai riwayat transaksi. Kamu bisa meminta admin mengoreksi atau menghapus data yang tidak diperlukan, sejauh diizinkan hukum.

7. Lain-lain
- Ketentuan ini dapat diperbarui admin. Versi yang berlaku adalah yang tampil saat checkout.
- Dengan menyetujui ketentuan ini, kamu setuju dihubungi admin lewat WhatsApp untuk konfirmasi pesanan.$terms$,
  -- 0.30.0: admin-editable brand bundle (site name, title/meta, header, banner,
  -- footer, logo, colour preset). Normalised in js/config.js.
  branding          jsonb       not null default '{}'::jsonb,
  constraint trip_settings_singleton_chk check (id = 1),
  constraint trip_settings_templates_chk check (jsonb_typeof(message_templates) = 'object'),
  constraint trip_settings_branding_chk  check (jsonb_typeof(branding) = 'object' and pg_column_size(branding) <= 8000),
  constraint trip_settings_default_scheme_chk check (default_payment_scheme in ('DP', 'FULL')),
  constraint trip_settings_dp_pct_chk    check (dp_percentage between 0 and 100),
  constraint trip_settings_expiry_chk    check (pending_dp_expiry_minutes between 0 and 20160),
  constraint trip_settings_city_len_chk  check (destination_city is null or length(btrim(destination_city)) between 1 and 80),
  constraint trip_settings_tagline_len_chk check (footer_tagline is null or length(btrim(footer_tagline)) <= 200),
  constraint trip_settings_terms_len_chk check (terms_text is null or length(btrim(terms_text)) <= 5000)
);

-- Deprecated in 0.9.0: buyers choose 50% DP or 100% full, and the percentage is
-- a constant inside submit_jastip_order(). The column stays so historical rows
-- and older clients keep working; nothing prices from it any more.
comment on column public.trip_settings.dp_percentage is
  'Deprecated 0.9.0 — not read by pricing. Payment options are fixed at 50% DP or 100% full.';

-- 0.38.0: add the channel default to an existing project. The FK is added in a
-- guarded block because PostgreSQL has no `add constraint if not exists`.
alter table public.trip_settings
  add column if not exists default_payment_channel uuid;
do $fn$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'trip_settings_default_payment_channel_fk'
       and conrelid = 'public.trip_settings'::regclass
  ) then
    alter table public.trip_settings
      add constraint trip_settings_default_payment_channel_fk
      foreign key (default_payment_channel)
      references public.payment_channels (id) on delete set null;
  end if;
end
$fn$;

comment on column public.trip_settings.default_payment_channel is
  'Store-wide default payment channel preselected at checkout. Null falls back to the first active channel.';

-- Existing deployments: `create table if not exists` never adds columns.
alter table public.trip_settings
  add column if not exists pending_dp_expiry_minutes int not null default 60;
-- 0.14.0: one hour is the default now. Only the default moves; a project that
-- already stored a value keeps it.
alter table public.trip_settings
  alter column pending_dp_expiry_minutes set default 60;

alter table public.trip_settings
  drop constraint if exists trip_settings_expiry_chk;
alter table public.trip_settings
  add constraint trip_settings_expiry_chk
  check (pending_dp_expiry_minutes between 0 and 20160);

-- 0.13.0: footer tagline. The guard carries the sentence the storefront used to
-- hard-code over to the column exactly once, so upgrading does not blink the
-- footer out. A re-run must not resurrect a tagline an admin cleared on purpose.
do $fn$
begin
  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name   = 'trip_settings'
       and column_name  = 'footer_tagline'
  ) then
    alter table public.trip_settings add column footer_tagline text;
    update public.trip_settings
       set footer_tagline = 'Titip beli produk lokal langsung dari kota tujuan. Bayar DP 50% atau lunas di muka.'
     where id = 1;
  end if;
end
$fn$;

alter table public.trip_settings
  drop constraint if exists trip_settings_tagline_len_chk;
alter table public.trip_settings
  add constraint trip_settings_tagline_len_chk
  check (footer_tagline is null or length(btrim(footer_tagline)) <= 200);

-- 0.14.0: which payment option the checkout preselects. `not null default 'DP'`
-- backfills an existing row with the preselect the storefront already used.
alter table public.trip_settings
  add column if not exists default_payment_scheme text not null default 'DP';

alter table public.trip_settings
  drop constraint if exists trip_settings_default_scheme_chk;
alter table public.trip_settings
  add constraint trip_settings_default_scheme_chk
  check (default_payment_scheme in ('DP', 'FULL'));

comment on column public.trip_settings.default_payment_scheme is
  'Payment option preselected at checkout: DP (50%) or FULL. The buyer can switch.';

-- 0.15.0: WhatsApp wording the admin may rewrite. Only overrides are stored, so
-- a template added later needs no backfill.
alter table public.trip_settings
  add column if not exists message_templates jsonb not null default '{}'::jsonb;

alter table public.trip_settings
  drop constraint if exists trip_settings_templates_chk;
alter table public.trip_settings
  add constraint trip_settings_templates_chk
  check (jsonb_typeof(message_templates) = 'object');

comment on column public.trip_settings.message_templates is
  'Admin overrides for the WhatsApp message templates, keyed by template id. Missing keys fall back to js/config.js.';

-- 0.17.0: the terms the buyer must accept at checkout. The column arrives with
-- the default wording so an upgrade does not land an empty consent block; the
-- default is dropped below, after the singleton insert, so a re-run cannot
-- resurrect terms an admin cleared on purpose.
alter table public.trip_settings
  add column if not exists terms_text text default $terms$Syarat & Ketentuan Jastip Lokal

Dengan menekan "Buat Pesanan", kamu menyatakan sudah membaca dan menyetujui Syarat & Ketentuan berikut.

1. Pembayaran, pelunasan, dan pengiriman
- DP 50%: bayar 50% saat pesanan dibuat. Sisa pelunasan dibayar setelah barang tiba atau saat tagihan akhir dikirim.
- Full Payment: bayar 100% saat pesanan dibuat.
- Pesanan yang belum dibayar sampai batas waktu di checkout dibatalkan otomatis dan stoknya dilepas.
- Sisa pelunasan DP wajib diselesaikan paling lambat 1x24 jam setelah tagihan akhir (termasuk biaya tambahan), kecuali disepakati lain.
- Tidak ada pelunasan, tidak ada pengiriman. Pesanan DP yang masih punya sisa tagihan tidak dipindahkan ke "Dikirim" sampai admin menandai "Lunas". Pengecualian untuk ambil sendiri atau pembeli terpercaya dicatat oleh admin.
- Kalau belum dilunasi sampai batas waktu, admin dapat membatalkan pesanan. DP hangus, barang tidak dikirim, dan barang yang sudah dibeli menjadi milik admin. Kalau admin membatalkan karena barang tidak tersedia atau event batal, DP dikembalikan penuh.

2. Biaya tambahan dan penguncian tagihan
- Biaya tambahan (parkir, packing, ongkir) ditambahkan admin sebelum pelunasan dan dirinci di invoice. Bukti biaya dan bukti belanja, jika ada, tampil di halaman cek pesanan.
- Total tagihan = harga barang + biaya jastip + biaya tambahan. DP yang sudah dibayar tidak berubah; hanya sisa pelunasan yang menyesuaikan.
- Setelah "Lunas", nominal total, DP, dan sisa tagihan dikunci. Biaya baru harus disepakati sebagai pesanan atau tagihan terpisah.

3. Stok, perubahan harga, dan pengembalian dana
- Jastip bergantung pada ketersediaan barang di kota, toko, event, atau lokasi.
- Harga di toko adalah perkiraan sampai barang dibeli. Kalau harga berubah, tagihan menyesuaikan harga beli.
- Selisih harga sampai Rp 10.000 per item (atau 5%, mana yang lebih kecil) disesuaikan tanpa konfirmasi ulang. Di atas itu, admin wajib menghubungi kamu untuk persetujuan.
- Kalau tidak setuju, kamu boleh mengganti barang atau membatalkan pesanan. DP dikembalikan sesuai kesepakatan, dikurangi biaya yang sudah timbul.
- Kalau barang habis setelah DP dibayar, admin menawarkan pengganti setara, pengembalian dana, atau pembatalan. Kalau admin membatalkan karena barang tidak tersedia, dana dikembalikan penuh.
- Pembatalan setelah barang dibeli hanya bisa kalau memungkinkan; barang yang sudah dibeli tidak selalu bisa dikembalikan.

4. Pengiriman, serah terima, dan komplain
- Barang dikirim lewat kurir pilihanmu. Nomor resi dibagikan setelah paket diserahkan ke kurir.
- Setelah diserahkan ke kurir, keterlambatan, kehilangan, atau kerusakan mengikuti ketentuan kurir. Admin membantu klaim, tetapi tidak menanggung risiko kurir.
- Komplain kerusakan atau kekurangan wajib menyertakan video unboxing tanpa jeda sejak paket masih tersegel, memperlihatkan label pengiriman, dan dilaporkan maksimal 1x24 jam setelah diterima. Tanpa video, komplain sulit diproses.
- Untuk ambil sendiri atau diantar langsung, periksa barang saat serah terima. Setelah dibawa pergi, kerusakan atau kehilangan di luar cacat tersembunyi menjadi tanggung jawab pembeli.
- Barang non-konsumsi harus diambil dalam 7 hari sejak pemberitahuan. Barang konsumsi atau berumur simpan pendek (makanan/minuman) harus diambil dalam 2x24 jam. Lewat dari itu, penurunan kualitas atau kedaluwarsa menjadi tanggung jawab pembeli. Admin dapat membatalkan pesanan (DP hangus, barang menjadi milik admin) atau membebankan biaya penyimpanan untuk barang non-konsumsi.

5. Kurir tanpa kurir
- Tanpa kurir (Ambil sendiri): pesanan diambil langsung di lokasi yang disepakati dengan admin. Tidak ada ongkos kirim.
- Tanpa kurir (Diantar langsung): admin mengantar pesanan langsung ke alamat yang sudah dikenal. Ongkos kirim, jika ada, disepakati lewat WhatsApp.
- Pilih opsi ini hanya jika sudah berkoordinasi dengan admin. Status "Dikirim" untuk opsi ini berarti siap diambil atau sedang diantar, bukan pengiriman lewat ekspedisi.

6. Data pribadi dan halaman cek pesanan
- Kami mengumpulkan nama, nomor WhatsApp, alamat, item, catatan, dan bukti pembayaran. Data ini dipakai untuk memproses pesanan, pembelian dan pengiriman, komunikasi WhatsApp, dan status pesanan.
- Halaman cek pesanan hanya menampilkan status, item, tagihan, dan bukti. Untuk membukanya, kamu perlu kode pesanan dan nomor WhatsApp yang cocok. Nama, alamat, dan nomor WhatsApp tidak ditampilkan.
- Kami tidak menjual data pembeli. Data hanya dibagikan kepada admin, kurir, atau pihak yang diperlukan untuk pesanan, atau kalau diwajibkan hukum.
- Data pesanan disimpan sebagai riwayat transaksi. Kamu bisa meminta admin mengoreksi atau menghapus data yang tidak diperlukan, sejauh diizinkan hukum.

7. Lain-lain
- Ketentuan ini dapat diperbarui admin. Versi yang berlaku adalah yang tampil saat checkout.
- Dengan menyetujui ketentuan ini, kamu setuju dihubungi admin lewat WhatsApp untuk konfirmasi pesanan.$terms$;

alter table public.trip_settings
  drop constraint if exists trip_settings_terms_len_chk;
alter table public.trip_settings
  add constraint trip_settings_terms_len_chk
  check (terms_text is null or length(btrim(terms_text)) <= 5000);

comment on column public.trip_settings.terms_text is
  'Terms and rules shown at checkout. Blank/null hides the consent block and checkout does not require acceptance.';

-- 0.18.0: the admin's display timezone. The browser validates it with Intl and
-- falls back to Asia/Jakarta when the value is blank, unknown, or the column is
-- absent. Stored as an IANA name so a rename such as WIB -> WITA is a setting,
-- not a code change.
alter table public.trip_settings
  add column if not exists admin_timezone text not null default 'Asia/Jakarta';

alter table public.trip_settings
  drop constraint if exists trip_settings_timezone_len_chk;
alter table public.trip_settings
  add constraint trip_settings_timezone_len_chk
  check (length(btrim(admin_timezone)) between 1 and 64);

comment on column public.trip_settings.admin_timezone is
  'IANA timezone for the active trip: admin dates, storefront banner/countdown, and cek.html. Defaults to Asia/Jakarta; the stored close_date stays an absolute instant.';

-- 0.30.0: the admin-editable brand bundle. One jsonb object rather than a column
-- per field: these are presentational values with no joins or relational
-- integrity, and grouping them keeps the panel's column-fallback chain one step
-- longer instead of eight. js/config.js normalizeBranding() bounds every field.
alter table public.trip_settings
  add column if not exists branding jsonb not null default '{}'::jsonb;

alter table public.trip_settings
  drop constraint if exists trip_settings_branding_chk;
alter table public.trip_settings
  add constraint trip_settings_branding_chk
  check (jsonb_typeof(branding) = 'object' and pg_column_size(branding) <= 8000);

comment on column public.trip_settings.branding is
  'Admin-editable brand bundle: site_name, header_subtitle, title_template, meta_description, meta_keywords, header_icon, logo_url, banner_icon, banner_label, footer_brand, invoice_note, theme. Normalised in js/config.js.';

-- A brand-new project starts closed: until a trip exists there is nothing to
-- sell against, and submit_jastip_order() refuses an unattributed order (P0005).
-- The Trip tab creates the first trip and opens it. Existing rows keep their
-- value — this insert does nothing on a re-run.
insert into public.trip_settings (id, is_open) values (1, false) on conflict (id) do nothing;

-- Now that the singleton row exists (fresh install) or was backfilled (upgrade),
-- the seed default is no longer needed. A re-run keeps whatever the admin saved.
alter table public.trip_settings alter column terms_text drop default;

comment on table public.trip_settings is
  'Single-row configuration of the currently active jastip trip. It is the storefront read model; the trip itself lives in public.trips.';

-- ----------------------------------------------------------------------------
-- 0.37.0 timezone helpers
--
-- safe_timezone() is the read-side fallback: any blank/unknown IANA value
-- becomes Asia/Jakarta so Intl.DateTimeFormat never throws. require_timezone()
-- is the write-side gate: an admin patch with an unknown zone is refused instead
-- of silently changing the display. Both are internal; only the SECURITY DEFINER
-- RPCs and triggers call them.
-- ----------------------------------------------------------------------------
create or replace function public.safe_timezone(p_tz text)
returns text
language sql
stable
set search_path = ''
as $fn$
  select coalesce(
    (select name
       from pg_timezone_names
      where name = case upper(btrim(coalesce(p_tz, '')))
                     when 'WIB'  then 'Asia/Jakarta'
                     when 'WITA' then 'Asia/Makassar'
                     when 'WIT'  then 'Asia/Jayapura'
                     else nullif(btrim(coalesce(p_tz, '')), '')
                   end),
    'Asia/Jakarta'
  );
$fn$;

create or replace function public.require_timezone(p_tz text)
returns text
language plpgsql
stable
set search_path = ''
as $fn$
declare
  v_tz text;
begin
  v_tz := nullif(btrim(coalesce(p_tz, '')), '');
  if v_tz is null then
    raise exception 'Zona waktu trip wajib diisi.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_tz := case upper(v_tz)
            when 'WIB'  then 'Asia/Jakarta'
            when 'WITA' then 'Asia/Makassar'
            when 'WIT'  then 'Asia/Jayapura'
            else v_tz
          end;

  if not exists (select 1 from pg_timezone_names where name = v_tz) then
    raise exception 'Zona waktu trip tidak dikenal.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  return v_tz;
end;
$fn$;

comment on function public.safe_timezone(text) is
  'Returns a valid IANA timezone from p_tz, or Asia/Jakarta when blank/unknown. Internal read fallback.';
comment on function public.require_timezone(text) is
  'Returns a valid IANA timezone from p_tz or raises 22023/VALIDATION_ERROR. Internal write gate.';

revoke all on function public.safe_timezone(text)
  from public, anon, authenticated, service_role;
revoke all on function public.require_timezone(text)
  from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 1b. trips — one row per jastip trip (0.11.0)
--
--  trip_settings used to be the only description of "the trip", so editing the
--  city or the close date quietly rewrote the meaning of every past order. A
--  trip now has an identity and orders point at it. Exactly one row is active
--  (partial unique index), and admin_save_trip()/admin_start_trip() mirror the
--  active row into trip_settings so the storefront keeps reading what it always
--  read. Since 0.37.0 the active trip's timezone is the authority for new orders
--  and trip labels; trip_settings.admin_timezone is the mirror.
-- ----------------------------------------------------------------------------
create table if not exists public.trips (
  id               uuid        primary key default gen_random_uuid(),
  city             text        not null,
  timezone         text        not null default 'Asia/Jakarta',
  close_date       timestamptz,
  arrival_estimate text,
  is_open          boolean     not null default true,
  is_active        boolean     not null default true,
  created_at       timestamptz not null default now(),
  archived_at      timestamptz,
  constraint trips_city_len_chk check (length(btrim(city)) between 1 and 80),
  constraint trips_timezone_len_chk check (length(btrim(timezone)) between 1 and 64),
  constraint trips_eta_len_chk  check (arrival_estimate is null or length(arrival_estimate) <= 120)
);

-- Existing deployments need the column added explicitly. A pre-0.37 trip never
-- recorded a zone, so the current setting is the best available backfill (the
-- same kind of documented guess as 0.11.0's order attribution).
alter table public.trips add column if not exists timezone text;
update public.trips
   set timezone = public.safe_timezone(
     (select admin_timezone from public.trip_settings where id = 1)
   )
 where timezone is null or btrim(timezone) = '';
alter table public.trips alter column timezone set default 'Asia/Jakarta';
alter table public.trips alter column timezone set not null;
alter table public.trips drop constraint if exists trips_timezone_len_chk;
alter table public.trips add constraint trips_timezone_len_chk
  check (length(btrim(timezone)) between 1 and 64);

comment on column public.trips.timezone is
  'IANA display zone for this trip. New orders snapshot it into orders.trip_timezone; the active row is mirrored into trip_settings.admin_timezone.';

create or replace function public.validate_trip_timezone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  new.timezone := public.require_timezone(new.timezone);
  return new;
end;
$fn$;

drop trigger if exists trips_validate_timezone on public.trips;
create trigger trips_validate_timezone
  before insert or update of timezone on public.trips
  for each row execute function public.validate_trip_timezone();

comment on function public.validate_trip_timezone() is
  'BEFORE INSERT/UPDATE guard on trips: normalises and validates trips.timezone. Internal.';
revoke all on function public.validate_trip_timezone()
  from public, anon, authenticated, service_role;

-- A cached pre-0.37 admin panel still writes trip_settings.admin_timezone
-- directly. Keep the active trip in step with that legacy write; historical
-- orders keep their own trip_timezone snapshot. Drop this bridge once old panels
-- are no longer expected.
create or replace function public.sync_active_trip_timezone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_tz text;
begin
  if new.admin_timezone is distinct from old.admin_timezone then
    v_tz := public.require_timezone(new.admin_timezone);
    update public.trips
       set timezone = v_tz
     where is_active;
  end if;
  return new;
end;
$fn$;

drop trigger if exists trip_settings_sync_active_timezone on public.trip_settings;
create trigger trip_settings_sync_active_timezone
  after update of admin_timezone on public.trip_settings
  for each row execute function public.sync_active_trip_timezone();

comment on function public.sync_active_trip_timezone() is
  'Compatibility bridge: mirrors a legacy trip_settings.admin_timezone write into the active trip. Historical orders keep their snapshots. Internal.';
revoke all on function public.sync_active_trip_timezone()
  from public, anon, authenticated, service_role;

-- One active trip, enforced by the database rather than by the panel.
create unique index if not exists trips_one_active_idx
  on public.trips (is_active)
  where is_active;

create index if not exists trips_created_at_idx on public.trips (created_at desc);
create index if not exists trips_recent_idx
  on public.trips (created_at desc)
  where archived_at is null;

comment on table public.trips is
  'One row per jastip trip. Exactly one row has is_active = true; new orders are stamped with it.';
comment on column public.trips.is_active is
  'The active trip. Archiving (admin_start_trip) sets this false and is_open false in the same statement.';
comment on column public.trips.is_open is
  'Whether the PO for this trip accepts orders. Mirrored into trip_settings.is_open.';

-- ----------------------------------------------------------------------------
-- 1b. categories + couriers — the two lists the admin may edit (0.15.0)
--     Both are read by the storefront, so public read / admin write. Rows are
--     referenced by name (products.category, orders.courier) so a rename
--     cascades instead of orphaning history.
-- ----------------------------------------------------------------------------
create table if not exists public.categories (
  id         uuid        primary key default gen_random_uuid(),
  name       text        not null unique,
  created_at timestamptz not null default now(),
  constraint categories_name_len_chk check (length(btrim(name)) between 1 and 40)
);

create table if not exists public.couriers (
  id         uuid        primary key default gen_random_uuid(),
  name       text        not null unique,
  created_at timestamptz not null default now(),
  constraint couriers_name_len_chk check (length(btrim(name)) between 1 and 40)
);

-- 0.19.0: the admin chooses the courier checkout starts with. The foreign key
-- is what stops the default being deleted; a rename cascades into this column.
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

-- 0.18.0: transfer accounts. `selected_rank` is null for a bank the admin keeps
-- but does not show; 1 and 2 are the two buyers may transfer to. The partial
-- unique index is the database half of "at most two selected", so a direct
-- write cannot create a third.
create table if not exists public.bank_accounts (
  id                  uuid        primary key default gen_random_uuid(),
  bank_name           text        not null,
  account_holder_name text,
  account_number      text        not null,
  selected_rank       smallint,
  created_at          timestamptz not null default now(),
  constraint bank_accounts_name_len_chk check (length(btrim(bank_name)) between 1 and 60),
  constraint bank_accounts_holder_len_chk check (
    account_holder_name is null or length(btrim(account_holder_name)) between 1 and 80
  ),
  constraint bank_accounts_number_len_chk check (length(btrim(account_number)) between 4 and 40),
  constraint bank_accounts_rank_chk check (selected_rank is null or selected_rank in (1, 2))
);
alter table public.bank_accounts
  add column if not exists account_holder_name text;
alter table public.bank_accounts
  drop constraint if exists bank_accounts_holder_len_chk;
alter table public.bank_accounts
  add constraint bank_accounts_holder_len_chk check (
    account_holder_name is null or length(btrim(account_holder_name)) between 1 and 80
  );

create unique index if not exists bank_accounts_selected_rank_idx
  on public.bank_accounts (selected_rank)
  where selected_rank is not null;

comment on table public.categories is
  'Product categories. products.category references this by name, so a rename cascades.';
comment on table public.couriers is
  'Shipping couriers offered at checkout. orders.courier references this by name, so a rename keeps old orders matching their filter.';
comment on table public.bank_accounts is
  'Admin-managed transfer accounts. selected_rank 1/2 marks the at-most-two accounts shown to buyers.';
comment on column public.bank_accounts.selected_rank is
  '1 or 2 for a selected account; null when the account is kept but hidden. A partial unique index enforces the maximum of two.';

-- 0.19.0: the count guards are triggers, not policies, so they also cover a
-- direct PostgREST write by an admin. The advisory lock serialises two
-- concurrent inserts, which a plain count-then-insert would let through.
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

-- 0.38.0: the same advisory-locked cap for payment channels. Inactive rows still
-- count, so the panel must delete an unused test row instead of silently
-- exceeding the limit.
create or replace function public.enforce_payment_channel_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  perform pg_advisory_xact_lock(hashtext('jastip.payment_channels.max_ten'));
  if (select count(*) from public.payment_channels) >= 10 then
    raise exception 'Maksimal 10 metode pembayaran. Hapus salah satu dulu.'
      using errcode = '22023', hint = 'CHANNEL_LIMIT_REACHED';
  end if;
  return new;
end;
$fn$;

drop trigger if exists payment_channels_max_ten_trg on public.payment_channels;
create trigger payment_channels_max_ten_trg
  before insert on public.payment_channels
  for each row execute function public.enforce_payment_channel_limit();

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

-- The four categories and six couriers the frontend shipped before 0.15.0.
insert into public.categories (name) values
  ('Kuliner'), ('Oleh-oleh'), ('Fashion'), ('Kerajinan')
on conflict (name) do nothing;

insert into public.couriers (name) values
  ('GoSend'), ('Grab Express'), ('J&T'), ('JNE'), ('Lalamove'), ('Paxel')
on conflict (name) do nothing;

-- 0.29.0: manual delivery options. Guarded so a project already at the ten-courier
-- limit can still re-run schema.sql without hitting COURIER_LIMIT_REACHED.
do $manual_couriers$
declare
  v_name text;
begin
  foreach v_name in array array[
    'Tanpa kurir (Ambil sendiri)',
    'Tanpa kurir (Diantar langsung)'
  ] loop
    if not exists (select 1 from public.couriers where name = v_name)
       and (select count(*) from public.couriers) < 10 then
      insert into public.couriers (name) values (v_name);
    end if;
  end loop;
end
$manual_couriers$;

-- ----------------------------------------------------------------------------
-- 2. products — catalogue managed by the admin
-- ----------------------------------------------------------------------------
create table if not exists public.products (
  id               uuid        primary key default gen_random_uuid(),
  name             text        not null,
  category         text        not null,
  store_location   text,
  price            bigint      not null,
  jastip_fee       bigint      not null default 10000,
  quota_available  int         not null,
  -- The allowance the admin sets per trip. quota_available is what is left of
  -- it; admin_start_trip() copies this back into quota_available.
  quota_per_trip   int         not null,
  -- 0.21.0: archived_at hides a product from the storefront without deleting
  -- it (order_items references products with ON DELETE RESTRICT). trip_id tags
  -- the trip a product was created for, so the panel can copy from an old trip.
  archived_at      timestamptz,
  trip_id          uuid,
  image_url        text,
  description      text,
  created_at       timestamptz not null default now(),
  constraint products_name_len_chk check (length(btrim(name)) between 1 and 120),
  constraint products_price_chk    check (price >= 0),
  constraint products_fee_chk      check (jastip_fee >= 0),
  constraint products_quota_chk    check (quota_available >= 0),
  constraint products_quota_per_trip_chk check (quota_per_trip >= 0),
  constraint products_desc_chk     check (description is null or length(btrim(description)) <= 500)
);

-- 0.21.0: the archive flag and the trip tag. `create table if not exists` never
-- adds columns to an existing deployment, so they are added explicitly.
alter table public.products add column if not exists archived_at timestamptz;
alter table public.products add column if not exists trip_id uuid;

do $do$
begin
  if not exists (select 1 from pg_constraint where conname = 'products_trip_fk') then
    alter table public.products
      add constraint products_trip_fk
      foreign key (trip_id) references public.trips (id)
      on update cascade on delete restrict;
  end if;
end;
$do$;

create index if not exists products_trip_idx on public.products (trip_id);
create index if not exists products_archived_idx
  on public.products (archived_at) where archived_at is not null;

comment on column public.products.archived_at is
  'When set, the product is hidden from buyers but kept for order history. A FRESH trip start archives every active product.';
comment on column public.products.trip_id is
  'The trip a product was created for. Null on rows that predate 0.21.0 and were never attributed.';

-- New products inherit the active trip unless the caller supplies one, so the
-- panel and a direct PostgREST insert both end up attributed.
create or replace function public.set_product_trip()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if new.trip_id is null then
    select t.id into new.trip_id
      from public.trips t
     where t.is_active;
  end if;
  return new;
end;
$fn$;

drop trigger if exists products_set_trip on public.products;
create trigger products_set_trip
  before insert on public.products
  for each row execute function public.set_product_trip();

-- Existing deployments: `create table if not exists` never adds columns, so the
-- product description is added explicitly (0.8.0).
-- 0.15.0: the four-value CHECK could not admit a category the admin added, so
-- it becomes a foreign key into public.categories. Guarded: a project carrying
-- an unexpected value keeps working instead of failing the whole script.
alter table public.products drop constraint if exists products_category_chk;

do $do$
begin
  if exists (select 1 from public.products p
              where not exists (select 1 from public.categories c where c.name = p.category)) then
    raise notice 'products.category has values outside public.categories — skipping the foreign key';
  elsif not exists (select 1 from pg_constraint where conname = 'products_category_fk') then
    alter table public.products
      add constraint products_category_fk
      foreign key (category) references public.categories (name)
      on update cascade on delete restrict;
  end if;
end;
$do$;

alter table public.products add column if not exists description text;
alter table public.products drop constraint if exists products_desc_chk;
alter table public.products add constraint products_desc_chk
  check (description is null or length(btrim(description)) <= 500);

-- 0.12.0: the per-trip allowance. Orders decrement quota_available, so the
-- remaining number could never say what the product was stocked with; a new
-- trip inherited the previous trip's remainders. Existing products are seeded
-- with their remainder — the only number the data has.
alter table public.products add column if not exists quota_per_trip int;
update public.products set quota_per_trip = quota_available where quota_per_trip is null;
alter table public.products alter column quota_per_trip set not null;
alter table public.products drop constraint if exists products_quota_per_trip_chk;
alter table public.products add constraint products_quota_per_trip_chk
  check (quota_per_trip >= 0);

create index if not exists products_category_idx   on public.products (category);
create index if not exists products_created_at_idx on public.products (created_at desc);
create index if not exists products_name_idx       on public.products (lower(name));

-- ----------------------------------------------------------------------------
-- 3. orders / order_items
-- ----------------------------------------------------------------------------
create table if not exists public.orders (
  id                uuid        primary key default gen_random_uuid(),
  order_code        text        not null unique,
  customer_name     text        not null,
  customer_wa       text        not null,
  shipping_address  text        not null,
  courier           text        not null,
  total_amount      bigint      not null default 0,
  dp_amount         bigint      not null default 0,
  remaining_amount  bigint      not null default 0,
  payment_scheme    text        not null default 'DP',
  -- 0.38.0: where the buyer was told to pay. `id` is for admin filtering;
  -- `payment_channel` is the immutable public snapshot used by invoices and
  -- cek.html. Null for orders placed before this version.
  payment_channel_id uuid       references public.payment_channels (id) on delete set null,
  payment_channel   jsonb,
  status            text        not null default 'PENDING_DP',
  -- Consent evidence: set only when the buyer ticked the terms checkbox.
  terms_accepted_at timestamptz,
  terms_version     text,
  -- 0.32.0 settlement: when/whom confirmed the remaining balance collected.
  settled_at        timestamptz,
  settled_by        uuid,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint orders_code_len_chk  check (length(order_code) between 6 and 40),
  constraint orders_amounts_chk   check (total_amount >= 0 and dp_amount >= 0 and remaining_amount >= 0),
  constraint orders_amount_sum_chk check (dp_amount + remaining_amount = total_amount),
  constraint orders_scheme_chk    check (payment_scheme in ('DP', 'FULL')),
  constraint orders_payment_channel_chk check (
    payment_channel is null
    or (jsonb_typeof(payment_channel) = 'object' and pg_column_size(payment_channel) <= 8192)
  ),
  constraint orders_status_chk    check (status in ('PENDING_DP', 'DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED', 'CANCELLED'))
);

-- Existing deployments: add the channel columns and their FK. The snapshot is
-- JSONB so an old order keeps the exact account/QRIS instructions it saw.
alter table public.orders add column if not exists payment_channel_id uuid;
alter table public.orders add column if not exists payment_channel jsonb;
do $fn$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'orders_payment_channel_id_fk'
       and conrelid = 'public.orders'::regclass
  ) then
    alter table public.orders
      add constraint orders_payment_channel_id_fk
      foreign key (payment_channel_id)
      references public.payment_channels (id) on delete set null;
  end if;
end
$fn$;

alter table public.orders drop constraint if exists orders_payment_channel_chk;
alter table public.orders add constraint orders_payment_channel_chk
  check (
    payment_channel is null
    or (jsonb_typeof(payment_channel) = 'object' and pg_column_size(payment_channel) <= 8192)
  );

create index if not exists orders_payment_channel_idx
  on public.orders (payment_channel_id);

comment on column public.orders.payment_channel is
  'Immutable public payment-channel snapshot at order time. Used by invoices and cek.html; never resolved from the live payment_channels row.';
comment on column public.orders.payment_channel_id is
  'Reference to the channel chosen at checkout. Null on pre-0.38.0 orders and after a channel is deleted; the JSON snapshot still renders.';

-- 0.15.0 — tracking, captured when an order moves to Dikirim. Nullable: every
-- order placed before this version has none, and the requirement is enforced at
-- the transition (apply_order_status), not by NOT NULL.
alter table public.orders add column if not exists tracking_number text;
alter table public.orders add column if not exists tracking_url text;

alter table public.orders drop constraint if exists orders_tracking_len_chk;
alter table public.orders add constraint orders_tracking_len_chk
  check (
    (tracking_number is null or length(btrim(tracking_number)) between 1 and 60)
    and (tracking_url is null or length(btrim(tracking_url)) between 1 and 300)
  );

-- 0.15.1 — length alone let a `javascript:` link be stored. The panel and
-- cek.js both refuse to render one, but the table is the one place every
-- consumer has to pass through. NOT VALID: old rows are left untouched.
alter table public.orders drop constraint if exists orders_tracking_url_scheme_chk;
alter table public.orders add constraint orders_tracking_url_scheme_chk
  check (tracking_url is null or btrim(tracking_url) ~* '^https?://[^[:space:]]+$')
  not valid;

comment on column public.orders.tracking_number is
  'Courier receipt (nomor resi), captured when the order moves to SHIPPED.';
comment on column public.orders.tracking_url is
  'Optional tracking page, http(s) only. Shown on cek.html so the buyer can follow the parcel.';

-- 0.15.0 — Disiapkan sits between Dibeli and Dikirim.
alter table public.orders drop constraint if exists orders_status_chk;
alter table public.orders add constraint orders_status_chk
  check (status in ('PENDING_DP', 'DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED', 'CANCELLED'));

-- Existing deployments: `create table if not exists` never adds columns. Every
-- order placed before 0.9.0 was a DP order, so 'DP' is the correct backfill.
alter table public.orders add column if not exists payment_scheme text not null default 'DP';
alter table public.orders drop constraint if exists orders_scheme_chk;
alter table public.orders add constraint orders_scheme_chk
  check (payment_scheme in ('DP', 'FULL'));

comment on column public.orders.payment_scheme is
  'DP = 50% deposit now, balance on delivery; FULL = paid in full up front (dp_amount = total, remaining_amount = 0).';

-- 0.17.0 — checkout consent. Nullable: every order placed before this version
-- has none, and the RPC records it only when the payload says it was accepted.
alter table public.orders add column if not exists terms_accepted_at timestamptz;
alter table public.orders add column if not exists terms_version text;

alter table public.orders drop constraint if exists orders_terms_version_len_chk;
alter table public.orders add constraint orders_terms_version_len_chk
  check (terms_version is null or length(btrim(terms_version)) <= 64);

comment on column public.orders.terms_accepted_at is
  'When the buyer accepted the store terms. Null for orders placed before 0.17.0 or without terms configured.';
comment on column public.orders.terms_version is
  'Opaque token for the terms wording accepted (see termsVersion() in js/config.js).';

-- 0.11.0 — which trip this order belongs to. trip_city is a snapshot so an old
-- order still reads correctly after the trip is renamed.
alter table public.orders add column if not exists trip_id uuid;
alter table public.orders add column if not exists trip_city text;

-- 0.37.0 — the trip's display zone at order time. A trip's zone can change and
-- a later trip can run in another zone, so an old order must keep its own.
-- Nullable: pre-0.37 rows and unknown history fall back to the current setting.
alter table public.orders add column if not exists trip_timezone text;
update public.orders o
   set trip_timezone = coalesce(
     (select t.timezone from public.trips t where t.id = o.trip_id),
     public.safe_timezone(
       (select admin_timezone from public.trip_settings where id = 1)
     )
   )
 where o.trip_timezone is null or btrim(o.trip_timezone) = '';
alter table public.orders drop constraint if exists orders_trip_timezone_len_chk;
alter table public.orders add constraint orders_trip_timezone_len_chk
  check (trip_timezone is null or length(btrim(trip_timezone)) between 1 and 64);

comment on column public.orders.trip_id is
  'The trip active when the order was placed. Nullable only for rows that predate the backfill below.';
comment on column public.orders.trip_city is
  'Snapshot of trips.city at order time, so an old order still reads correctly after a rename.';
comment on column public.orders.trip_timezone is
  'Snapshot of trips.timezone at order time. Nullable for pre-0.37 rows; readers fall back to trip_settings.admin_timezone.';

do $do$
begin
  if not exists (select 1 from pg_constraint where conname = 'orders_trip_fk') then
    alter table public.orders
      add constraint orders_trip_fk
      foreign key (trip_id) references public.trips (id) on delete restrict;
  end if;
end;
$do$;

create index if not exists orders_trip_idx on public.orders (trip_id, created_at desc);

create index if not exists orders_status_idx     on public.orders (status);
create index if not exists orders_created_at_idx on public.orders (created_at desc);
create index if not exists orders_wa_idx         on public.orders (customer_wa);
-- Partial index: the expiry sweep only ever scans unpaid orders, oldest first.
create index if not exists orders_pending_age_idx
  on public.orders (created_at)
  where status = 'PENDING_DP';

-- 0.11.0 backfill, idempotent. An existing project's orders are attributed to
-- the trip that is active now — the only guess available, since nothing older
-- recorded which trip an order was placed under. A fresh install has no orders,
-- so no trip is invented here: the Trip tab creates the first one on save.
insert into public.trips (city, timezone, close_date, arrival_estimate, is_open, is_active)
select coalesce(nullif(btrim(ts.destination_city), ''), 'Trip sebelumnya'),
       public.safe_timezone(ts.admin_timezone),
       ts.close_date,
       ts.arrival_estimate,
       coalesce(ts.is_open, false),
       true
  from public.trip_settings ts
 where ts.id = 1
   and not exists (select 1 from public.trips where is_active)
   and exists (select 1 from public.orders);

update public.orders o
   set trip_id   = t.id,
       trip_city = t.city
  from public.trips t
 where t.is_active
   and o.trip_id is null;

-- 0.21.0: attribute the existing catalogue to the trip that is active now.
-- Null-only, so a re-run never moves a product that already has a trip.
update public.products p
   set trip_id = t.id
  from public.trips t
 where t.is_active
   and p.trip_id is null;

create table if not exists public.order_items (
  id                 uuid   primary key default gen_random_uuid(),
  order_id           uuid   not null references public.orders (id)   on delete cascade,
  product_id         uuid   not null references public.products (id) on delete restrict,
  quantity           int    not null,
  notes              text,
  price_at_purchase  bigint not null,
  fee_at_purchase    bigint not null default 0,
  constraint order_items_qty_chk   check (quantity > 0),
  constraint order_items_price_chk check (price_at_purchase >= 0),
  constraint order_items_fee_chk   check (fee_at_purchase >= 0),
  constraint order_items_notes_chk check (notes is null or length(notes) <= 200)
);

create index if not exists order_items_order_idx   on public.order_items (order_id);
create index if not exists order_items_product_idx on public.order_items (product_id);

-- 0.24.0 — labelled additional charges on an order (parkir, packing, …).
-- Rows, not a column: the invoice, the panel and lookup_order all derive the
-- same total from these. Written only by admin_set_order_fees().
create table if not exists public.order_fees (
  id         uuid        primary key default gen_random_uuid(),
  order_id   uuid        not null references public.orders (id) on delete cascade,
  label      text        not null,
  amount     bigint      not null,
  created_at timestamptz not null default now(),
  constraint order_fees_label_chk  check (length(btrim(label)) between 1 and 60),
  constraint order_fees_amount_chk check (amount > 0 and amount <= 50000000)
);

create index if not exists order_fees_order_idx on public.order_fees (order_id, created_at);

comment on table public.order_fees is
  'Labelled additional charges on an order. Included in orders.total_amount. Written only by admin_set_order_fees().';

-- Existing deployments: `create table if not exists` never adds columns, so the
-- column is added explicitly. Backfills `now()` for pre-existing rows.
alter table public.orders add column if not exists updated_at timestamptz not null default now();

-- 0.32.0 settlement. Nullable and un-backfilled: `settled_at is null` means
-- "not settled", which is the correct reading of every pre-0.32 order.
alter table public.orders add column if not exists settled_at timestamptz;
alter table public.orders add column if not exists settled_by uuid;

comment on column public.orders.settled_at is
  'When the remaining balance was confirmed collected (Tandai Lunas). Null means not settled; remaining_amount still reads as the billed balance.';
comment on column public.orders.settled_by is
  'auth.uid() of the admin who confirmed settlement. Plain uuid, like order_edits.actor.';

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists orders_set_updated_at on public.orders;
create trigger orders_set_updated_at
  before update on public.orders
  for each row execute function public.set_updated_at();

-- 0.32.0: once the balance is settled, no later item/fee edit may move the
-- money columns. A trigger enforces this for every write path instead of
-- trusting admin_update_order_items()/admin_set_order_fees() to remember.
-- admin_settle_order() only writes settled_at/settled_by, so it passes.
create or replace function public.freeze_settled_amounts()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  if old.settled_at is not null
     and (new.total_amount     is distinct from old.total_amount
          or new.dp_amount        is distinct from old.dp_amount
          or new.remaining_amount is distinct from old.remaining_amount) then
    raise exception 'Pesanan yang sudah lunas tidak bisa diubah nominalnya.'
      using errcode = '22023', hint = 'ORDER_SETTLED';
  end if;
  return new;
end;
$fn$;

comment on function public.freeze_settled_amounts() is
  'BEFORE UPDATE guard on orders: refuses a total/dp/remaining change once settled_at is set. Internal.';

drop trigger if exists orders_freeze_settled on public.orders;
create trigger orders_freeze_settled
  before update on public.orders
  for each row execute function public.freeze_settled_amounts();

-- ----------------------------------------------------------------------------
-- 3b. order_events — append-only status history
--     Written only by the two RPCs (SECURITY DEFINER), read by the admin.
--     `actor` is auth.uid() for admin actions and null for customer-created
--     orders, so "who cancelled this?" is answerable after the fact.
-- ----------------------------------------------------------------------------
create table if not exists public.order_events (
  id          bigint      generated always as identity primary key,
  order_id    uuid        not null references public.orders (id) on delete cascade,
  from_status text,
  to_status   text        not null,
  actor       uuid,
  created_at  timestamptz not null default now(),
  constraint order_events_to_chk check (to_status in ('PENDING_DP', 'DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED', 'CANCELLED')),
  constraint order_events_from_chk check (from_status is null or from_status in ('PENDING_DP', 'DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED', 'CANCELLED'))
);

create index if not exists order_events_order_idx on public.order_events (order_id, created_at desc);

-- ----------------------------------------------------------------------------
-- 3c. order_edits — append-only record of admin edits to an order
--     order_events is status history: its from/to columns are constrained to
--     the status enum, so a changed address, courier or item set has nowhere
--     to live there. This table carries the before/after of every field edit,
--     written only by the admin edit RPCs (SECURITY DEFINER). `actor` is
--     auth.uid() from assert_admin(), so "who changed this?" is answerable.
-- ----------------------------------------------------------------------------
create table if not exists public.order_edits (
  id          bigint      generated always as identity primary key,
  order_id    uuid        not null references public.orders (id) on delete cascade,
  actor       uuid,
  kind        text        not null,
  before      jsonb       not null default '{}'::jsonb,
  after       jsonb       not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  constraint order_edits_kind_chk check (kind in ('DETAILS', 'SCHEME', 'ITEMS', 'FEES'))
);

create index if not exists order_edits_order_idx on public.order_edits (order_id, created_at desc);

-- ----------------------------------------------------------------------------
-- 3b. Admin identity — who may write
--     `authenticated` is a role, not an authorisation: public sign-up hands it
--     to anyone with an email address. Admin rights come from membership in
--     public.admins instead, resolved once through is_admin().
--
--     Clients hold no privilege on this table — not even SELECT — so the admin
--     roster cannot be enumerated and cannot leak. The panel asks is_admin()
--     for a boolean. There are deliberately no policies on it either; RLS with
--     no policy and no grant denies everything but the owner.
--
--     Bootstrap (SQL editor, runs as postgres):
--       select public.grant_admin('you@example.com');
--       select public.revoke_admin('you@example.com');
-- ----------------------------------------------------------------------------
create table if not exists public.admins (
  user_id    uuid        primary key references auth.users (id) on delete cascade,
  label      text,
  created_at timestamptz not null default now()
);

alter table public.admins enable row level security;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (select 1 from public.admins a where a.user_id = auth.uid());
$fn$;

comment on function public.is_admin() is
  'True when auth.uid() is listed in public.admins. SECURITY DEFINER so policies can consult the roster without granting anyone access to it.';

create or replace function public.assert_admin()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.is_admin() then
    raise exception 'Akses ditolak: akun ini tidak terdaftar sebagai admin.'
      using errcode = '42501', hint = 'FORBIDDEN';
  end if;
  return v_uid;
end;
$fn$;

comment on function public.assert_admin() is
  'Raises 42501 unless auth.uid() is an admin; returns the caller id for audit columns.';

-- Ops helpers. SECURITY DEFINER + revoked from every client role, so they are
-- only reachable from the SQL editor (postgres), never through PostgREST.
create or replace function public.grant_admin(p_email text)
returns uuid
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $fn$
declare
  v_id uuid;
begin
  select u.id into v_id from auth.users u where lower(u.email) = lower(trim(p_email));
  if v_id is null then
    raise exception 'Tidak ada akun dengan email %. Daftarkan dulu di Supabase Auth.', p_email
      using errcode = 'P0002', hint = 'USER_NOT_FOUND';
  end if;

  insert into public.admins (user_id, label)
  values (v_id, lower(trim(p_email)))
  on conflict (user_id) do nothing;

  return v_id;
end;
$fn$;

create or replace function public.revoke_admin(p_email text)
returns boolean
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $fn$
begin
  delete from public.admins a
   using auth.users u
   where u.id = a.user_id
     and lower(u.email) = lower(trim(p_email));

  return found;
end;
$fn$;

revoke all on table public.admins from anon, authenticated;
revoke all on function public.is_admin()           from public, anon;
grant  execute on function public.is_admin()       to authenticated;
revoke all on function public.assert_admin()       from public, anon, authenticated;
revoke all on function public.grant_admin(text)    from public, anon, authenticated;
revoke all on function public.revoke_admin(text)   from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 4. Row Level Security
--    RLS is enabled but NOT forced: the table owner (postgres) and
--    service_role keep full access, which is what the SECURITY DEFINER RPC
--    needs. Every client-facing path is still restricted by the policies below.
-- ----------------------------------------------------------------------------
alter table public.trip_settings enable row level security;
alter table public.products      enable row level security;
alter table public.orders        enable row level security;
alter table public.order_items   enable row level security;
alter table public.order_events  enable row level security;
alter table public.order_edits   enable row level security;
alter table public.order_fees    enable row level security;
alter table public.trips         enable row level security;
alter table public.categories    enable row level security;
alter table public.couriers      enable row level security;
alter table public.bank_accounts enable row level security;

-- trip_settings ---------------------------------------------------------------
drop policy if exists trip_settings_public_read on public.trip_settings;
create policy trip_settings_public_read
  on public.trip_settings for select
  to anon, authenticated
  using (true);

drop policy if exists trip_settings_admin_insert on public.trip_settings;
create policy trip_settings_admin_insert
  on public.trip_settings for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists trip_settings_admin_update on public.trip_settings;
create policy trip_settings_admin_update
  on public.trip_settings for update
  to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists trip_settings_admin_delete on public.trip_settings;
create policy trip_settings_admin_delete
  on public.trip_settings for delete
  to authenticated
  using (public.is_admin());

-- trips -----------------------------------------------------------------------
--  Admin only. The storefront never reads trips; it reads the mirror in
--  trip_settings, so the customer-facing surface stays exactly as it was.
drop policy if exists trips_admin_read on public.trips;
create policy trips_admin_read
  on public.trips for select
  to authenticated
  using (public.is_admin());

drop policy if exists trips_admin_insert on public.trips;
create policy trips_admin_insert
  on public.trips for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists trips_admin_update on public.trips;
create policy trips_admin_update
  on public.trips for update
  to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists trips_admin_delete on public.trips;
create policy trips_admin_delete
  on public.trips for delete
  to authenticated
  using (public.is_admin());

-- products --------------------------------------------------------------------
-- 0.21.0: buyers only see the current catalogue. Archived rows stay readable
-- for admins (the second policy) because order history still points at them.
drop policy if exists products_public_read on public.products;
create policy products_public_read
  on public.products for select
  to anon, authenticated
  using (archived_at is null);

drop policy if exists products_admin_read on public.products;
create policy products_admin_read
  on public.products for select
  to authenticated
  using (public.is_admin());

drop policy if exists products_admin_insert on public.products;
create policy products_admin_insert
  on public.products for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists products_admin_update on public.products;
create policy products_admin_update
  on public.products for update
  to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists products_admin_delete on public.products;
create policy products_admin_delete
  on public.products for delete
  to authenticated
  using (public.is_admin());

-- categories + couriers (0.15.0) ---------------------------------------------
drop policy if exists categories_public_read on public.categories;
create policy categories_public_read
  on public.categories for select
  to anon, authenticated
  using (true);

drop policy if exists categories_admin_insert on public.categories;
create policy categories_admin_insert
  on public.categories for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists categories_admin_update on public.categories;
create policy categories_admin_update
  on public.categories for update
  to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists categories_admin_delete on public.categories;
create policy categories_admin_delete
  on public.categories for delete
  to authenticated
  using (public.is_admin());

drop policy if exists couriers_public_read on public.couriers;
create policy couriers_public_read
  on public.couriers for select
  to anon, authenticated
  using (true);

drop policy if exists couriers_admin_insert on public.couriers;
create policy couriers_admin_insert
  on public.couriers for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists couriers_admin_update on public.couriers;
create policy couriers_admin_update
  on public.couriers for update
  to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists couriers_admin_delete on public.couriers;
create policy couriers_admin_delete
  on public.couriers for delete
  to authenticated
  using (public.is_admin());

-- bank_accounts (0.18.0) -----------------------------------------------------
-- Buyers (anon or signed in) only see the selected accounts. Admins see every
-- account so they can manage the hidden ones too.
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

-- payment_channels (0.38.0) -------------------------------------------------
-- Buyers only see active destinations. Admins see inactive rows so they can
-- restore them. No client role holds INSERT/UPDATE/DELETE; the admin RPCs are
-- the only write paths.
alter table public.payment_channels enable row level security;
drop policy if exists payment_channels_public_read on public.payment_channels;
create policy payment_channels_public_read
  on public.payment_channels for select
  to anon, authenticated
  using (is_active);

drop policy if exists payment_channels_admin_read on public.payment_channels;
create policy payment_channels_admin_read
  on public.payment_channels for select
  to authenticated
  using (public.is_admin());

-- Explicit grants as well as policies: Supabase's default privileges cover new
-- tables, but a project that hardened them should not lose the lists.
grant select on public.categories, public.couriers to anon, authenticated;
grant insert, update, delete on public.categories, public.couriers to authenticated;
grant select on public.bank_accounts to anon, authenticated;
grant insert, update, delete on public.bank_accounts to authenticated;
grant select on public.payment_channels to anon, authenticated;

-- orders ----------------------------------------------------------------------
-- Removed in v0.5.0: `orders_public_insert` and `order_items_public_insert`
-- let an anon client POST a row straight to PostgREST with a fabricated
-- total_amount and no quota deduction. They are dropped here so re-running
-- this file on an existing project closes the hole.
--
-- Removed in v0.5.0: `orders_admin_update` (using true with check true) let any
-- authenticated session rewrite total_amount. Status moves go through
-- admin_set_order_status() instead.
drop policy if exists orders_public_insert      on public.orders;
drop policy if exists orders_admin_update       on public.orders;
drop policy if exists order_items_public_insert on public.order_items;

drop policy if exists orders_admin_read on public.orders;
create policy orders_admin_read
  on public.orders for select
  to authenticated
  using (public.is_admin());

-- order_items -----------------------------------------------------------------
drop policy if exists order_items_admin_read on public.order_items;
create policy order_items_admin_read
  on public.order_items for select
  to authenticated
  using (public.is_admin());

-- order_events ----------------------------------------------------------------
drop policy if exists order_events_admin_read on public.order_events;
create policy order_events_admin_read
  on public.order_events for select
  to authenticated
  using (public.is_admin());

-- order_edits -----------------------------------------------------------------
-- Read-only for admins, like the other order tables. The edit RPCs write as the
-- table owner, so no client role needs INSERT here.
drop policy if exists order_edits_admin_read on public.order_edits;
create policy order_edits_admin_read
  on public.order_edits for select
  to authenticated
  using (public.is_admin());

-- order_fees ------------------------------------------------------------------
-- Read-only for admins; the fee RPC writes as the table owner.
drop policy if exists order_fees_admin_read on public.order_fees;
create policy order_fees_admin_read
  on public.order_fees for select
  to authenticated
  using (public.is_admin());

-- ----------------------------------------------------------------------------
-- 5. Explicit table privileges. Supabase grants broad access by default, so
--    we narrow it down and let the policies above be the only gate.
--
--    orders / order_items / order_events are read-only for every client. The
--    two RPCs are SECURITY DEFINER and write as the table owner, so no client
--    needs INSERT or UPDATE on them. Revoking here is what makes a forged
--    order fail even if a policy were ever loosened by mistake.
-- ----------------------------------------------------------------------------
revoke all on table public.trip_settings, public.products, public.orders,
                    public.order_items, public.order_events, public.order_edits,
                    public.order_fees, public.trips
  from anon, authenticated;

grant select on table public.trip_settings, public.products to anon, authenticated;
grant insert, update, delete on table public.trip_settings, public.products to authenticated;

grant select on table public.orders, public.order_items, public.order_events,
                  public.order_edits, public.order_fees
  to authenticated;
-- trips: admin-only, like the roster. anon keeps no privilege at all.
grant select, insert, update, delete on table public.trips to authenticated;

-- ----------------------------------------------------------------------------
-- 5b. Shared helpers
--     One definition each of the two rules that would otherwise be copied into
--     every RPC that touches money or a WhatsApp number. `order_amounts` is the
--     single source of the DP ceiling; `normalize_wa` is the single source of
--     the 62… form. Internal: revoked from the client roles.
-- ----------------------------------------------------------------------------
create or replace function public.order_amounts(p_total bigint, p_scheme text)
returns table (dp_amount bigint, remaining_amount bigint)
language sql
immutable
set search_path = ''
as $fn$
  with input as (
    select greatest(coalesce(p_total, 0), 0)::bigint as total,
           case when upper(btrim(coalesce(p_scheme, 'DP'))) = 'FULL' then 100 else 50 end as pct
  ), calc as (
    select total, least((ceil((total * pct)::numeric / 10000) * 100)::bigint, total) as dp
      from input
  )
  select dp, total - dp from calc;
$fn$;

comment on function public.order_amounts(bigint, text) is
  'DP/FULL amount split in whole Rupiah: 50% rounded up to Rp 100, or 100%. Internal.';

revoke all on function public.order_amounts(bigint, text) from public, anon, authenticated;

create or replace function public.order_totals(p_order_id uuid)
returns table (items_total bigint, fees_total bigint, total bigint)
language sql
stable
security definer
set search_path = ''
as $fn$
  with items as (
    select coalesce(sum(oi.quantity * (oi.price_at_purchase + oi.fee_at_purchase)), 0)::bigint as amount
      from public.order_items oi
     where oi.order_id = p_order_id
  ), fees as (
    select coalesce(sum(f.amount), 0)::bigint as amount
      from public.order_fees f
     where f.order_id = p_order_id
  )
  select i.amount, f.amount, (i.amount + f.amount)::bigint
    from items i, fees f;
$fn$;

comment on function public.order_totals(uuid) is
  'Item total + additional fees + grand total for one order. Internal.';

revoke all on function public.order_totals(uuid) from public, anon, authenticated;

create or replace function public.normalize_wa(p_raw text)
returns text
language sql
immutable
set search_path = ''
as $fn$
  select case
           when digits like '0%'  then '62' || substr(digits, 2)
           when digits like '62%' then digits
           else '62' || digits
         end
    from (select regexp_replace(coalesce(p_raw, ''), '\D', '', 'g') as digits) d;
$fn$;

comment on function public.normalize_wa(text) is
  'Indonesian WhatsApp number in 62… digits-only form. Internal.';

revoke all on function public.normalize_wa(text) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 6. RPC: submit_jastip_order(payload jsonb)
--
--    Atomic order creation: validates the payload, locks the product rows,
--    re-prices everything server-side (client prices are ignored), deducts
--    quota, and writes orders + order_items + order_events in one transaction.
--
--    Payload shape:
--      {
--        "customer_name":    "Budi Santoso",
--        "customer_wa":      "08123456789",
--        "shipping_address": "Jl. Merdeka No. 1, Jakarta Pusat",
--        "courier":          "JNE REG",
--        "payment_scheme":   "DP" | "FULL",   -- optional, defaults to "DP"
--        "items": [
--          { "product_id": "<uuid>", "quantity": 2, "notes": "yang pedas" }
--        ]
--      }
--
--    Buyers get exactly two payment options: 50% DP or 100% full. The percentage
--    is a server constant, never read from trip_settings (deprecated) or the
--    client, so a tampered payload cannot buy on a 10% deposit.
--
--    Returns: { order_id, order_code, customer_name, total_amount, dp_amount,
--               dp_percentage, remaining_amount, payment_scheme, status,
--               trip_id, trip_city, trip_timezone }
--
--    Error codes (supabase-js exposes error.code / error.hint):
--      22023  VALIDATION_ERROR     invalid payload
--      P0002  PRODUCT_NOT_FOUND    product id does not exist or is archived
--      P0003  OUT_OF_STOCK         quota_available < quantity
--      P0004  TRIP_CLOSED          trip closed or close_date passed
--      P0005  TRIP_NOT_CONFIGURED  no trip_settings row
--      23505  ORDER_CODE_FAILED    could not generate a unique order_code
--      P0001  INTERNAL_ERROR       unexpected failure (details only in logs)
-- ----------------------------------------------------------------------------
create or replace function public.submit_jastip_order(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  c_max_items constant int := 50;
  c_max_qty   constant int := 999;
  c_dp_pct    constant int := 50;

  v_settings   public.trip_settings;
  v_trip_id    uuid;
  v_trip_city  text;
  v_trip_tz    text;
  v_order_tz   text;
  v_scheme     text;
  v_pct        int;
  v_channel_id uuid;
  v_channel    public.payment_channels;
  v_channel_snapshot jsonb;
  v_terms_ok   boolean := false;
  v_terms_ver  text;
  v_name       text;
  v_wa         text;
  v_address    text;
  v_courier    text;
  v_items      jsonb;
  v_elem       jsonb;
  v_pid        uuid;
  v_qty        int;
  v_seen       uuid[] := '{}';
  v_found      int;
  v_locked     int := 0;
  v_row        record;
  v_subtotal   bigint := 0;
  v_total_fee  bigint := 0;
  v_total      bigint := 0;
  v_dp         bigint := 0;
  v_remaining  bigint := 0;
  v_order_id   uuid   := gen_random_uuid();
  v_order_code text;
  v_attempt    int    := 0;
begin
  -- ---- payload validation --------------------------------------------------
  if payload is null or jsonb_typeof(payload) <> 'object' then
    raise exception 'Data pesanan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_name := btrim(coalesce(payload ->> 'customer_name', ''));
  if length(v_name) < 3 or length(v_name) > 100 then
    raise exception 'Nama pemesan harus 3-100 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_wa := public.normalize_wa(payload ->> 'customer_wa');
  if length(v_wa) < 10 or length(v_wa) > 15 then
    raise exception 'Nomor WhatsApp tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_address := btrim(coalesce(payload ->> 'shipping_address', ''));
  if length(v_address) < 10 or length(v_address) > 400 then
    raise exception 'Alamat pengiriman harus 10-400 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_courier := btrim(coalesce(payload ->> 'courier', ''));
  if length(v_courier) < 2 or length(v_courier) > 60 then
    raise exception 'Kurir wajib dipilih.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Two payment options only. A missing key falls back to "DP" so a client
  -- cached before 0.9.0 keeps working; anything else is rejected outright.
  v_scheme := upper(btrim(coalesce(payload ->> 'payment_scheme', 'DP')));
  if v_scheme not in ('DP', 'FULL') then
    raise exception 'Metode pembayaran tidak dikenal.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  v_pct := case when v_scheme = 'FULL' then 100 else c_dp_pct end;

  -- 0.38.0: payment channel is orthogonal to the scheme. Validate the UUID
  -- shape before casting so a junk value never surfaces as a raw 22P02.
  if nullif(btrim(coalesce(payload ->> 'payment_channel_id', '')), '') is not null then
    if (payload ->> 'payment_channel_id')
         !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'Metode pembayaran tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_channel_id := (payload ->> 'payment_channel_id')::uuid;
  end if;

  -- Consent is recorded, not enforced: a client cached before 0.17.0 must still
  -- be able to check out, and the storefront is what requires the checkbox.
  -- Anything that is not an explicit yes leaves both columns null.
  v_terms_ok := lower(btrim(coalesce(payload ->> 'terms_accepted', 'false')))
                in ('true', 't', '1', 'yes');
  if v_terms_ok then
    v_terms_ver := left(nullif(btrim(coalesce(payload ->> 'terms_version', '')), ''), 64);
  end if;

  v_items := payload -> 'items';
  if v_items is null or jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) = 0 then
    raise exception 'Pesanan harus berisi minimal 1 produk.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  if jsonb_array_length(v_items) > c_max_items then
    raise exception 'Maksimal % produk per pesanan.', c_max_items
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- validate every element before casting so we never surface a raw 22P02
  for v_elem in select value from jsonb_array_elements(v_items) loop
    if jsonb_typeof(v_elem) <> 'object' then
      raise exception 'Format item pesanan tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    if coalesce(v_elem ->> 'product_id', '')
         !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'ID produk tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    v_pid := (v_elem ->> 'product_id')::uuid;
    if v_pid = any (v_seen) then
      raise exception 'Produk yang sama tidak boleh dikirim dua kali dalam satu pesanan.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_seen := v_seen || v_pid;

    if coalesce(v_elem ->> 'quantity', '') !~ '^[0-9]{1,3}$' then
      raise exception 'Jumlah produk harus bilangan bulat 1-999.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_qty := (v_elem ->> 'quantity')::int;
    if v_qty < 1 or v_qty > c_max_qty then
      raise exception 'Jumlah produk harus antara 1 dan %.', c_max_qty
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    if length(coalesce(v_elem ->> 'notes', '')) > 200 then
      raise exception 'Catatan per item maksimal 200 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end loop;

  -- ---- trip availability ---------------------------------------------------
  select * into v_settings from public.trip_settings where id = 1;
  if not found then
    raise exception 'Pengaturan trip belum dikonfigurasi oleh admin.'
      using errcode = 'P0005', hint = 'TRIP_NOT_CONFIGURED';
  end if;
  if not coalesce(v_settings.is_open, false) then
    raise exception 'Trip sedang ditutup. Silakan cek kembali nanti.'
      using errcode = 'P0004', hint = 'TRIP_CLOSED';
  end if;
  if v_settings.close_date is not null and v_settings.close_date <= now() then
    raise exception 'Batas waktu pemesanan sudah berakhir.'
      using errcode = 'P0004', hint = 'TRIP_CLOSED';
  end if;

  -- ---- payment channel ------------------------------------------------------
  -- Explicit choice wins. Otherwise use the store default when it is active,
  -- then the first active channel. An inactive default is ignored rather than
  -- blocking checkout, because an admin can write trip_settings directly.
  if v_channel_id is not null then
    select * into v_channel
      from public.payment_channels
     where id = v_channel_id;
    if not found then
      raise exception 'Metode pembayaran tidak ditemukan.'
        using errcode = 'P0002', hint = 'PAYMENT_CHANNEL_NOT_FOUND';
    end if;
    if not v_channel.is_active then
      raise exception 'Metode pembayaran sudah tidak aktif.'
        using errcode = '22023', hint = 'PAYMENT_CHANNEL_INACTIVE';
    end if;
  else
    if v_settings.default_payment_channel is not null then
      select * into v_channel
        from public.payment_channels
       where id = v_settings.default_payment_channel
         and is_active;
      if not found then
        v_channel := null;
      end if;
    end if;

    if v_channel.id is null then
      select * into v_channel
        from public.payment_channels
       where is_active
       order by sort_order, created_at, id
       limit 1;
    end if;
  end if;

  if v_channel.id is not null then
    v_channel_id := v_channel.id;
    v_channel_snapshot := jsonb_build_object(
      'id',                  v_channel.id,
      'kind',                v_channel.kind,
      'provider',            v_channel.provider,
      'label',               v_channel.label,
      'account_number',      v_channel.account_number,
      'account_holder_name', v_channel.account_holder_name,
      'qr_image_url',        v_channel.qr_image_url,
      'instructions',        v_channel.instructions
    );
  else
    v_channel_id := null;
    v_channel_snapshot := null;
  end if;

  -- ---- which trip is this? -------------------------------------------------
  -- Every order must belong to a trip: an unattributed order is exactly the
  -- problem this column exists to solve, so refuse rather than store null.
  -- The trip's zone is the order's display zone and the source of the order-code
  -- date prefix; the current setting is only a fallback for a bad row.
  select t.id, t.city, t.timezone into v_trip_id, v_trip_city, v_trip_tz
    from public.trips t
   where t.is_active;

  if v_trip_id is null then
    raise exception 'Pengaturan trip belum dikonfigurasi oleh admin.'
      using errcode = 'P0005', hint = 'TRIP_NOT_CONFIGURED';
  end if;

  v_order_tz := public.safe_timezone(
    coalesce(v_trip_tz, v_settings.admin_timezone)
  );

  -- ---- products must exist and still be on sale ----------------------------
  -- 0.21.0: an archived product is treated like a missing one. A stale cart or
  -- a direct RPC call must not buy a product the admin has retired.
  select count(*) into v_found
    from public.products p
   where p.id = any (v_seen)
     and p.archived_at is null;
  if v_found <> array_length(v_seen, 1) then
    raise exception 'Salah satu produk tidak ditemukan, sudah dihapus, atau tidak tersedia di trip ini.'
      using errcode = 'P0002', hint = 'PRODUCT_NOT_FOUND';
  end if;

  -- ---- reclaim quota held by abandoned orders ------------------------------
  -- Runs before the stock check, so a customer who arrives after a burst of
  -- unpaid orders is not blocked by phantom stock. If this checkout fails, the
  -- whole transaction (sweep included) rolls back, which is fine: the storefront
  -- also calls release_expired_orders() on load, in its own transaction.
  perform public.release_expired_orders();

  -- ---- lock rows (ordered by id -> no deadlocks), price server-side -------
  for v_row in
    select p.id, p.name, p.price, p.jastip_fee, p.quota_available,
           (e.value ->> 'quantity')::int as quantity
      from jsonb_array_elements(v_items) as e (value)
      join public.products p
        on p.id = (e.value ->> 'product_id')::uuid
       and p.archived_at is null
     order by p.id
       for update of p
  loop
    v_locked := v_locked + 1;

    if v_row.quota_available < v_row.quantity then
      raise exception 'Stok "%" tidak mencukupi (tersisa %).',
                      v_row.name, v_row.quota_available
        using errcode = 'P0003', hint = 'OUT_OF_STOCK';
    end if;

    v_subtotal  := v_subtotal  + (v_row.price * v_row.quantity);
    v_total_fee := v_total_fee + (v_row.jastip_fee * v_row.quantity);
  end loop;

  -- A row archived between the count above and the lock would silently drop out
  -- of the join; refuse instead of creating an order with fewer items.
  if v_locked <> array_length(v_seen, 1) then
    raise exception 'Salah satu produk tidak tersedia lagi. Muat ulang halaman.'
      using errcode = 'P0002', hint = 'PRODUCT_NOT_FOUND';
  end if;

  v_total := v_subtotal + v_total_fee;
  if v_total <= 0 then
    raise exception 'Total pesanan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Whole-rupiah arithmetic only. The split lives in order_amounts() so the
  -- checkout, the scheme edit and the item edit cannot disagree: 50% DP is
  -- rounded UP to the nearest Rp 100 (never under-pay) and capped at the total;
  -- 100% is simply the total. js/config.js calcAmountDue() mirrors it.
  select a.dp_amount, a.remaining_amount into v_dp, v_remaining
    from public.order_amounts(v_total, v_scheme) a;

  -- ---- create the order (retry on the unlikely order_code collision) ------
  loop
    v_attempt := v_attempt + 1;
    v_order_code := 'JL'
      || to_char((now() at time zone v_order_tz), 'YYMMDD')
      || '-'
      || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

    begin
      insert into public.orders (
        id, order_code, customer_name, customer_wa, shipping_address, courier,
        total_amount, dp_amount, remaining_amount, payment_scheme, status,
        terms_accepted_at, terms_version,
        trip_id, trip_city, trip_timezone,
        payment_channel_id, payment_channel
      ) values (
        v_order_id, v_order_code, v_name, v_wa, v_address, v_courier,
        v_total, v_dp, v_remaining, v_scheme, 'PENDING_DP',
        case when v_terms_ok then now() else null end, v_terms_ver,
        v_trip_id, v_trip_city, v_order_tz,
        v_channel_id, v_channel_snapshot
      );
      exit;
    exception when unique_violation then
      if v_attempt >= 5 then
        raise exception 'Gagal membuat kode pesanan. Silakan coba lagi.'
          using errcode = '23505', hint = 'ORDER_CODE_FAILED';
      end if;
    end;
  end loop;

  -- ---- persist items and deduct quota -------------------------------------
  for v_row in
    select p.id, p.name, p.price, p.jastip_fee,
           (e.value ->> 'quantity')::int as quantity,
           nullif(btrim(coalesce(e.value ->> 'notes', '')), '') as notes
      from jsonb_array_elements(v_items) as e (value)
      join public.products p on p.id = (e.value ->> 'product_id')::uuid
     order by p.id
  loop
    insert into public.order_items (
      order_id, product_id, quantity, notes, price_at_purchase, fee_at_purchase
    ) values (
      v_order_id, v_row.id, v_row.quantity, v_row.notes, v_row.price, v_row.jastip_fee
    );

    update public.products
       set quota_available = quota_available - v_row.quantity
     where id = v_row.id
       and quota_available >= v_row.quantity;

    if not found then
      raise exception 'Stok "%" tidak mencukupi.', v_row.name
        using errcode = 'P0003', hint = 'OUT_OF_STOCK';
    end if;
  end loop;

  -- ---- status history ------------------------------------------------------
  insert into public.order_events (order_id, from_status, to_status, actor)
  values (v_order_id, null, 'PENDING_DP', null);

  return jsonb_build_object(
    'order_id',         v_order_id,
    'order_code',       v_order_code,
    'customer_name',    v_name,
    'total_amount',     v_total,
    'dp_amount',        v_dp,
    'dp_percentage',    v_pct,
    'remaining_amount', v_remaining,
    'payment_scheme',   v_scheme,
    'payment_channel_id', v_channel_id,
    'payment_channel',  v_channel_snapshot,
    'status',           'PENDING_DP',
    'terms_accepted',   v_terms_ok,
    'terms_version',    v_terms_ver,
    'trip_id',          v_trip_id,
    'trip_city',        v_trip_city,
    'trip_timezone',    v_order_tz
  );

exception
  when others then
    -- Never leak schema/constraint internals to the browser.
    if sqlstate in ('22023', 'P0002', 'P0003', 'P0004', 'P0005', '23505') then
      raise;
    end if;
    raise warning 'submit_jastip_order failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Terjadi kesalahan saat memproses pesanan. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.submit_jastip_order(jsonb) is
  'Atomically creates an order (server-side pricing + quota deduction + optional terms consent). Callable by anon.';

-- Supabase's default privileges hand EXECUTE to anon/authenticated at CREATE
-- time, which `revoke ... from public` does not undo: name the roles explicitly
-- so the ACL is the same on a bare PostgreSQL as it is on Supabase.
revoke all on function public.submit_jastip_order(jsonb)
  from public, anon, authenticated;
grant execute on function public.submit_jastip_order(jsonb) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 7. RPC: admin_set_order_status(order_id uuid, status text)
--
--    The only way an order changes state. Wraps three things that must agree
--    with each other in one transaction:
--      1. quota compensation — cancelling returns stock, un-cancelling
--         re-reserves it (and fails loudly when the stock is gone)
--      2. the status update itself (orders_status_chk still applies)
--      3. an order_events row with the acting admin
--
--    Transitions are forward-only since 0.16.0: PENDING_DP -> … -> COMPLETED,
--    skipping steps is allowed, CANCELLED is reachable from any status, and a
--    cancelled order can be reactivated but never back to PENDING_DP (the
--    expiry sweeper owns that state and would cancel it again).
--
--    `for update` on the order row serialises concurrent admin clicks, so a
--    double click cannot restore the same quota twice.
--
--    Callable by admins only. assert_admin() checks membership because the
--    function runs as the owner and therefore bypasses RLS; the policies are
--    no help here, so this check is the whole gate.
--
--    Returns: { status, previous, changed }
--    Error codes: 22023 VALIDATION_ERROR or INVALID_TRANSITION (backwards
--                 move), P0002 ORDER_NOT_FOUND, P0003 OUT_OF_STOCK
--                 (re-activating a cancelled order whose stock has since been
--                 sold), 42501 FORBIDDEN, P0001 internal.
-- ----------------------------------------------------------------------------
-- ----------------------------------------------------------------------------
-- 6a. apply_order_status — INTERNAL: the single implementation of a status move
--     Performs no authorisation of its own; it trusts its caller. Never grant
--     it to a client role (see the revoke below) or anyone could move any order.
--     Moves are forward-only (0.16.0): see the rules inside the function.
-- ----------------------------------------------------------------------------
drop function if exists public.admin_set_order_status(uuid, text);
drop function if exists public.apply_order_status(uuid, text, uuid);
drop function if exists public.apply_order_status(uuid, text, uuid, text, text);

create or replace function public.order_status_rank(p_status text)
returns int
language sql
immutable
as $fn$
  select case upper(btrim(coalesce(p_status, '')))
           when 'PENDING_DP' then 1
           when 'DP_PAID'    then 2
           when 'PURCHASED'  then 3
           when 'DISIAPKAN'  then 4
           when 'SHIPPED'    then 5
           when 'COMPLETED'  then 6
         end;
$fn$;

comment on function public.order_status_rank(text) is
  'Position of a status in the forward workflow, null for CANCELLED or an unknown value. Internal.';

revoke all on function public.order_status_rank(text) from public, anon, authenticated;

create or replace function public.apply_order_status(
  p_order_id        uuid,
  p_status          text,
  p_actor           uuid,
  p_tracking_number text    default null,
  p_tracking_url    text    default null,
  p_allow_unpaid    boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_order     public.orders;
  v_status    text;
  v_from_rank int;
  v_to_rank   int;
  v_name      text;
  v_item      record;
  v_tracking  text;
  v_url       text;
begin
  v_status := upper(btrim(coalesce(p_status, '')));
  if v_status not in ('PENDING_DP', 'DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED', 'CANCELLED') then
    raise exception 'Status pesanan tidak dikenal.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_tracking := nullif(btrim(coalesce(p_tracking_number, '')), '');
  v_url      := nullif(btrim(coalesce(p_tracking_url, '')), '');

  if v_tracking is not null and length(v_tracking) > 60 then
    raise exception 'Nomor resi maksimal 60 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if v_url is not null then
    if length(v_url) > 300 or v_url !~* '^https?://[^[:space:]]+$' then
      raise exception 'Link tracking harus berupa URL http:// atau https://.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  -- A Dikirim order the buyer cannot track is the bug this column pair exists
  -- to prevent: one of the two, either supplied now or already on the row.
  if v_status = 'SHIPPED'
     and coalesce(v_tracking, v_order.tracking_number) is null
     and coalesce(v_url, v_order.tracking_url) is null then
    raise exception 'Nomor resi atau link tracking wajib diisi untuk status Dikirim.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Same status, new tracking: an operator fixing a typo should not have to
  -- move the order backwards to do it. Returned before the payment guard so
  -- re-saving a resi on an already-shipped order never trips it.
  if v_order.status = v_status then
    if v_tracking is null and v_url is null then
      return jsonb_build_object('status', v_order.status, 'previous', v_order.status, 'changed', false);
    end if;

    update public.orders
       set tracking_number = coalesce(v_tracking, tracking_number),
           tracking_url    = coalesce(v_url, tracking_url)
     where id = p_order_id;

    return jsonb_build_object(
      'status', v_status, 'previous', v_order.status, 'changed', true,
      'tracking_number', coalesce(v_tracking, v_order.tracking_number),
      'tracking_url', coalesce(v_url, v_order.tracking_url)
    );
  end if;

  -- ---- transition rules -----------------------------------------------------
  -- Cancelling is always allowed; reactivating a cancelled order is allowed.
  -- Everything else has to move forward: a backwards step re-opens a state the
  -- workflow has already left, and PENDING_DP in particular belongs to a fresh
  -- checkout that release_expired_orders() will cancel on its next run.
  if v_order.status = 'CANCELLED' then
    if v_status = 'PENDING_DP' then
      raise exception 'Pesanan yang sudah dibatalkan tidak bisa diaktifkan kembali ke Menunggu DP.'
        using errcode = '22023', hint = 'INVALID_TRANSITION';
    end if;
  elsif v_status <> 'CANCELLED' then
    v_from_rank := public.order_status_rank(v_order.status);
    v_to_rank   := public.order_status_rank(v_status);
    if v_from_rank is null or v_to_rank is null or v_to_rank <= v_from_rank then
      raise exception 'Status pesanan hanya bisa maju. Pilih langkah berikutnya atau batalkan pesanan.'
        using errcode = '22023', hint = 'INVALID_TRANSITION';
    end if;
  end if;

  -- ---- Dikirim payment guard ------------------------------------------------
  -- A DP order may not ship while it still owes money. FULL orders never reach
  -- this branch (their remaining_amount is 0 by construction). The override is
  -- an explicit operator decision and is recorded, so "why did this ship
  -- unpaid?" is answerable later.
  if v_status = 'SHIPPED'
     and v_order.payment_scheme = 'DP'
     and v_order.settled_at is null
     and v_order.remaining_amount > 0 then
    if not coalesce(p_allow_unpaid, false) then
      raise exception 'Sisa pelunasan % belum lunas. Tandai lunas dulu, atau centang kirim tanpa pelunasan.',
                      to_char(v_order.remaining_amount, 'FM999G999G999G999')
        using errcode = 'P0006', hint = 'BALANCE_OUTSTANDING';
    end if;

    insert into public.order_edits (order_id, actor, kind, before, after)
    values (
      p_order_id, p_actor, 'UNPAID_SHIP',
      jsonb_build_object('status', v_order.status,
                         'remaining_amount', v_order.remaining_amount,
                         'settled_at', v_order.settled_at),
      jsonb_build_object('status', v_status,
                         'remaining_amount', v_order.remaining_amount,
                         'settled_at', v_order.settled_at,
                         'override', true)
    );
  end if;

  -- ---- quota compensation ---------------------------------------------------
  -- Product by product, ascending id: submit_jastip_order() locks products in
  -- that same order, so a cancel can never deadlock against a checkout.
  if v_status = 'CANCELLED' then
    for v_item in
      select i.product_id, sum(i.quantity)::int as quantity
        from public.order_items i
       where i.order_id = p_order_id
       group by i.product_id
       order by i.product_id
    loop
      update public.products
         set quota_available = quota_available + v_item.quantity
       where id = v_item.product_id;
    end loop;

  elsif v_order.status = 'CANCELLED' then
    -- Reserving stock again. The guard lives inside the UPDATE so the check and
    -- the decrement cannot be split by a checkout that takes the last unit in
    -- between; a plain check-then-update could drive quota_available negative.
    for v_item in
      select i.product_id, sum(i.quantity)::int as quantity
        from public.order_items i
       where i.order_id = p_order_id
       group by i.product_id
       order by i.product_id
    loop
      update public.products p
         set quota_available = p.quota_available - v_item.quantity
       where p.id = v_item.product_id
         and p.quota_available >= v_item.quantity;

      if not found then
        select p.name into v_name from public.products p where p.id = v_item.product_id;
        raise exception 'Stok "%" sudah habis, pesanan ini tidak bisa diaktifkan lagi.',
                        coalesce(v_name, 'produk')
          using errcode = 'P0003', hint = 'OUT_OF_STOCK';
      end if;
    end loop;
  end if;

  update public.orders
     set status          = v_status,
         tracking_number = coalesce(v_tracking, tracking_number),
         tracking_url    = coalesce(v_url, tracking_url)
   where id = p_order_id;

  insert into public.order_events (order_id, from_status, to_status, actor)
  values (p_order_id, v_order.status, v_status, p_actor);

  return jsonb_build_object(
    'status', v_status, 'previous', v_order.status, 'changed', true,
    'tracking_number', coalesce(v_tracking, v_order.tracking_number),
    'tracking_url', coalesce(v_url, v_order.tracking_url)
  );
end;
$fn$;

comment on function public.apply_order_status(uuid, text, uuid, text, text, boolean) is
  'Internal: forward-only status move + tracking + quota compensation + audit row. Refuses SHIPPED on an unpaid DP order unless p_allow_unpaid. No authorisation of its own.';

revoke all on function public.apply_order_status(uuid, text, uuid, text, text, boolean)
  from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 5. admin_set_order_status — same public shape plus the override flag.
--    The old 4-argument function is dropped so no ambiguous overload remains.
-- ----------------------------------------------------------------------------
drop function if exists public.admin_set_order_status(uuid, text, text, text);

create or replace function public.admin_set_order_status(
  p_order_id        uuid,
  p_status          text,
  p_tracking_number text    default null,
  p_tracking_url    text    default null,
  p_allow_unpaid    boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  -- assert_admin() raises 42501 unless the caller is on the roster, and hands
  -- back the id to record as the event actor.
  return public.apply_order_status(
    p_order_id, p_status, public.assert_admin(),
    p_tracking_number, p_tracking_url, p_allow_unpaid
  );

exception
  when others then
    if sqlstate in ('22023', 'P0002', 'P0003', 'P0006', '42501') then
      raise;
    end if;
    raise warning 'admin_set_order_status failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal mengubah status pesanan. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_set_order_status(uuid, text, text, text, boolean) is
  'Moves an order status, stores tracking when given, compensates product quota and records an audit event. Refuses SHIPPED on an unpaid DP order unless p_allow_unpaid. Admins only.';

revoke all on function public.admin_set_order_status(uuid, text, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_order_status(uuid, text, text, text, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- 6. admin_settle_order — record that the remaining balance was collected.
--
--    Not a status change: the workflow stays where it is, the money record
--    moves. `dp_amount` is untouched (it is the deposit), and
--    remaining_amount stays the billed balance; settled_at says it is paid.
--
--    Refused:
--      * PENDING_DP  — there is no balance before the first payment
--                      (22023 / PAYMENT_PENDING);
--      * CANCELLED   — a void order owes nothing (22023 / ORDER_FINAL).
--    Idempotent: already settled, or remaining_amount = 0, returns
--    { changed: false } and writes nothing.
--
--    Allowed on an archived trip on purpose: this records money already
--    collected and does not change the bill, so it is the one money action that
--    must still work after the catalogue is archived.
--
--    Returns { changed, settled_at, settled_by, remaining_amount }.
--    Error codes: 22023 PAYMENT_PENDING / ORDER_FINAL, P0002 ORDER_NOT_FOUND,
--                 42501 FORBIDDEN, P0001 internal.
-- ----------------------------------------------------------------------------
create or replace function public.admin_settle_order(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor       uuid := public.assert_admin();
  v_order       public.orders;
  v_settled_at  timestamptz;
  v_before      jsonb;
  v_after       jsonb;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.status = 'PENDING_DP' then
    raise exception 'Pesanan belum menerima pembayaran pertama.'
      using errcode = '22023', hint = 'PAYMENT_PENDING';
  end if;

  if v_order.status = 'CANCELLED' then
    raise exception 'Pesanan yang sudah dibatalkan tidak punya sisa tagihan.'
      using errcode = '22023', hint = 'ORDER_FINAL';
  end if;

  -- Idempotent: nothing to record.
  if v_order.settled_at is not null or v_order.remaining_amount <= 0 then
    return jsonb_build_object(
      'changed', false,
      'settled_at', v_order.settled_at,
      'settled_by', v_order.settled_by,
      'remaining_amount', v_order.remaining_amount
    );
  end if;

  v_before := jsonb_build_object(
    'settled_at', null,
    'remaining_amount', v_order.remaining_amount
  );

  update public.orders
     set settled_at = now(),
         settled_by = v_actor
   where id = p_order_id
  returning settled_at into v_settled_at;

  v_after := jsonb_build_object(
    'settled_at', v_settled_at,
    'remaining_amount', v_order.remaining_amount
  );

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (p_order_id, v_actor, 'SETTLEMENT', v_before, v_after);

  return jsonb_build_object(
    'changed', true,
    'settled_at', v_settled_at,
    'settled_by', v_actor,
    'remaining_amount', v_order.remaining_amount
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_settle_order failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menandai lunas. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_settle_order(uuid) is
  'Records the remaining balance as collected (settled_at/settled_by) and writes an order_edits row of kind SETTLEMENT. Idempotent; refused before the first payment and on a cancelled order. Admins only.';

revoke all on function public.admin_settle_order(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_settle_order(uuid) to authenticated;
-- ----------------------------------------------------------------------------
-- 6a2. admin_update_order_details(order_id uuid, patch jsonb)
--
--    Edits the non-financial fields of an order: the buyer's WhatsApp number,
--    the shipping address and the courier. These do not move stock or money, so
--    they are safe at any non-terminal status and on an archived trip.
--
--    The phone is normalised with normalize_wa() and becomes the lookup key on
--    cek.html: changing it changes which number the buyer must type. The panel
--    warns about that; the audit row records the old and new value.
--
--    Patch keys are optional; an absent key is left alone. Returns
--    { changed, customer_wa, shipping_address, courier }.
--
--    Error codes: 22023 VALIDATION_ERROR or ORDER_FINAL, P0002 ORDER_NOT_FOUND,
--                 42501 FORBIDDEN, P0001 internal.
-- ----------------------------------------------------------------------------
create or replace function public.admin_update_order_details(
  p_order_id uuid,
  p_patch    jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor    uuid := public.assert_admin();
  v_order    public.orders;
  v_wa       text;
  v_address  text;
  v_courier  text;
  v_before   jsonb;
  v_after    jsonb;
  v_has_wa   boolean := false;
  v_has_addr boolean := false;
  v_has_cour boolean := false;
  v_changed  boolean := false;
begin
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'Data perubahan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.status in ('COMPLETED', 'CANCELLED') then
    raise exception 'Pesanan yang sudah selesai atau dibatalkan tidak bisa diubah.'
      using errcode = '22023', hint = 'ORDER_FINAL';
  end if;

  if p_patch ? 'customer_wa' then
    v_has_wa := true;
    v_wa := public.normalize_wa(p_patch ->> 'customer_wa');
    if length(v_wa) < 10 or length(v_wa) > 15 then
      raise exception 'Nomor WhatsApp tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if p_patch ? 'shipping_address' then
    v_has_addr := true;
    v_address := btrim(coalesce(p_patch ->> 'shipping_address', ''));
    if length(v_address) < 10 or length(v_address) > 400 then
      raise exception 'Alamat pengiriman harus 10-400 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if p_patch ? 'courier' then
    v_has_cour := true;
    v_courier := btrim(coalesce(p_patch ->> 'courier', ''));
    if length(v_courier) < 2 or length(v_courier) > 60 then
      raise exception 'Kurir wajib dipilih.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    -- From 0.15.0 the couriers table is the menu. When it has rows, a new label
    -- must be one of them; an un-migrated project (empty table) may still use
    -- the free-text label a legacy order already carries. An unchanged legacy
    -- label is never re-validated, so editing only the address cannot fail.
    if v_courier is distinct from v_order.courier
       and exists (select 1 from public.couriers)
       and not exists (select 1 from public.couriers c where c.name = v_courier) then
      raise exception 'Kurir "%" tidak ada di daftar kurir.', v_courier
        using errcode = '22023', hint = 'COURIER_NOT_FOUND';
    end if;
  end if;

  v_before := jsonb_build_object(
    'customer_wa',      v_order.customer_wa,
    'shipping_address', v_order.shipping_address,
    'courier',          v_order.courier
  );
  v_after := v_before;

  if v_has_wa and v_wa is distinct from v_order.customer_wa then
    v_after := jsonb_set(v_after, '{customer_wa}', to_jsonb(v_wa));
    v_changed := true;
  end if;
  if v_has_addr and v_address is distinct from v_order.shipping_address then
    v_after := jsonb_set(v_after, '{shipping_address}', to_jsonb(v_address));
    v_changed := true;
  end if;
  if v_has_cour and v_courier is distinct from v_order.courier then
    v_after := jsonb_set(v_after, '{courier}', to_jsonb(v_courier));
    v_changed := true;
  end if;

  if not v_changed then
    return jsonb_build_object('changed', false);
  end if;

  update public.orders
     set customer_wa      = case when v_has_wa   then v_wa      else customer_wa end,
         shipping_address = case when v_has_addr then v_address else shipping_address end,
         courier          = case when v_has_cour then v_courier else courier end
   where id = p_order_id;

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (p_order_id, v_actor, 'DETAILS', v_before, v_after);

  return jsonb_build_object(
    'changed',          true,
    'customer_wa',      v_after ->> 'customer_wa',
    'shipping_address', v_after ->> 'shipping_address',
    'courier',          v_after ->> 'courier'
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_update_order_details failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menyimpan perubahan pesanan. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_update_order_details(uuid, jsonb) is
  'Edits an order''s WhatsApp number, address and courier. Non-terminal orders only; records an order_edits row. Admins only.';

revoke all on function public.admin_update_order_details(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_update_order_details(uuid, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- 6a3. admin_set_order_scheme(order_id uuid, scheme text)
--
--    Switches an unpaid order between the two payment options and recomputes
--    the split through order_amounts(), so `dp_amount + remaining_amount =
--    total_amount` still holds.
--
--    Only PENDING_DP is editable. `dp_amount` is the amount due, not a record
--    of money received; once DP_PAID the buyer has actually paid a deposit and
--    recomputing it to a new percentage would rewrite history. An archived trip
--    is also refused: its catalogue no longer sells, so its orders are history.
--
--    Returns { changed, payment_scheme, dp_amount, remaining_amount }.
--    Error codes: 22023 VALIDATION_ERROR / SCHEME_LOCKED / TRIP_ARCHIVED,
--                 P0002 ORDER_NOT_FOUND, 42501 FORBIDDEN, P0001 internal.
-- ----------------------------------------------------------------------------
create or replace function public.admin_set_order_scheme(
  p_order_id uuid,
  p_scheme   text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor  uuid := public.assert_admin();
  v_order  public.orders;
  v_scheme text;
  v_dp     bigint;
  v_rem    bigint;
  v_before jsonb;
  v_after  jsonb;
begin
  v_scheme := upper(btrim(coalesce(p_scheme, '')));
  if v_scheme not in ('DP', 'FULL') then
    raise exception 'Metode pembayaran tidak dikenal.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.status <> 'PENDING_DP' then
    raise exception 'Metode pembayaran hanya bisa diubah sebelum pembayaran pertama.'
      using errcode = '22023', hint = 'SCHEME_LOCKED';
  end if;

  if v_order.trip_id is not null
     and exists (
       select 1 from public.trips t
        where t.id = v_order.trip_id
          and t.archived_at is not null
     ) then
    raise exception 'Pesanan dari trip yang sudah diarsipkan tidak bisa diubah.'
      using errcode = '22023', hint = 'TRIP_ARCHIVED';
  end if;

  if v_scheme = v_order.payment_scheme then
    return jsonb_build_object(
      'changed', false,
      'payment_scheme', v_order.payment_scheme,
      'dp_amount', v_order.dp_amount,
      'remaining_amount', v_order.remaining_amount
    );
  end if;

  select a.dp_amount, a.remaining_amount into v_dp, v_rem
    from public.order_amounts(v_order.total_amount, v_scheme) a;

  v_before := jsonb_build_object(
    'payment_scheme',   v_order.payment_scheme,
    'dp_amount',        v_order.dp_amount,
    'remaining_amount', v_order.remaining_amount
  );
  v_after := jsonb_build_object(
    'payment_scheme',   v_scheme,
    'dp_amount',        v_dp,
    'remaining_amount', v_rem
  );

  update public.orders
     set payment_scheme   = v_scheme,
         dp_amount        = v_dp,
         remaining_amount = v_rem
   where id = p_order_id;

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (p_order_id, v_actor, 'SCHEME', v_before, v_after);

  return jsonb_build_object(
    'changed', true,
    'payment_scheme', v_scheme,
    'dp_amount', v_dp,
    'remaining_amount', v_rem
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_set_order_scheme failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal mengubah metode pembayaran. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_set_order_scheme(uuid, text) is
  'Switches a PENDING_DP order between DP and FULL, recomputing the amount split. Admins only.';

revoke all on function public.admin_set_order_scheme(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_order_scheme(uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- 6a4. admin_update_order_items(order_id uuid, items jsonb)
--
--    Replaces an order's product lines with the payload's set:
--      [{ "product_id": "<uuid>", "quantity": 2, "notes": "opsional" }]
--
--    Quota is moved by the *difference* per product, in ascending product_id
--    order (the same lock order as submit_jastip_order and apply_order_status),
--    so an edit cannot deadlock a checkout and cannot drive quota negative.
--    Existing lines keep their price_at_purchase / fee_at_purchase snapshot;
--    only newly added products snapshot today's price and fee.
--
--    Money follows the order's state:
--      * PENDING_DP  -> recompute dp/remaining from the new total;
--      * DP_PAID …    -> keep the collected deposit, move only the balance, and
--                        refuse a total below the deposit (that is a refund).
--
--    Item edits are refused on an archived trip, on SHIPPED, and on a final
--    order. Every change writes an order_edits row with the before/after lines.
--
--    Error codes: 22023 VALIDATION_ERROR / PRODUCT_OTHER_TRIP /
--                 TOTAL_BELOW_DEPOSIT / ORDER_FINAL / ORDER_LOCKED /
--                 TRIP_ARCHIVED, P0002 PRODUCT_NOT_FOUND, P0003 OUT_OF_STOCK,
--                 42501 FORBIDDEN, P0001 internal.
-- ----------------------------------------------------------------------------
create or replace function public.admin_update_order_items(
  p_order_id uuid,
  p_items    jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  c_max_items constant int := 50;
  c_max_qty   constant int := 999;

  v_actor        uuid := public.assert_admin();
  v_order        public.orders;
  v_elem         jsonb;
  v_pid          uuid;
  v_qty          int;
  v_notes        text;
  v_seen         uuid[] := '{}';
  v_new          jsonb := '{}'::jsonb;
  v_old          jsonb := '{}'::jsonb;
  v_before_items jsonb := '[]'::jsonb;
  v_after_items  jsonb := '[]'::jsonb;
  v_before       jsonb;
  v_after        jsonb;
  v_key          text;
  v_old_qty      int;
  v_new_qty      int;
  v_delta        int;
  v_prod         record;
  v_avail        int;
  v_price        bigint;
  v_fee          bigint;
  v_before_fees  bigint := 0;
  v_fees_total   bigint := 0;
  v_total        bigint := 0;
  v_dp           bigint := 0;
  v_rem          bigint := 0;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 then
    raise exception 'Pesanan harus berisi minimal 1 produk.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  if jsonb_array_length(p_items) > c_max_items then
    raise exception 'Maksimal % produk per pesanan.', c_max_items
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.status in ('COMPLETED', 'CANCELLED') then
    raise exception 'Pesanan yang sudah selesai atau dibatalkan tidak bisa diubah.'
      using errcode = '22023', hint = 'ORDER_FINAL';
  elsif v_order.status = 'SHIPPED' then
    raise exception 'Pesanan yang sudah dikirim tidak bisa diubah produknya.'
      using errcode = '22023', hint = 'ORDER_LOCKED';
  end if;

  if v_order.trip_id is not null
     and exists (
       select 1 from public.trips t
        where t.id = v_order.trip_id
          and t.archived_at is not null
     ) then
    raise exception 'Pesanan dari trip yang sudah diarsipkan tidak bisa diubah.'
      using errcode = '22023', hint = 'TRIP_ARCHIVED';
  end if;

  -- ---- validate every element before building the map ----------------------
  for v_elem in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_elem) <> 'object' then
      raise exception 'Format item pesanan tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    if coalesce(v_elem ->> 'product_id', '')
         !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'ID produk tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    v_pid := (v_elem ->> 'product_id')::uuid;
    if v_pid = any (v_seen) then
      raise exception 'Produk yang sama tidak boleh dikirim dua kali dalam satu pesanan.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_seen := v_seen || v_pid;

    if coalesce(v_elem ->> 'quantity', '') !~ '^[0-9]{1,3}$' then
      raise exception 'Jumlah produk harus bilangan bulat 1-999.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_qty := (v_elem ->> 'quantity')::int;
    if v_qty < 1 or v_qty > c_max_qty then
      raise exception 'Jumlah produk harus antara 1 dan %.', c_max_qty
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    if length(coalesce(v_elem ->> 'notes', '')) > 200 then
      raise exception 'Catatan per item maksimal 200 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end loop;

  -- ---- snapshot the old lines and the audit "before" -----------------------
  select coalesce(jsonb_object_agg(
           s.product_id::text,
           jsonb_build_object('quantity', s.quantity, 'price', s.price,
                              'fee', s.fee, 'notes', s.notes)
         ), '{}'::jsonb)
    into v_old
    from (
      select product_id,
             sum(quantity)::int as quantity,
             max(price_at_purchase) as price,
             max(fee_at_purchase) as fee,
             max(notes) as notes
        from public.order_items
       where order_id = p_order_id
       group by product_id
    ) s;

  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id', oi.product_id,
           'quantity', oi.quantity,
           'notes', oi.notes,
           'price_at_purchase', oi.price_at_purchase,
           'fee_at_purchase', oi.fee_at_purchase
         ) order by oi.product_id), '[]'::jsonb)
    into v_before_items
    from public.order_items oi
   where oi.order_id = p_order_id;

  select coalesce(sum(f.amount), 0)::bigint into v_before_fees
    from public.order_fees f
   where f.order_id = p_order_id;

  v_before := jsonb_build_object(
    'items', v_before_items,
    'fees_amount', v_before_fees,
    'total_amount', v_order.total_amount,
    'dp_amount', v_order.dp_amount,
    'remaining_amount', v_order.remaining_amount
  );

  select jsonb_object_agg(
           lower(e.value ->> 'product_id'),
           jsonb_build_object(
             'quantity', (e.value ->> 'quantity')::int,
             'notes', nullif(btrim(coalesce(e.value ->> 'notes', '')), ''),
             'has_notes', (e.value ? 'notes')
           )
         )
    into v_new
    from jsonb_array_elements(p_items) e;

  -- ---- move quota by the delta, ascending product_id -----------------------
  for v_key in
    select k from (
      select jsonb_object_keys(v_old) as k
      union
      select jsonb_object_keys(v_new) as k
    ) keys
    order by k
  loop
    v_pid := v_key::uuid;
    v_old_qty := coalesce((v_old -> v_key ->> 'quantity')::int, 0);
    v_new_qty := coalesce((v_new -> v_key ->> 'quantity')::int, 0);
    v_delta := v_new_qty - v_old_qty;
    if v_delta = 0 then
      continue;
    end if;

    if v_delta > 0 then
      select p.name, p.price, p.jastip_fee, p.archived_at, p.trip_id
        into v_prod
        from public.products p
       where p.id = v_pid;
      if not found then
        raise exception 'Salah satu produk tidak ditemukan atau sudah dihapus.'
          using errcode = 'P0002', hint = 'PRODUCT_NOT_FOUND';
      end if;

      -- A product already on the order may be archived; a newly added one may
      -- not, and must belong to the order's trip when both are tagged.
      if v_old_qty = 0 then
        if v_prod.archived_at is not null then
          raise exception 'Produk "%" sudah diarsipkan dan tidak bisa ditambahkan.', v_prod.name
            using errcode = 'P0002', hint = 'PRODUCT_NOT_FOUND';
        end if;
        if v_order.trip_id is not null
           and v_prod.trip_id is not null
           and v_prod.trip_id <> v_order.trip_id then
          raise exception 'Produk "%" bukan bagian dari trip pesanan ini.', v_prod.name
            using errcode = '22023', hint = 'PRODUCT_OTHER_TRIP';
        end if;
      end if;

      update public.products p
         set quota_available = p.quota_available - v_delta
       where p.id = v_pid
         and p.quota_available >= v_delta;
      if not found then
        select p.quota_available into v_avail from public.products p where p.id = v_pid;
        raise exception 'Stok "%" tidak mencukupi (tersisa %).', v_prod.name, coalesce(v_avail, 0)
          using errcode = 'P0003', hint = 'OUT_OF_STOCK';
      end if;
    else
      update public.products p
         set quota_available = p.quota_available + (-v_delta)
       where p.id = v_pid;
    end if;
  end loop;

  -- ---- replace the lines, keeping the old unit snapshots -------------------
  delete from public.order_items where order_id = p_order_id;

  for v_key in select k from jsonb_object_keys(v_new) as k order by k loop
    v_pid := v_key::uuid;
    v_qty := (v_new -> v_key ->> 'quantity')::int;
    if (v_new -> v_key ->> 'has_notes')::boolean then
      v_notes := nullif(btrim(coalesce(v_new -> v_key ->> 'notes', '')), '');
    else
      v_notes := v_old -> v_key ->> 'notes';
    end if;
    v_price := coalesce(
      (v_old -> v_key ->> 'price')::bigint,
      (select p.price from public.products p where p.id = v_pid)
    );
    v_fee := coalesce(
      (v_old -> v_key ->> 'fee')::bigint,
      (select p.jastip_fee from public.products p where p.id = v_pid)
    );
    insert into public.order_items (
      order_id, product_id, quantity, notes, price_at_purchase, fee_at_purchase
    ) values (
      p_order_id, v_pid, v_qty, v_notes, coalesce(v_price, 0), coalesce(v_fee, 0)
    );
  end loop;

  -- Items plus the additional fees that were not touched by this edit.
  select t.fees_total, t.total into v_fees_total, v_total
    from public.order_totals(p_order_id) t;

  if v_total <= 0 then
    raise exception 'Total pesanan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if v_order.status = 'PENDING_DP' then
    select a.dp_amount, a.remaining_amount into v_dp, v_rem
      from public.order_amounts(v_total, v_order.payment_scheme) a;
  else
    -- The first payment is history: keep the deposit, move only the balance.
    v_dp := v_order.dp_amount;
    v_rem := v_total - v_dp;
    if v_rem < 0 then
      raise exception 'Total baru (%) lebih kecil dari DP yang sudah dibayar (%).',
                      v_total, v_order.dp_amount
        using errcode = '22023', hint = 'TOTAL_BELOW_DEPOSIT';
    end if;
  end if;

  update public.orders
     set total_amount     = v_total,
         dp_amount        = v_dp,
         remaining_amount = v_rem
   where id = p_order_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id', oi.product_id,
           'quantity', oi.quantity,
           'notes', oi.notes,
           'price_at_purchase', oi.price_at_purchase,
           'fee_at_purchase', oi.fee_at_purchase
         ) order by oi.product_id), '[]'::jsonb)
    into v_after_items
    from public.order_items oi
   where oi.order_id = p_order_id;

  v_after := jsonb_build_object(
    'items', v_after_items,
    'fees_amount', v_fees_total,
    'total_amount', v_total,
    'dp_amount', v_dp,
    'remaining_amount', v_rem
  );

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (p_order_id, v_actor, 'ITEMS', v_before, v_after);

  return jsonb_build_object(
    'changed', true,
    'fees_amount', v_fees_total,
    'total_amount', v_total,
    'dp_amount', v_dp,
    'remaining_amount', v_rem,
    'items', v_after_items
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', 'P0003', '42501') then
      raise;
    end if;
    raise warning 'admin_update_order_items failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menyimpan perubahan produk. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_update_order_items(uuid, jsonb) is
  'Replaces an order''s product lines, moving quota by the per-product delta and keeping unit price snapshots. Admins only.';

revoke all on function public.admin_update_order_items(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_update_order_items(uuid, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- admin_set_order_fees(order_id uuid, fees jsonb) — 0.26.0 id-preserving edit
--
--    p_fees: [{ "id": "<uuid>", "label": "Biaya parkir", "amount": 5000 }, …]
--            (id optional; max 20, amount 1..50 000 000)
--
--    An element with an id updates that row in place, so its receipt survives.
--    An element without an id inserts a new row. A row that is absent from the
--    payload is deleted (and its receipt cascades). An empty array clears every
--    charge.
--
--    The order row is locked first. Quota is never touched. Money follows the
--    order's state:
--      * PENDING_DP  -> recompute dp/remaining from the new total;
--      * DP_PAID …    -> keep the collected deposit, move only the balance, and
--                        refuse a total below the deposit (that is a refund).
--
--    Refused on an archived trip and on a final order. SHIPPED is allowed.
--    Every change writes one order_edits row of kind FEES.
--
--    Returns { changed, fees_amount, fees, total_amount, dp_amount,
--              remaining_amount }, where each fee carries its receipt metadata.
--    Error codes: 22023 VALIDATION_ERROR / TOTAL_BELOW_DEPOSIT / ORDER_FINAL /
--                 TRIP_ARCHIVED, P0002 ORDER_NOT_FOUND, 42501 FORBIDDEN,
--                 P0001 internal.
-- ----------------------------------------------------------------------------
create or replace function public.admin_set_order_fees(
  p_order_id uuid,
  p_fees     jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  c_max_fees   constant int    := 20;
  c_max_amount constant bigint := 50000000;

  v_actor        uuid := public.assert_admin();
  v_order        public.orders;
  v_elem         jsonb;
  v_label        text;
  v_amount       bigint;
  v_id           uuid;
  v_has_ids      boolean := false;
  v_seen         uuid[] := '{}';
  v_keep         uuid[] := '{}';
  v_existing     uuid[] := '{}';
  v_rows         jsonb := '[]'::jsonb;
  v_input_plain  jsonb := '[]'::jsonb;
  v_before_plain jsonb := '[]'::jsonb;
  v_before_fees  jsonb := '[]'::jsonb;
  v_after_rows   jsonb := '[]'::jsonb;
  v_after_audit  jsonb := '[]'::jsonb;
  v_after_fees   jsonb := '[]'::jsonb;
  v_before_sum   bigint := 0;
  v_items        bigint := 0;
  v_fees         bigint := 0;
  v_total        bigint := 0;
  v_dp           bigint := 0;
  v_rem          bigint := 0;
  v_changed      boolean := false;
  v_before       jsonb;
  v_after        jsonb;
begin
  if p_fees is null or jsonb_typeof(p_fees) <> 'array' then
    raise exception 'Data biaya tambahan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  if jsonb_array_length(p_fees) > c_max_fees then
    raise exception 'Maksimal % biaya tambahan per pesanan.', c_max_fees
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.status in ('COMPLETED', 'CANCELLED') then
    raise exception 'Pesanan yang sudah selesai atau dibatalkan tidak bisa diubah.'
      using errcode = '22023', hint = 'ORDER_FINAL';
  end if;

  if v_order.trip_id is not null
     and exists (
       select 1 from public.trips t
        where t.id = v_order.trip_id
          and t.archived_at is not null
     ) then
    raise exception 'Pesanan dari trip yang sudah diarsipkan tidak bisa diubah.'
      using errcode = '22023', hint = 'TRIP_ARCHIVED';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('label', f.label, 'amount', f.amount)
                            order by f.created_at, f.id), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'label', f.label, 'amount', f.amount)
                            order by f.created_at, f.id), '[]'::jsonb),
         coalesce(sum(f.amount), 0)::bigint,
         coalesce(array_agg(f.id), '{}'::uuid[])
    into v_before_plain, v_before_fees, v_before_sum, v_existing
    from public.order_fees f
   where f.order_id = p_order_id;

  -- Validate every element before writing anything.
  for v_elem in select value from jsonb_array_elements(p_fees) loop
    if jsonb_typeof(v_elem) <> 'object' then
      raise exception 'Format biaya tambahan tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    v_label := btrim(coalesce(v_elem ->> 'label', ''));
    if length(v_label) < 1 or length(v_label) > 60 then
      raise exception 'Keterangan biaya harus 1-60 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    if coalesce(v_elem ->> 'amount', '') !~ '^[0-9]{1,8}$' then
      raise exception 'Nominal biaya harus bilangan bulat Rupiah.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_amount := (v_elem ->> 'amount')::bigint;
    if v_amount < 1 or v_amount > c_max_amount then
      raise exception 'Nominal biaya harus antara 1 dan %.', c_max_amount
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    if jsonb_exists(v_elem, 'id') and nullif(btrim(v_elem ->> 'id'), '') is not null then
      begin
        v_id := (v_elem ->> 'id')::uuid;
      exception
        when invalid_text_representation then
          raise exception 'ID biaya tambahan tidak valid.'
            using errcode = '22023', hint = 'VALIDATION_ERROR';
      end;
      if v_id = any(v_seen) then
        raise exception 'Biaya tambahan duplikat dalam satu pesanan.'
          using errcode = '22023', hint = 'VALIDATION_ERROR';
      end if;
      if not (v_id = any(v_existing)) then
        raise exception 'Biaya tambahan tidak ditemukan pada pesanan ini.'
          using errcode = '22023', hint = 'VALIDATION_ERROR';
      end if;
      v_seen := array_append(v_seen, v_id);
      v_keep := array_append(v_keep, v_id);
      v_has_ids := true;
    else
      v_id := null;
    end if;

    v_rows := v_rows || jsonb_build_object('id', v_id, 'label', v_label, 'amount', v_amount);
    v_input_plain := v_input_plain || jsonb_build_object('label', v_label, 'amount', v_amount);
  end loop;

  -- No-op detection. With no ids, compare the label/amount sequence so an old
  -- client re-saving the same values does not replace rows (and wipe receipts).
  if not v_has_ids then
    v_changed := (v_input_plain <> v_before_plain);
  else
    v_changed := (
      jsonb_array_length(v_rows) <> jsonb_array_length(v_before_fees)
      or exists (
        select 1
          from jsonb_array_elements(v_rows) e
          left join public.order_fees f
            on f.id = (e ->> 'id')::uuid
           and f.order_id = p_order_id
         where e ->> 'id' is null
            or f.id is null
            or f.label <> (e ->> 'label')
            or f.amount <> (e ->> 'amount')::bigint
      )
    );
  end if;

  v_before := jsonb_build_object(
    'fees', v_before_fees,
    'fees_amount', v_before_sum,
    'total_amount', v_order.total_amount,
    'dp_amount', v_order.dp_amount,
    'remaining_amount', v_order.remaining_amount
  );

  if not v_changed then
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', f.id,
             'label', f.label,
             'amount', f.amount,
             'receipt', case when r.id is null then null else jsonb_build_object(
               'id', r.id,
               'object_path', r.object_path,
               'mime_type', r.mime_type,
               'byte_size', r.byte_size,
               'signed_url', r.signed_url,
               'signed_url_expires_at', r.signed_url_expires_at
             ) end
           ) order by f.created_at, f.id), '[]'::jsonb)
      into v_after_fees
      from public.order_fees f
      left join public.order_fee_receipts r on r.order_fee_id = f.id
     where f.order_id = p_order_id;

    return jsonb_build_object(
      'changed', false,
      'fees_amount', v_before_sum,
      'fees', v_after_fees,
      'total_amount', v_order.total_amount,
      'dp_amount', v_order.dp_amount,
      'remaining_amount', v_order.remaining_amount
    );
  end if;

  -- Delete rows the payload dropped, then update/insert in payload order. Rows
  -- kept by id are never deleted, so their receipts survive the edit.
  delete from public.order_fees f
   where f.order_id = p_order_id
     and not (f.id = any(v_keep));

  for v_elem in select value from jsonb_array_elements(v_rows) loop
    v_id := nullif(v_elem ->> 'id', '')::uuid;
    v_label := v_elem ->> 'label';
    v_amount := (v_elem ->> 'amount')::bigint;

    if v_id is null then
      insert into public.order_fees (order_id, label, amount)
      values (p_order_id, v_label, v_amount)
      returning id into v_id;
    else
      update public.order_fees
         set label = v_label,
             amount = v_amount
       where id = v_id
         and order_id = p_order_id;
    end if;

    v_after_rows := v_after_rows
      || jsonb_build_object('id', v_id, 'label', v_label, 'amount', v_amount);
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id,
           'label', x.label,
           'amount', x.amount,
           'receipt', case when r.id is null then null else jsonb_build_object(
             'id', r.id,
             'object_path', r.object_path,
             'mime_type', r.mime_type,
             'byte_size', r.byte_size,
             'signed_url', r.signed_url,
             'signed_url_expires_at', r.signed_url_expires_at
           ) end
         ) order by x.ord), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'label', x.label, 'amount', x.amount
         ) order by x.ord), '[]'::jsonb)
    into v_after_fees, v_after_audit
    from (
      select (e ->> 'id')::uuid as id,
             e ->> 'label' as label,
             (e ->> 'amount')::bigint as amount,
             ord
        from jsonb_array_elements(v_after_rows) with ordinality as t(e, ord)
    ) x
    left join public.order_fee_receipts r on r.order_fee_id = x.id;

  select t.items_total, t.fees_total, t.total
    into v_items, v_fees, v_total
    from public.order_totals(p_order_id) t;

  if v_total <= 0 then
    raise exception 'Total pesanan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if v_order.status = 'PENDING_DP' then
    select a.dp_amount, a.remaining_amount into v_dp, v_rem
      from public.order_amounts(v_total, v_order.payment_scheme) a;
  else
    -- The first payment is history: keep the deposit, move only the balance.
    v_dp := v_order.dp_amount;
    v_rem := v_total - v_dp;
    if v_rem < 0 then
      raise exception 'Total baru (%) lebih kecil dari DP yang sudah dibayar (%).',
                      v_total, v_order.dp_amount
        using errcode = '22023', hint = 'TOTAL_BELOW_DEPOSIT';
    end if;
  end if;

  update public.orders
     set total_amount     = v_total,
         dp_amount        = v_dp,
         remaining_amount = v_rem
   where id = p_order_id;

  v_after := jsonb_build_object(
    'fees', v_after_audit,
    'fees_amount', v_fees,
    'total_amount', v_total,
    'dp_amount', v_dp,
    'remaining_amount', v_rem
  );

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (p_order_id, v_actor, 'FEES', v_before, v_after);

  return jsonb_build_object(
    'changed', true,
    'fees_amount', v_fees,
    'fees', v_after_fees,
    'total_amount', v_total,
    'dp_amount', v_dp,
    'remaining_amount', v_rem
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_set_order_fees failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menyimpan biaya tambahan. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_set_order_fees(uuid, jsonb) is
  'Replaces an order''s labelled additional fees by id (preserving receipts), keeping the amount invariant and recording an order_edits row. Admins only.';

revoke all on function public.admin_set_order_fees(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_order_fees(uuid, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- 6b. admin_save_trip / admin_start_trip — the Trip tab's write path (0.11.0)
--
--    Trip fields belong to the active row in public.trips; store-wide fields
--    (admin_whatsapp, pending_dp_expiry_minutes) stay in trip_settings. Both
--    RPCs mirror the active trip into trip_settings in the same transaction, so
--    the storefront never sees a half-saved trip.
-- ----------------------------------------------------------------------------
create or replace function public.admin_save_trip(p_patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_trip  public.trips;
  v_city  text;
  v_tz    text;
  v_open  boolean;
  v_close timestamptz;
  v_eta   text;
  v_wa    text;
  v_min   int;
begin
  perform public.assert_admin();

  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'Data trip tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Only the keys present are validated and written, so flipping one switch
  -- cannot be blocked by an unrelated field the caller did not send.
  if p_patch ? 'city' then
    v_city := btrim(coalesce(p_patch ->> 'city', ''));
    if length(v_city) < 1 or length(v_city) > 80 then
      raise exception 'Kota tujuan harus 1-80 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if p_patch ? 'is_open' then
    if jsonb_typeof(p_patch -> 'is_open') <> 'boolean' then
      raise exception 'Status PO tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_open := (p_patch ->> 'is_open')::boolean;
  end if;

  if p_patch ? 'close_date' then
    v_close := nullif(btrim(coalesce(p_patch ->> 'close_date', '')), '')::timestamptz;
  end if;

  if p_patch ? 'arrival_estimate' then
    v_eta := nullif(btrim(coalesce(p_patch ->> 'arrival_estimate', '')), '');
    if v_eta is not null and length(v_eta) > 120 then
      raise exception 'Estimasi tiba maksimal 120 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if p_patch ? 'admin_whatsapp' then
    v_wa := nullif(btrim(coalesce(p_patch ->> 'admin_whatsapp', '')), '');
    if v_wa is not null and v_wa !~ '^[0-9]{8,20}$' then
      raise exception 'Nomor WhatsApp admin tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if p_patch ? 'pending_dp_expiry_minutes' then
    if jsonb_typeof(p_patch -> 'pending_dp_expiry_minutes') <> 'number' then
      raise exception 'Batas waktu pembayaran tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_min := (p_patch ->> 'pending_dp_expiry_minutes')::int;
    if v_min < 0 or v_min > 20160 then
      raise exception 'Batas waktu pembayaran harus 0-20160 menit.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if p_patch ? 'timezone' then
    v_tz := public.require_timezone(p_patch ->> 'timezone');
  end if;

  select * into v_trip from public.trips t where t.is_active for update;

  if not found then
    -- First save on a project that has never had a trip: the form creates one.
    if v_city is null then
      raise exception 'Isi kota tujuan untuk memulai trip.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    insert into public.trips (city, timezone, close_date, arrival_estimate, is_open, is_active)
    values (
      v_city,
      coalesce(v_tz, public.safe_timezone(
        (select admin_timezone from public.trip_settings where id = 1)
      )),
      v_close, v_eta, coalesce(v_open, true), true
    )
    returning * into v_trip;
  else
    update public.trips
       set city             = coalesce(v_city, city),
           timezone         = coalesce(v_tz, timezone),
           close_date       = case when p_patch ? 'close_date' then v_close else close_date end,
           arrival_estimate = case when p_patch ? 'arrival_estimate' then v_eta else arrival_estimate end,
           is_open          = coalesce(v_open, is_open)
     where id = v_trip.id
    returning * into v_trip;
  end if;

  update public.trip_settings
     set destination_city            = v_trip.city,
         close_date                  = v_trip.close_date,
         arrival_estimate            = v_trip.arrival_estimate,
         is_open                     = v_trip.is_open,
         admin_timezone              = v_trip.timezone,
         admin_whatsapp              = case when p_patch ? 'admin_whatsapp'
                                            then v_wa else admin_whatsapp end,
         pending_dp_expiry_minutes   = coalesce(v_min, pending_dp_expiry_minutes)
   where id = 1;

  return jsonb_build_object(
    'id',               v_trip.id,
    'city',             v_trip.city,
    'timezone',         v_trip.timezone,
    'close_date',       v_trip.close_date,
    'arrival_estimate', v_trip.arrival_estimate,
    'is_open',          v_trip.is_open,
    'is_active',        v_trip.is_active,
    'created_at',       v_trip.created_at
  );

exception
  when others then
    if sqlstate in ('22023', '42501', '23505', '22007', '22008', '22P02', 'P0002') then
      raise;
    end if;
    raise warning 'admin_save_trip failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menyimpan pengaturan trip. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_save_trip(jsonb) is
  'Saves the active trip and the store-wide settings in one transaction, then mirrors the trip into trip_settings for the storefront. Admins only.';

revoke all on function public.admin_save_trip(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_save_trip(jsonb) to authenticated;

-- 0.37.0: p_timezone is the new last argument. Drop the 4-argument signature
-- first so PostgREST sees one function (PGRST203); a 4-argument call resolves to
-- the new form and inherits the current setting.
drop function if exists public.admin_start_trip(text, timestamptz, text, text);

create or replace function public.admin_start_trip(
  p_city             text,
  p_close_date       timestamptz default null,
  p_arrival_estimate text default null,
  p_product_mode     text default 'FRESH',
  p_timezone         text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_city      text;
  v_eta       text;
  v_mode      text;
  v_tz        text;
  v_trip      public.trips;
  v_archived  int := 0;
  v_restocked int := 0;
begin
  perform public.assert_admin();

  v_city := btrim(coalesce(p_city, ''));
  if length(v_city) < 1 or length(v_city) > 80 then
    raise exception 'Kota tujuan harus 1-80 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_eta := nullif(btrim(coalesce(p_arrival_estimate, '')), '');
  if v_eta is not null and length(v_eta) > 120 then
    raise exception 'Estimasi tiba maksimal 120 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Validate the zone before archiving: an invalid value must not leave the
  -- project with no active trip.
  v_tz := public.safe_timezone(
    (select admin_timezone from public.trip_settings where id = 1)
  );
  if nullif(btrim(coalesce(p_timezone, '')), '') is not null then
    v_tz := public.require_timezone(p_timezone);
  end if;

  -- FRESH is the default: a new trip usually brings different souvenirs, so the
  -- old catalogue is archived (kept for order history) instead of restocked.
  -- KEEP is the explicit opt-in for a repeat trip with the same items.
  v_mode := upper(btrim(coalesce(p_product_mode, 'FRESH')));
  if v_mode not in ('FRESH', 'KEEP') then
    raise exception 'Mode produk harus FRESH atau KEEP.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Archive first: the partial unique index allows only one active row.
  update public.trips
     set is_active   = false,
         is_open     = false,
         archived_at = now()
   where is_active;

  insert into public.trips (city, timezone, close_date, arrival_estimate, is_open, is_active)
  values (v_city, v_tz, p_close_date, v_eta, true, true)
  returning * into v_trip;

  update public.trip_settings
     set destination_city = v_trip.city,
         close_date       = v_trip.close_date,
         arrival_estimate = v_trip.arrival_estimate,
         is_open          = true,
         admin_timezone   = v_trip.timezone
   where id = 1;

  if v_mode = 'FRESH' then
    -- Hide the previous trip's catalogue. The rows stay for order history and
    -- for the "copy from another trip" action; quota is deliberately untouched.
    update public.products
       set archived_at = now()
     where archived_at is null;
    get diagnostics v_archived = row_count;
  else
    -- A repeat trip is stocked from scratch: what the admin set per trip
    -- becomes available again. Archived rows are left alone.
    update public.products
       set quota_available = quota_per_trip
     where archived_at is null
       and quota_available <> quota_per_trip;
    get diagnostics v_restocked = row_count;
  end if;

  return jsonb_build_object(
    'id',               v_trip.id,
    'city',             v_trip.city,
    'timezone',         v_trip.timezone,
    'close_date',       v_trip.close_date,
    'arrival_estimate', v_trip.arrival_estimate,
    'is_open',          v_trip.is_open,
    'is_active',        v_trip.is_active,
    'created_at',       v_trip.created_at,
    'product_mode',     v_mode,
    'archived',         v_archived,
    'restocked',        v_restocked
  );

exception
  when others then
    if sqlstate in ('22023', '42501', '23505', '22007', '22008', '22P02') then
      raise;
    end if;
    raise warning 'admin_start_trip failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal memulai trip baru. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_start_trip(text, timestamptz, text, text, text) is
  'Archives the active trip and opens a new one. FRESH (default) archives every active product so the catalogue starts empty; KEEP restocks them to quota_per_trip. p_timezone defaults to the current setting; invalid zones are refused before the old trip is archived. Existing orders keep their trip_id and trip_timezone. Admins only.';

revoke all on function public.admin_start_trip(text, timestamptz, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_start_trip(text, timestamptz, text, text, text) to authenticated;

-- ----------------------------------------------------------------------------
-- 6b1. admin_copy_products — duplicate selected products into the active trip
--
--    A FRESH trip starts with no products. Re-typing a repeat trip's catalogue
--    is the cost of that, so the admin can copy chosen rows from a previous
--    trip. Each copy is a new row (fresh id, trip_id and quota) so the source
--    rows and their order history stay untouched. Quota defaults to the source
--    allowance when the payload omits it.
-- ----------------------------------------------------------------------------
create or replace function public.admin_copy_products(
  p_source_trip_id uuid,
  p_items          jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_active_trip uuid;
  v_item        jsonb;
  v_src         public.products;
  v_id          uuid;
  v_quota       int;
  v_seen        uuid[] := '{}';
  v_ids         uuid[] := '{}';
  v_count       int := 0;
begin
  perform public.assert_admin();

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Pilih minimal satu produk untuk disalin.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  if jsonb_array_length(p_items) > 100 then
    raise exception 'Maksimal 100 produk sekali salin.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  select t.id into v_active_trip from public.trips t where t.is_active;
  if v_active_trip is null then
    raise exception 'Pengaturan trip belum dikonfigurasi oleh admin.'
      using errcode = 'P0005', hint = 'TRIP_NOT_CONFIGURED';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Format item salinan tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    if coalesce(v_item ->> 'product_id', '')
         !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'ID produk tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    v_id := (v_item ->> 'product_id')::uuid;
    if v_id = any (v_seen) then
      raise exception 'Produk yang sama dipilih lebih dari sekali.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_seen := v_seen || v_id;

    select * into v_src
      from public.products p
     where p.id = v_id
       and (p_source_trip_id is null or p.trip_id = p_source_trip_id);
    if not found then
      raise exception 'Produk sumber tidak ditemukan.'
        using errcode = 'P0002', hint = 'PRODUCT_NOT_FOUND';
    end if;

    if v_item ? 'quota' and nullif(btrim(coalesce(v_item ->> 'quota', '')), '') is not null then
      if (v_item ->> 'quota') !~ '^[0-9]{1,7}$' then
        raise exception 'Kuota salinan harus bilangan bulat 0-1000000.'
          using errcode = '22023', hint = 'VALIDATION_ERROR';
      end if;
      v_quota := (v_item ->> 'quota')::int;
    else
      v_quota := v_src.quota_per_trip;
    end if;
    if v_quota < 0 or v_quota > 1000000 then
      raise exception 'Kuota salinan harus bilangan bulat 0-1000000.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;

    insert into public.products (
      name, category, store_location, price, jastip_fee,
      quota_available, quota_per_trip, image_url, description,
      trip_id, archived_at
    ) values (
      v_src.name, v_src.category, v_src.store_location, v_src.price, v_src.jastip_fee,
      v_quota, v_quota, v_src.image_url, v_src.description,
      v_active_trip, null
    ) returning id into v_id;

    v_ids   := v_ids || v_id;
    v_count := v_count + 1;
  end loop;

  return jsonb_build_object(
    'copied',      v_count,
    'trip_id',     v_active_trip,
    'product_ids', to_jsonb(v_ids)
  );

exception
  when others then
    if sqlstate in ('22023', '42501', 'P0002', 'P0005', '22P02') then
      raise;
    end if;
    raise warning 'admin_copy_products failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menyalin produk. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_copy_products(uuid, jsonb) is
  'Copies selected products from a source trip into the active trip as new rows with fresh quotas. Source rows and order history are untouched. Admins only.';

revoke all on function public.admin_copy_products(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_copy_products(uuid, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- 6b1b. admin_list_trips / admin_set_trip_archive — 0.22.0 trip scaling
--
--    Trips grow one per event. One page at a time keeps the pickers usable and
--    avoids the PostgREST row cap. The active trip is always returned and can
--    never be archived; starting a new trip is what archives it.
-- ----------------------------------------------------------------------------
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
             t.timezone,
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
    'timezone', v_trip.timezone,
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

-- ----------------------------------------------------------------------------
-- 6b2. admin_set_bank_selection — choose the at-most-two accounts buyers see
--
--    One transaction clears the old ranks before assigning the new ones, so the
--    partial unique index never sees a transient duplicate. The function takes
--    ids in display order: p_ids[1] becomes rank 1, p_ids[2] rank 2.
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

-- ----------------------------------------------------------------------------
-- 0.38.0 — payment channel administration
--
-- All writes go through these SECURITY DEFINER functions. Clients hold SELECT
-- only, and the public policy hides inactive rows.
-- ----------------------------------------------------------------------------
create or replace function public.admin_save_payment_channel(p_patch jsonb)
returns public.payment_channels
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_id       uuid;
  v_kind     text;
  v_provider text;
  v_label    text;
  v_number   text;
  v_holder   text;
  v_qr_path  text;
  v_qr_url   text;
  v_instr    text;
  v_active   boolean := true;
  v_sort     int;
  v_row      public.payment_channels;
begin
  perform public.assert_admin();

  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'Data metode pembayaran tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if nullif(btrim(coalesce(p_patch ->> 'id', '')), '') is not null then
    if (p_patch ->> 'id')
         !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'ID metode pembayaran tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_id := (p_patch ->> 'id')::uuid;
  end if;

  v_kind := upper(btrim(coalesce(p_patch ->> 'kind', '')));
  if v_kind not in ('BANK', 'QRIS', 'EWALLET') then
    raise exception 'Jenis metode pembayaran tidak dikenal.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_provider := btrim(coalesce(p_patch ->> 'provider', ''));
  v_label    := btrim(coalesce(p_patch ->> 'label', ''));
  if length(v_provider) < 1 or length(v_provider) > 60 then
    raise exception 'Nama penyedia harus 1-60 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;
  if length(v_label) < 1 or length(v_label) > 80 then
    raise exception 'Label metode pembayaran harus 1-80 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_instr := nullif(btrim(coalesce(p_patch ->> 'instructions', '')), '');
  if v_instr is not null and length(v_instr) > 500 then
    raise exception 'Instruksi maksimal 500 karakter.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if p_patch ? 'is_active' then
    if jsonb_typeof(p_patch -> 'is_active') = 'boolean' then
      v_active := (p_patch ->> 'is_active')::boolean;
    else
      raise exception 'Status aktif tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  v_sort := null;
  if p_patch ? 'sort_order' then
    if (p_patch ->> 'sort_order') !~ '^[0-9]{1,7}$' then
      raise exception 'Urutan metode pembayaran tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_sort := (p_patch ->> 'sort_order')::int;
    if v_sort < 0 or v_sort > 1000000 then
      raise exception 'Urutan metode pembayaran tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if v_kind in ('BANK', 'EWALLET') then
    v_number := btrim(coalesce(p_patch ->> 'account_number', ''));
    v_holder := btrim(coalesce(p_patch ->> 'account_holder_name', ''));
    if length(v_number) < 4 or length(v_number) > 40 then
      raise exception 'Nomor rekening/dompet harus 4-40 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    if length(v_holder) < 1 or length(v_holder) > 80 then
      raise exception 'Nama pemilik harus 1-80 karakter.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    v_qr_path := null;
    v_qr_url  := null;
  else
    v_number  := null;
    v_holder  := null;
    v_qr_path := nullif(btrim(coalesce(p_patch ->> 'qr_object_path', '')), '');
    v_qr_url  := nullif(btrim(coalesce(p_patch ->> 'qr_image_url', '')), '');

    if v_qr_url is null or length(v_qr_url) < 8 or length(v_qr_url) > 4096
       or v_qr_url !~* '^https?://[^[:space:]]+$' then
      raise exception 'URL gambar QRIS harus http(s) dan valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
    if v_qr_path is not null
       and (length(v_qr_path) > 512 or v_qr_path not like 'qris/%') then
      raise exception 'Path gambar QRIS tidak valid.'
        using errcode = '22023', hint = 'VALIDATION_ERROR';
    end if;
  end if;

  if v_id is null then
    insert into public.payment_channels (
      kind, provider, label, account_number, account_holder_name,
      qr_object_path, qr_image_url, instructions, is_active, sort_order
    ) values (
      v_kind, v_provider, v_label, v_number, v_holder,
      v_qr_path, v_qr_url, v_instr, v_active, coalesce(v_sort, 0)
    )
    returning * into v_row;
  else
    update public.payment_channels
       set kind = v_kind,
           provider = v_provider,
           label = v_label,
           account_number = v_number,
           account_holder_name = v_holder,
           qr_object_path = v_qr_path,
           qr_image_url = v_qr_url,
           instructions = v_instr,
           is_active = v_active,
           sort_order = coalesce(v_sort, sort_order),
           updated_at = now()
     where id = v_id
    returning * into v_row;

    if v_row.id is null then
      raise exception 'Metode pembayaran tidak ditemukan.'
        using errcode = 'P0002', hint = 'PAYMENT_CHANNEL_NOT_FOUND';
    end if;
  end if;

  return v_row;
exception
  when unique_violation then
    raise exception 'Hanya satu QRIS yang boleh aktif.'
      using errcode = '23505', hint = 'QRIS_ACTIVE_CONFLICT';
end;
$fn$;

comment on function public.admin_save_payment_channel(jsonb) is
  'Creates or updates one BANK/QRIS/EWALLET destination. Admins only.';

revoke all on function public.admin_save_payment_channel(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_save_payment_channel(jsonb) to authenticated;

create or replace function public.admin_set_payment_channel_active(p_id uuid, p_active boolean)
returns public.payment_channels
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_row public.payment_channels;
begin
  perform public.assert_admin();

  select * into v_row from public.payment_channels where id = p_id for update;
  if not found then
    raise exception 'Metode pembayaran tidak ditemukan.'
      using errcode = 'P0002', hint = 'PAYMENT_CHANNEL_NOT_FOUND';
  end if;

  update public.payment_channels
     set is_active = coalesce(p_active, false),
         updated_at = now()
   where id = p_id
  returning * into v_row;

  if not coalesce(p_active, false) then
    update public.trip_settings
       set default_payment_channel = null
     where id = 1 and default_payment_channel = p_id;
  end if;

  return v_row;
exception
  when unique_violation then
    raise exception 'Hanya satu QRIS yang boleh aktif.'
      using errcode = '23505', hint = 'QRIS_ACTIVE_CONFLICT';
end;
$fn$;

comment on function public.admin_set_payment_channel_active(uuid, boolean) is
  'Activates or deactivates a payment channel. Deactivating the default clears it. Admins only.';

revoke all on function public.admin_set_payment_channel_active(uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_payment_channel_active(uuid, boolean) to authenticated;

create or replace function public.admin_delete_payment_channel(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_row public.payment_channels;
begin
  perform public.assert_admin();

  select * into v_row from public.payment_channels where id = p_id for update;
  if not found then
    raise exception 'Metode pembayaran tidak ditemukan.'
      using errcode = 'P0002', hint = 'PAYMENT_CHANNEL_NOT_FOUND';
  end if;
  if v_row.is_active then
    raise exception 'Nonaktifkan metode pembayaran sebelum menghapus.'
      using errcode = '22023', hint = 'CHANNEL_ACTIVE';
  end if;
  if exists (select 1 from public.orders o where o.payment_channel_id = p_id) then
    raise exception 'Metode pembayaran sudah dipakai pesanan dan tidak bisa dihapus.'
      using errcode = '22023', hint = 'CHANNEL_IN_USE';
  end if;

  update public.trip_settings
     set default_payment_channel = null
   where id = 1 and default_payment_channel = p_id;

  delete from public.payment_channels where id = p_id;

  return jsonb_build_object(
    'deleted', true,
    'id', p_id,
    'qr_object_path', v_row.qr_object_path
  );
end;
$fn$;

comment on function public.admin_delete_payment_channel(uuid) is
  'Deletes an inactive, unused payment channel and returns its QRIS object path for Storage cleanup. Admins only.';

revoke all on function public.admin_delete_payment_channel(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_delete_payment_channel(uuid) to authenticated;

create or replace function public.admin_set_default_payment_channel(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_row public.payment_channels;
begin
  perform public.assert_admin();

  if p_id is null then
    update public.trip_settings
       set default_payment_channel = null
     where id = 1;
    return jsonb_build_object('default_payment_channel', null);
  end if;

  select * into v_row from public.payment_channels where id = p_id;
  if not found then
    raise exception 'Metode pembayaran tidak ditemukan.'
      using errcode = 'P0002', hint = 'PAYMENT_CHANNEL_NOT_FOUND';
  end if;
  if not v_row.is_active then
    raise exception 'Metode pembayaran harus aktif untuk dijadikan default.'
      using errcode = '22023', hint = 'PAYMENT_DEFAULT_INACTIVE';
  end if;

  update public.trip_settings
     set default_payment_channel = p_id
   where id = 1;

  return jsonb_build_object('default_payment_channel', p_id);
end;
$fn$;

comment on function public.admin_set_default_payment_channel(uuid) is
  'Sets or clears the store-wide default payment channel. Admins only.';

revoke all on function public.admin_set_default_payment_channel(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_default_payment_channel(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 0.38.0 — one-time backfill from the legacy bank list
--
-- Only the two ranked/visible accounts were public before this version. Hidden
-- rows are copied as inactive, so an admin can restore them without exposing a
-- private account. Re-use the bank id, which makes a re-run idempotent and lets
-- an order reference the migrated row. Run only while the channel table is
-- empty, so a later admin edit or delete is never overwritten by a re-run.
-- ----------------------------------------------------------------------------
do $fn$
begin
  if not exists (select 1 from public.payment_channels) then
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
        100 + row_number() over (
          order by b.selected_rank nulls last, b.bank_name, b.id
        )::int
      )
    from public.bank_accounts b
    on conflict (id) do nothing;

    update public.trip_settings ts
       set default_payment_channel = (
         select b.id from public.bank_accounts b where b.selected_rank = 1
       )
     where ts.id = 1
       and ts.default_payment_channel is null
       and exists (
         select 1 from public.bank_accounts b where b.selected_rank = 1
       );
  end if;
end
$fn$;

-- ----------------------------------------------------------------------------
-- 6c. release_expired_orders — public garbage collection
--     Quota is deducted at order creation, so a burst of abandoned orders can
--     pin a product's stock until an admin notices. This cancels PENDING_DP
--     orders older than trip_settings.pending_dp_expiry_minutes and returns
--     their quota.
--
--     Callable by anon on purpose: it applies a transition the *server* clock
--     already decided, takes no client input, is bounded and idempotent, and
--     it is the only way a storefront can unstick itself when every item shows
--     "Stok habis". It cannot cancel a fresh order: the cutoff is now() minus
--     a server-side window, never a client-supplied timestamp.
-- ----------------------------------------------------------------------------
create or replace function public.release_expired_orders()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  c_batch   constant int := 50;
  v_minutes int;
  v_id      uuid;
  v_count   int := 0;
  v_skipped int := 0;
begin
  select ts.pending_dp_expiry_minutes into v_minutes
    from public.trip_settings ts
   where ts.id = 1;
  v_minutes := coalesce(v_minutes, 120);

  if v_minutes <= 0 then
    return jsonb_build_object('released', 0, 'skipped', 0, 'minutes', 0);
  end if;

  for v_id in
    select o.id
      from public.orders o
     where o.status = 'PENDING_DP'
       and o.created_at < now() - make_interval(mins => v_minutes)
     order by o.created_at
     limit c_batch
       for update skip locked
  loop
    begin
      perform public.apply_order_status(v_id, 'CANCELLED', null);
      v_count := v_count + 1;
    exception
      when others then
        -- one unreadable order must not abort the batch
        v_skipped := v_skipped + 1;
        raise warning 'release_expired_orders skipped %: % [%]', v_id, sqlerrm, sqlstate;
    end;
  end loop;

  return jsonb_build_object('released', v_count, 'skipped', v_skipped, 'minutes', v_minutes);
end;
$fn$;

comment on function public.release_expired_orders() is
  'Cancels PENDING_DP orders past the DP window and returns their quota. Callable by anon.';

revoke all on function public.release_expired_orders()
  from public, anon, authenticated;
grant execute on function public.release_expired_orders() to anon, authenticated;

-- ----------------------------------------------------------------------------
-- lookup rate limiting (0.36.0)
--
-- Two private tables back a sliding-window limiter for the public lookup:
-- lookup_rate_config holds the per-deployment hash seed and the tunable
-- limits; lookup_attempts holds one row per attempt, keyed by a hash of the
-- normalized phone (and a best-effort hash of the client IP). No raw code,
-- phone or IP is stored. Clients hold no privilege on either table; only
-- lookup_order() (SECURITY DEFINER) writes them through the helpers below.
-- ----------------------------------------------------------------------------
create table if not exists public.lookup_rate_config (
  id              smallint primary key default 1
                  constraint lookup_rate_config_one_row_chk check (id = 1),
  seed            bigint not null default hashtextextended(gen_random_uuid()::text, 0),
  phone_limit     int not null default 20
                  constraint lookup_rate_config_phone_chk check (phone_limit between 1 and 1000),
  ip_limit        int not null default 100
                  constraint lookup_rate_config_ip_chk check (ip_limit between 0 and 10000),
  window_seconds  int not null default 900
                  constraint lookup_rate_config_window_chk check (window_seconds between 30 and 86400),
  retention_hours int not null default 24
                  constraint lookup_rate_config_retention_chk check (retention_hours between 1 and 168),
  constraint lookup_rate_config_retention_window_chk
    check (retention_hours * 3600 >= window_seconds)
);

insert into public.lookup_rate_config (id) values (1)
on conflict (id) do nothing;

create table if not exists public.lookup_attempts (
  id           bigint generated always as identity primary key,
  phone_hash   bigint not null,
  ip_hash      bigint,
  attempted_at timestamptz not null default now()
);

create index if not exists lookup_attempts_phone_idx
  on public.lookup_attempts (phone_hash, attempted_at desc);

create index if not exists lookup_attempts_ip_idx
  on public.lookup_attempts (ip_hash, attempted_at desc)
  where ip_hash is not null;

create index if not exists lookup_attempts_time_idx
  on public.lookup_attempts (attempted_at);

alter table public.lookup_rate_config enable row level security;
alter table public.lookup_attempts enable row level security;

revoke all on table public.lookup_rate_config from public, anon, authenticated, service_role;
revoke all on table public.lookup_attempts from public, anon, authenticated, service_role;

comment on table public.lookup_rate_config is
  'Private 0.36.0 rate-limit config: hash seed and phone/IP window limits for lookup_order(). No client grants.';
comment on table public.lookup_attempts is
  'Private 0.36.0 sliding-window attempts for lookup_order(): hashes only, no raw phone/IP/code. No client grants.';

-- The client IP is best-effort: prefer the proxy-set headers, else the last
-- x-forwarded-for token. A missing or malformed header yields null (phone-only
-- enforcement). This is never exposed to the client.
create or replace function public.lookup_client_ip()
returns text
language plpgsql
stable
set search_path = ''
as $fn$
declare
  v_raw  text;
  v_json jsonb;
  v_ip   text;
begin
  v_raw := current_setting('request.headers', true);
  if v_raw is null or btrim(v_raw) = '' then
    return null;
  end if;

  begin
    v_json := v_raw::jsonb;
  exception
    when others then
      return null;
  end;

  v_ip := nullif(btrim(coalesce(v_json ->> 'cf-connecting-ip',
                                v_json ->> 'x-real-ip')), '');
  if v_ip is null then
    v_ip := nullif(btrim(split_part(coalesce(v_json ->> 'x-forwarded-for', ''), ',', -1)), '');
  end if;
  if v_ip is null or length(v_ip) > 64 then
    return null;
  end if;
  return v_ip;
end;
$fn$;

-- The guard serializes per phone (then per IP), prunes that key's expired rows,
-- checks the sliding window, and inserts the attempt. It raises PT429 (mapped
-- to HTTP 429 by PostgREST) with a JSON detail carrying retry_after_seconds.
-- It deliberately checks before the order query: an over-limit caller never
-- reaches the order table. Returns the phone key so lookup_order() can clear
-- the phone's window on a successful match.
create or replace function public.lookup_rate_guard(p_wa text, p_ip text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_cfg          public.lookup_rate_config;
  v_phone_key    bigint;
  v_ip_key       bigint;
  v_window       interval;
  v_phone_count  int;
  v_ip_count     int;
  v_phone_oldest timestamptz;
  v_ip_oldest    timestamptz;
  v_phone_retry  int := 0;
  v_ip_retry     int := 0;
  v_retry        int;
  v_scope        text;
begin
  if p_wa is null or btrim(p_wa) = '' then
    raise exception 'Nomor WhatsApp tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  select * into v_cfg
    from public.lookup_rate_config
   where id = 1;
  if not found then
    raise exception 'Konfigurasi pembatasan cek pesanan belum tersedia.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
  end if;

  v_phone_key := hashtextextended(p_wa, v_cfg.seed);
  v_ip_key := case
    when p_ip is null or btrim(p_ip) = '' then null
    else hashtextextended(btrim(p_ip), v_cfg.seed)
  end;
  v_window := make_interval(secs => v_cfg.window_seconds);

  perform pg_advisory_xact_lock(v_phone_key);
  if v_ip_key is not null then
    perform pg_advisory_xact_lock(v_ip_key);
  end if;

  delete from public.lookup_attempts
   where phone_hash = v_phone_key
     and attempted_at <= now() - v_window;

  if v_ip_key is not null then
    delete from public.lookup_attempts
     where ip_hash = v_ip_key
       and attempted_at <= now() - v_window;
  end if;

  select count(*), min(attempted_at)
    into v_phone_count, v_phone_oldest
    from public.lookup_attempts
   where phone_hash = v_phone_key
     and attempted_at > now() - v_window;

  if v_ip_key is not null then
    select count(*), min(attempted_at)
      into v_ip_count, v_ip_oldest
      from public.lookup_attempts
     where ip_hash = v_ip_key
       and attempted_at > now() - v_window;
  end if;

  if v_phone_count >= v_cfg.phone_limit then
    v_phone_retry := ceil(extract(epoch from (v_phone_oldest + v_window - now())))::int;
  end if;
  if v_ip_key is not null and v_cfg.ip_limit > 0 and v_ip_count >= v_cfg.ip_limit then
    v_ip_retry := ceil(extract(epoch from (v_ip_oldest + v_window - now())))::int;
  end if;

  if v_phone_retry > 0 or v_ip_retry > 0 then
    v_retry := least(greatest(v_phone_retry, v_ip_retry, 1), v_cfg.window_seconds);
    v_scope := case
      when v_phone_retry > 0 and v_ip_retry > 0 then 'phone+ip'
      when v_phone_retry > 0 then 'phone'
      else 'ip'
    end;

    raise exception 'Terlalu banyak percobaan. Coba lagi dalam % menit.',
      greatest(1, ceil(v_retry / 60.0)::int)
      using errcode = 'PT429',
            hint = 'RATE_LIMITED',
            detail = jsonb_build_object(
              'scope', v_scope,
              'retry_after_seconds', v_retry,
              'window_seconds', v_cfg.window_seconds,
              'limit', case when v_scope = 'ip' then v_cfg.ip_limit else v_cfg.phone_limit end
            )::text;
  end if;

  insert into public.lookup_attempts (phone_hash, ip_hash)
  values (v_phone_key, v_ip_key);

  return v_phone_key;
end;
$fn$;

create or replace function public.lookup_rate_reset(p_phone_key bigint)
returns void
language sql
security definer
set search_path = ''
as $fn$
  delete from public.lookup_attempts where phone_hash = p_phone_key;
$fn$;

create or replace function public.prune_lookup_attempts()
returns integer
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_retention int;
  v_deleted   int;
begin
  select retention_hours into v_retention
    from public.lookup_rate_config
   where id = 1;
  if v_retention is null then
    return 0;
  end if;

  delete from public.lookup_attempts
   where attempted_at < now() - make_interval(hours => v_retention);
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$fn$;

comment on function public.lookup_client_ip() is
  'Best-effort client IP from PostgREST request.headers; null when absent/malformed. Internal only.';
comment on function public.lookup_rate_guard(text, text) is
  'Sliding-window guard for lookup_order(): hashes the phone/IP, raises PT429/RATE_LIMITED over the limit, returns the phone key. Internal only.';
comment on function public.lookup_rate_reset(bigint) is
  'Clears a phone key after a successful lookup. Internal only.';
comment on function public.prune_lookup_attempts() is
  'Deletes lookup_attempts older than lookup_rate_config.retention_hours. Run daily.';

revoke all on function public.lookup_client_ip()
  from public, anon, authenticated, service_role;
revoke all on function public.lookup_rate_guard(text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.lookup_rate_reset(bigint)
  from public, anon, authenticated, service_role;
revoke all on function public.prune_lookup_attempts()
  from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- lookup_order() — rate-limited buyer payload
--
--    A sliding-window guard (0.36.0) runs before the order query and raises
--    PT429 / RATE_LIMITED when the phone (or client IP) is over the limit. A
--    hit clears the phone's window. The signed URL is returned only after the
--    order code and WhatsApp number match. Still no customer_name,
--    shipping_address or customer_wa. An expired link is returned as url =
--    null with expired = true so the page can say so instead of showing a
--    broken link.
-- ----------------------------------------------------------------------------
create or replace function public.lookup_order(p_code text, p_wa text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_code      text;
  v_wa        text;
  v_order     public.orders;
  v_phone_key bigint;
begin
  v_code := upper(btrim(coalesce(p_code, '')));
  if length(v_code) < 6 or length(v_code) > 40 then
    raise exception 'Kode pesanan tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Same normalisation as submit_jastip_order(), so 08…, 628… and +62… all match.
  v_wa := public.normalize_wa(p_wa);
  if length(v_wa) < 10 or length(v_wa) > 15 then
    raise exception 'Nomor WhatsApp tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  -- Rate-limit before touching the order table. The guard stores hashes only
  -- and returns the phone key so a hit can clear this phone's window.
  v_phone_key := public.lookup_rate_guard(v_wa, public.lookup_client_ip());

  select * into v_order
    from public.orders o
   where o.order_code = v_code
     and o.customer_wa = v_wa;

  -- A miss returns null instead of raising. A typo in the code or the phone is
  -- the likeliest event on this page, and it is the customer's mistake, not a
  -- server fault — a 500 there would bury real errors in the API log. One answer
  -- for a wrong code and a wrong phone alike also keeps the response from
  -- becoming a way to test whether a code exists.
  if not found then
    return null;
  end if;

  -- A successful lookup clears the phone's window; IP attempts stay for the
  -- broader abuse backstop.
  perform public.lookup_rate_reset(v_phone_key);

  return jsonb_build_object(
    'order_code',       v_order.order_code,
    'status',           v_order.status,
    'payment_scheme',   v_order.payment_scheme,
    'payment_channel_id', v_order.payment_channel_id,
    'payment_channel',  v_order.payment_channel,
    'total_amount',     v_order.total_amount,
    'dp_amount',        v_order.dp_amount,
    'remaining_amount', v_order.remaining_amount,
    -- Settlement: remaining_amount stays the billed balance; settled says it
    -- has been collected, so the page can hide the Sisa row and print the date.
    'settled',          v_order.settled_at is not null,
    'settled_at',       v_order.settled_at,
    'courier',          v_order.courier,
    'tracking_number',  v_order.tracking_number,
    'tracking_url',     v_order.tracking_url,
    'created_at',       v_order.created_at,
    'updated_at',       v_order.updated_at,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name', p.name,
               'quantity', oi.quantity,
               'price', oi.price_at_purchase,
               'fee', oi.fee_at_purchase
             ) order by p.name)
        from public.order_items oi
        join public.products p on p.id = oi.product_id
       where oi.order_id = v_order.id
    ), '[]'::jsonb),
    -- Additional charges, their subtotal, and each fee's optional receipt. The
    -- signed URL is a bearer link, returned only after the code+phone match.
    'fees', coalesce((
      select jsonb_agg(jsonb_build_object(
               'label', f.label,
               'amount', f.amount,
               'receipt', case
                 when r.id is null then null
                 else jsonb_build_object(
                   'mime_type', r.mime_type,
                   'url', case when r.signed_url_expires_at > now() then r.signed_url else null end,
                   'expires_at', r.signed_url_expires_at,
                   'expired', r.signed_url_expires_at <= now()
                 )
               end
             ) order by f.created_at, f.id)
        from public.order_fees f
        left join public.order_fee_receipts r on r.order_fee_id = f.id
       where f.order_id = v_order.id
    ), '[]'::jsonb),
    -- Purchase receipts (bukti/struk belanja), same live-link rule.
    'purchase_receipts', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', pr.id,
               'mime_type', pr.mime_type,
               'url', case when pr.signed_url_expires_at > now() then pr.signed_url else null end,
               'expires_at', pr.signed_url_expires_at,
               'expired', pr.signed_url_expires_at <= now()
             ) order by pr.created_at, pr.id)
        from public.order_purchase_receipts pr
       where pr.order_id = v_order.id
    ), '[]'::jsonb),
    'fees_amount', (
      select coalesce(sum(f.amount), 0)::bigint
        from public.order_fees f
       where f.order_id = v_order.id
    ),
    'items_total', (
      select coalesce(sum(oi.quantity * (oi.price_at_purchase + oi.fee_at_purchase)), 0)::bigint
        from public.order_items oi
       where oi.order_id = v_order.id
    ),
    -- The admin's number is already public on the storefront; carrying it here
    -- keeps the page to one round trip.
    'admin_whatsapp', (select ts.admin_whatsapp from public.trip_settings ts where ts.id = 1),
    -- The order's own snapshot, so an old order keeps its zone after a later
    -- trip or a setting change. Fall back to the current setting for pre-0.37
    -- rows; safe_timezone() keeps an invalid value from breaking Intl.
    'trip_timezone', public.safe_timezone(coalesce(
      v_order.trip_timezone,
      (select ts.admin_timezone from public.trip_settings ts where ts.id = 1)
    )),
    -- Legacy key for cached cek.js clients: the current setting, not the order
    -- snapshot. New clients prefer trip_timezone above.
    'admin_timezone', (
      select to_jsonb(ts) ->> 'admin_timezone'
        from public.trip_settings ts where ts.id = 1
    )
  );
end;
$fn$;

comment on function public.lookup_order(text, text) is
  'Customer order status by order_code + WhatsApp number. Returns status, amounts, settlement state, item names/prices, additional fees and purchase receipts with their optional live links, the admin contact, the order''s trip timezone snapshot and the current admin zone only — never customer PII — or null when nothing matches. Callable by anon.';

revoke all on function public.lookup_order(text, text) from public, anon, authenticated;
grant execute on function public.lookup_order(text, text) to anon, authenticated;

-- ============================================================================
--  0.26.0 — receipts (bukti/struk) for additional fees
--
--  A fee line may carry one optional receipt. The file itself lives in the
--  private `order-receipts` Storage bucket (see 0.26.1); this migration stores
--  only the metadata the panel and the buyer lookup need: the object path, MIME
--  type, byte size and a signed URL with its expiry.
--
--  Buyer access stays behind the same barrier as lookup_order(): the signed URL
--  is returned only after order_code + customer_wa match. No anon SELECT is
--  granted on the table, and no anon Storage policy is added.
--
--  The critical change is admin_set_order_fees(): 0.24.0 deleted every fee row
--  and reinserted it, which would orphan every receipt on the next label or
--  amount edit. The function now upserts by id, so an existing fee keeps its id
--  (and its receipt) across edits. A payload with no ids keeps the old
--  replace-all behaviour, so a cached 0.24 panel still works; it loses receipts
--  only when it actually changes a fee.
--
--  Requires 0.24.0. Safe to re-run.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- order_fee_receipts — one optional receipt per fee, written only by
-- admin_set_order_fee_receipt() (SECURITY DEFINER). Clients can read the
-- metadata as an embedded relation on an admin order select and nothing more.
-- ----------------------------------------------------------------------------
create table if not exists public.order_fee_receipts (
  id                    uuid        primary key default gen_random_uuid(),
  order_fee_id          uuid        not null unique
                          references public.order_fees (id) on delete cascade,
  object_path           text        not null unique,
  mime_type             text        not null,
  byte_size             integer     not null,
  signed_url            text        not null,
  signed_url_expires_at timestamptz not null,
  uploaded_by           uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint order_fee_receipts_mime_chk check (
    mime_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  constraint order_fee_receipts_size_chk check (byte_size between 1 and 5242880),
  constraint order_fee_receipts_path_chk check (
    length(object_path) between 1 and 512 and object_path like 'orders/%'),
  constraint order_fee_receipts_url_chk check (
    length(signed_url) between 8 and 4096 and signed_url ~ '^https://')
);

comment on table public.order_fee_receipts is
  'One optional receipt per additional fee. The file lives in the private order-receipts bucket; this row carries the path, MIME, size and a signed URL for the buyer. Written only by admin_set_order_fee_receipt().';

alter table public.order_fee_receipts enable row level security;

drop policy if exists order_fee_receipts_admin_read on public.order_fee_receipts;
create policy order_fee_receipts_admin_read
  on public.order_fee_receipts for select
  to authenticated
  using (public.is_admin());

revoke all on table public.order_fee_receipts from anon, authenticated;
grant select on table public.order_fee_receipts to authenticated;

-- The audit table gains one kind. Existing rows are untouched. NOT VALID keeps
-- a re-run safe on a project that already has newer kinds (SETTLEMENT,
-- UNPAID_SHIP, ...): this intermediate set must not re-check history, and the
-- final constraint below covers every kind.
alter table public.order_edits drop constraint if exists order_edits_kind_chk;
alter table public.order_edits add constraint order_edits_kind_chk
  check (kind in ('DETAILS', 'SCHEME', 'ITEMS', 'FEES', 'RECEIPT')) not valid;

-- ----------------------------------------------------------------------------


-- ----------------------------------------------------------------------------
-- admin_set_order_fee_receipt(...) — attach or replace one fee's receipt
--
--    The file is uploaded by the admin panel first (private bucket). This RPC
--    validates the metadata and stores the buyer-facing signed URL. It allows a
--    final order on purpose: a receipt is documentation, not a money change.
--    Archived trips are refused like every other edit.
--
--    Returns { changed, receipt }.
--    Error codes: 22023 VALIDATION_ERROR / TRIP_ARCHIVED, P0002 ORDER_NOT_FOUND
--                 / FEE_NOT_FOUND, 42501 FORBIDDEN, P0001 internal.
-- ----------------------------------------------------------------------------
create or replace function public.admin_set_order_fee_receipt(
  p_order_id             uuid,
  p_fee_id               uuid,
  p_object_path          text,
  p_mime_type            text,
  p_byte_size            integer,
  p_signed_url           text,
  p_signed_url_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor          uuid := public.assert_admin();
  v_order          public.orders;
  v_receipt        public.order_fee_receipts;
  v_path           text;
  v_mime           text;
  v_url            text;
  v_before         jsonb;
  v_after          jsonb;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.trip_id is not null
     and exists (
       select 1 from public.trips t
        where t.id = v_order.trip_id
          and t.archived_at is not null
     ) then
    raise exception 'Pesanan dari trip yang sudah diarsipkan tidak bisa diubah.'
      using errcode = '22023', hint = 'TRIP_ARCHIVED';
  end if;

  if not exists (
    select 1 from public.order_fees f
     where f.id = p_fee_id
       and f.order_id = p_order_id
  ) then
    raise exception 'Biaya tambahan tidak ditemukan pada pesanan ini.'
      using errcode = 'P0002', hint = 'FEE_NOT_FOUND';
  end if;

  v_path := btrim(coalesce(p_object_path, ''));
  if length(v_path) < 1
     or length(v_path) > 512
     or v_path not like 'orders/' || p_order_id::text || '/' || p_fee_id::text || '/%' then
    raise exception 'Lokasi berkas bukti tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_mime := lower(btrim(coalesce(p_mime_type, '')));
  if v_mime not in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') then
    raise exception 'Tipe berkas bukti harus JPEG, PNG, WebP, atau PDF.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if p_byte_size is null or p_byte_size < 1 or p_byte_size > 5242880 then
    raise exception 'Ukuran berkas bukti maksimal 5 MB.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_url := btrim(coalesce(p_signed_url, ''));
  if length(v_url) < 8 or length(v_url) > 4096 or v_url !~ '^https://' then
    raise exception 'Link bukti tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if p_signed_url_expires_at is null or p_signed_url_expires_at <= now() then
    raise exception 'Masa berlaku link bukti tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_after := jsonb_build_object(
    'object_path', v_path,
    'mime_type', v_mime,
    'byte_size', p_byte_size,
    'signed_url', v_url,
    'signed_url_expires_at', p_signed_url_expires_at
  );

  select * into v_receipt
    from public.order_fee_receipts r
   where r.order_fee_id = p_fee_id;

  if found then
    v_before := jsonb_build_object(
      'object_path', v_receipt.object_path,
      'mime_type', v_receipt.mime_type,
      'byte_size', v_receipt.byte_size,
      'signed_url', v_receipt.signed_url,
      'signed_url_expires_at', v_receipt.signed_url_expires_at
    );
    if v_before = v_after then
      return jsonb_build_object(
        'changed', false,
        'receipt', jsonb_build_object(
          'id', v_receipt.id,
          'order_fee_id', v_receipt.order_fee_id,
          'object_path', v_receipt.object_path,
          'mime_type', v_receipt.mime_type,
          'byte_size', v_receipt.byte_size,
          'signed_url', v_receipt.signed_url,
          'signed_url_expires_at', v_receipt.signed_url_expires_at
        )
      );
    end if;
  else
    v_before := null;
  end if;

  insert into public.order_fee_receipts (
    order_fee_id, object_path, mime_type, byte_size,
    signed_url, signed_url_expires_at, uploaded_by
  )
  values (
    p_fee_id, v_path, v_mime, p_byte_size,
    v_url, p_signed_url_expires_at, v_actor
  )
  on conflict (order_fee_id) do update
    set object_path           = excluded.object_path,
        mime_type             = excluded.mime_type,
        byte_size             = excluded.byte_size,
        signed_url            = excluded.signed_url,
        signed_url_expires_at = excluded.signed_url_expires_at,
        uploaded_by           = excluded.uploaded_by,
        updated_at            = now();

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (
    p_order_id,
    v_actor,
    'RECEIPT',
    jsonb_build_object('receipt', v_before),
    jsonb_build_object('receipt', v_after)
  );

  select * into v_receipt
    from public.order_fee_receipts r
   where r.order_fee_id = p_fee_id;

  return jsonb_build_object(
    'changed', true,
    'receipt', jsonb_build_object(
      'id', v_receipt.id,
      'order_fee_id', v_receipt.order_fee_id,
      'object_path', v_receipt.object_path,
      'mime_type', v_receipt.mime_type,
      'byte_size', v_receipt.byte_size,
      'signed_url', v_receipt.signed_url,
      'signed_url_expires_at', v_receipt.signed_url_expires_at
    )
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_set_order_fee_receipt failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menyimpan bukti biaya. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_set_order_fee_receipt(uuid, uuid, text, text, integer, text, timestamptz) is
  'Attaches or replaces one additional fee''s receipt metadata and signed URL, recording an order_edits RECEIPT row. Admins only.';

revoke all on function public.admin_set_order_fee_receipt(uuid, uuid, text, text, integer, text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_order_fee_receipt(uuid, uuid, text, text, integer, text, timestamptz)
  to authenticated;

-- ----------------------------------------------------------------------------
-- admin_clear_order_fee_receipt(order_id uuid, fee_id uuid)
--
--    Removes the metadata row and returns the object path so the panel can
--    delete the file from Storage. A no-op when the fee has no receipt.
--
--    Returns { changed, object_path }.
-- ----------------------------------------------------------------------------
create or replace function public.admin_clear_order_fee_receipt(
  p_order_id uuid,
  p_fee_id   uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor   uuid := public.assert_admin();
  v_order   public.orders;
  v_receipt public.order_fee_receipts;
  v_before  jsonb;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.trip_id is not null
     and exists (
       select 1 from public.trips t
        where t.id = v_order.trip_id
          and t.archived_at is not null
     ) then
    raise exception 'Pesanan dari trip yang sudah diarsipkan tidak bisa diubah.'
      using errcode = '22023', hint = 'TRIP_ARCHIVED';
  end if;

  if not exists (
    select 1 from public.order_fees f
     where f.id = p_fee_id
       and f.order_id = p_order_id
  ) then
    raise exception 'Biaya tambahan tidak ditemukan pada pesanan ini.'
      using errcode = 'P0002', hint = 'FEE_NOT_FOUND';
  end if;

  select * into v_receipt
    from public.order_fee_receipts r
   where r.order_fee_id = p_fee_id;

  if not found then
    return jsonb_build_object('changed', false);
  end if;

  v_before := jsonb_build_object(
    'object_path', v_receipt.object_path,
    'mime_type', v_receipt.mime_type,
    'byte_size', v_receipt.byte_size,
    'signed_url', v_receipt.signed_url,
    'signed_url_expires_at', v_receipt.signed_url_expires_at
  );

  delete from public.order_fee_receipts where order_fee_id = p_fee_id;

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (
    p_order_id,
    v_actor,
    'RECEIPT',
    jsonb_build_object('receipt', v_before),
    jsonb_build_object('receipt', null)
  );

  return jsonb_build_object(
    'changed', true,
    'object_path', v_receipt.object_path
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_clear_order_fee_receipt failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menghapus bukti biaya. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_clear_order_fee_receipt(uuid, uuid) is
  'Removes one additional fee''s receipt metadata, returning the object path for Storage cleanup. Admins only.';

revoke all on function public.admin_clear_order_fee_receipt(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_clear_order_fee_receipt(uuid, uuid) to authenticated;

-- ============================================================================
--  0.27.0 — purchase receipts (bukti/struk belanja) on Barang Dibeli
--
--  An order may carry up to 10 purchase receipts. The files live in the
--  private `order-receipts` Storage bucket (0.26.1) under
--  `orders/<order_id>/purchases/<uuid>.<ext>`; only the metadata is stored.
--  Buyer access stays behind lookup_order() and a live signed URL.
-- ============================================================================

create table if not exists public.order_purchase_receipts (
  id                    uuid        primary key default gen_random_uuid(),
  order_id              uuid        not null
                          references public.orders (id) on delete cascade,
  object_path           text        not null unique,
  mime_type             text        not null,
  byte_size             integer     not null,
  signed_url            text        not null,
  signed_url_expires_at timestamptz not null,
  uploaded_by           uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint order_purchase_receipts_mime_chk check (
    mime_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  constraint order_purchase_receipts_size_chk check (byte_size between 1 and 5242880),
  constraint order_purchase_receipts_path_chk check (
    length(object_path) between 1 and 512 and object_path like 'orders/%'),
  constraint order_purchase_receipts_url_chk check (
    length(signed_url) between 8 and 4096 and signed_url ~ '^https://')
);

create index if not exists order_purchase_receipts_order_idx
  on public.order_purchase_receipts (order_id, created_at);

comment on table public.order_purchase_receipts is
  'Optional purchase receipts (bukti/struk belanja) for an order, up to 10. Files live in the private order-receipts bucket; rows carry the path, MIME, size and a buyer signed URL. Written only by admin_add_order_purchase_receipt()/admin_clear_order_purchase_receipt().';

alter table public.order_purchase_receipts enable row level security;

drop policy if exists order_purchase_receipts_admin_read on public.order_purchase_receipts;
create policy order_purchase_receipts_admin_read
  on public.order_purchase_receipts for select
  to authenticated
  using (public.is_admin());

revoke all on table public.order_purchase_receipts from anon, authenticated;
grant select on table public.order_purchase_receipts to authenticated;

alter table public.order_edits drop constraint if exists order_edits_kind_chk;
alter table public.order_edits add constraint order_edits_kind_chk
  check (kind in ('DETAILS', 'SCHEME', 'ITEMS', 'FEES', 'RECEIPT', 'PURCHASE_RECEIPT',
                  'SETTLEMENT', 'UNPAID_SHIP'));

create or replace function public.admin_add_order_purchase_receipt(
  p_order_id              uuid,
  p_object_path           text,
  p_mime_type             text,
  p_byte_size             integer,
  p_signed_url            text,
  p_signed_url_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  c_max_receipts constant int := 10;

  v_actor    uuid := public.assert_admin();
  v_order    public.orders;
  v_path     text;
  v_mime     text;
  v_url      text;
  v_count    int;
  v_receipt  public.order_purchase_receipts;
  v_after    jsonb;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.status = 'CANCELLED' then
    raise exception 'Pesanan yang dibatalkan tidak bisa diberi bukti belanja.'
      using errcode = '22023', hint = 'ORDER_CANCELLED';
  end if;

  if v_order.trip_id is not null
     and exists (
       select 1 from public.trips t
        where t.id = v_order.trip_id
          and t.archived_at is not null
     ) then
    raise exception 'Pesanan dari trip yang sudah diarsipkan tidak bisa diubah.'
      using errcode = '22023', hint = 'TRIP_ARCHIVED';
  end if;

  v_path := btrim(coalesce(p_object_path, ''));
  if length(v_path) < 1
     or length(v_path) > 512
     or v_path not like 'orders/' || p_order_id::text || '/purchases/%' then
    raise exception 'Lokasi berkas bukti belanja tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_mime := lower(btrim(coalesce(p_mime_type, '')));
  if v_mime not in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') then
    raise exception 'Tipe berkas bukti harus JPEG, PNG, WebP, atau PDF.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if p_byte_size is null or p_byte_size < 1 or p_byte_size > 5242880 then
    raise exception 'Ukuran berkas bukti maksimal 5 MB.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_url := btrim(coalesce(p_signed_url, ''));
  if length(v_url) < 8 or length(v_url) > 4096 or v_url !~ '^https://' then
    raise exception 'Link bukti tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if p_signed_url_expires_at is null or p_signed_url_expires_at <= now() then
    raise exception 'Masa berlaku link bukti tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  select count(*) into v_count
    from public.order_purchase_receipts r
   where r.order_id = p_order_id;

  if v_count >= c_max_receipts then
    raise exception 'Maksimal % bukti belanja per pesanan.', c_max_receipts
      using errcode = '22023', hint = 'RECEIPT_LIMIT_REACHED';
  end if;

  insert into public.order_purchase_receipts (
    order_id, object_path, mime_type, byte_size,
    signed_url, signed_url_expires_at, uploaded_by
  )
  values (
    p_order_id, v_path, v_mime, p_byte_size,
    v_url, p_signed_url_expires_at, v_actor
  )
  returning * into v_receipt;

  v_after := jsonb_build_object(
    'receipt', jsonb_build_object(
      'id', v_receipt.id,
      'object_path', v_receipt.object_path,
      'mime_type', v_receipt.mime_type,
      'byte_size', v_receipt.byte_size,
      'signed_url', v_receipt.signed_url,
      'signed_url_expires_at', v_receipt.signed_url_expires_at
    )
  );

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (p_order_id, v_actor, 'PURCHASE_RECEIPT', jsonb_build_object('receipt', null), v_after);

  return jsonb_build_object(
    'changed', true,
    'count', v_count + 1,
    'receipt', v_after -> 'receipt'
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_add_order_purchase_receipt failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menyimpan bukti belanja. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_add_order_purchase_receipt(uuid, text, text, integer, text, timestamptz) is
  'Attaches one optional purchase receipt (max 10 per order) and records an order_edits PURCHASE_RECEIPT row. Admins only.';

revoke all on function public.admin_add_order_purchase_receipt(uuid, text, text, integer, text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_add_order_purchase_receipt(uuid, text, text, integer, text, timestamptz)
  to authenticated;

create or replace function public.admin_refresh_order_purchase_receipt(
  p_order_id              uuid,
  p_receipt_id            uuid,
  p_signed_url            text,
  p_signed_url_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor   uuid := public.assert_admin();
  v_order   public.orders;
  v_receipt public.order_purchase_receipts;
  v_url     text;
  v_before  jsonb;
  v_after   jsonb;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.trip_id is not null
     and exists (
       select 1 from public.trips t
        where t.id = v_order.trip_id
          and t.archived_at is not null
     ) then
    raise exception 'Pesanan dari trip yang sudah diarsipkan tidak bisa diubah.'
      using errcode = '22023', hint = 'TRIP_ARCHIVED';
  end if;

  select * into v_receipt
    from public.order_purchase_receipts r
   where r.id = p_receipt_id
     and r.order_id = p_order_id;

  if not found then
    raise exception 'Bukti belanja tidak ditemukan pada pesanan ini.'
      using errcode = 'P0002', hint = 'RECEIPT_NOT_FOUND';
  end if;

  v_url := btrim(coalesce(p_signed_url, ''));
  if length(v_url) < 8 or length(v_url) > 4096 or v_url !~ '^https://' then
    raise exception 'Link bukti tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  if p_signed_url_expires_at is null or p_signed_url_expires_at <= now() then
    raise exception 'Masa berlaku link bukti tidak valid.'
      using errcode = '22023', hint = 'VALIDATION_ERROR';
  end if;

  v_before := jsonb_build_object(
    'signed_url', v_receipt.signed_url,
    'signed_url_expires_at', v_receipt.signed_url_expires_at
  );

  update public.order_purchase_receipts
     set signed_url = v_url,
         signed_url_expires_at = p_signed_url_expires_at,
         updated_at = now()
   where id = p_receipt_id;

  v_after := jsonb_build_object(
    'signed_url', v_url,
    'signed_url_expires_at', p_signed_url_expires_at
  );

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (p_order_id, v_actor, 'PURCHASE_RECEIPT', v_before, v_after);

  return jsonb_build_object(
    'changed', true,
    'receipt', jsonb_build_object(
      'id', v_receipt.id,
      'object_path', v_receipt.object_path,
      'mime_type', v_receipt.mime_type,
      'byte_size', v_receipt.byte_size,
      'signed_url', v_url,
      'signed_url_expires_at', p_signed_url_expires_at
    )
  );
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_refresh_order_purchase_receipt failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal memperbarui link bukti belanja. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_refresh_order_purchase_receipt(uuid, uuid, text, timestamptz) is
  'Re-signs one purchase receipt''s buyer URL without touching the object or metadata. Admins only.';

revoke all on function public.admin_refresh_order_purchase_receipt(uuid, uuid, text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_refresh_order_purchase_receipt(uuid, uuid, text, timestamptz)
  to authenticated;

create or replace function public.admin_clear_order_purchase_receipt(
  p_order_id   uuid,
  p_receipt_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor   uuid := public.assert_admin();
  v_order   public.orders;
  v_receipt public.order_purchase_receipts;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
     for update;

  if not found then
    raise exception 'Pesanan tidak ditemukan.'
      using errcode = 'P0002', hint = 'ORDER_NOT_FOUND';
  end if;

  if v_order.trip_id is not null
     and exists (
       select 1 from public.trips t
        where t.id = v_order.trip_id
          and t.archived_at is not null
     ) then
    raise exception 'Pesanan dari trip yang sudah diarsipkan tidak bisa diubah.'
      using errcode = '22023', hint = 'TRIP_ARCHIVED';
  end if;

  select * into v_receipt
    from public.order_purchase_receipts r
   where r.id = p_receipt_id
     and r.order_id = p_order_id;

  if not found then
    return jsonb_build_object('changed', false, 'object_path', null);
  end if;

  delete from public.order_purchase_receipts where id = p_receipt_id;

  insert into public.order_edits (order_id, actor, kind, before, after)
  values (
    p_order_id,
    v_actor,
    'PURCHASE_RECEIPT',
    jsonb_build_object(
      'receipt', jsonb_build_object(
        'object_path', v_receipt.object_path,
        'mime_type', v_receipt.mime_type,
        'byte_size', v_receipt.byte_size
      )
    ),
    jsonb_build_object('receipt', null)
  );

  return jsonb_build_object('changed', true, 'object_path', v_receipt.object_path);
exception
  when others then
    if sqlstate in ('22023', 'P0002', '42501') then
      raise;
    end if;
    raise warning 'admin_clear_order_purchase_receipt failed [%]: %', sqlstate, sqlerrm;
    raise exception 'Gagal menghapus bukti belanja. Silakan coba lagi.'
      using errcode = 'P0001', hint = 'INTERNAL_ERROR';
end;
$fn$;

comment on function public.admin_clear_order_purchase_receipt(uuid, uuid) is
  'Removes one purchase receipt metadata row, returning the object path for Storage cleanup. Admins only.';

revoke all on function public.admin_clear_order_purchase_receipt(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_clear_order_purchase_receipt(uuid, uuid) to authenticated;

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

  select * into v_active_trip from public.trips t where t.is_active limit 1;
  if p_trip_id is not null then
    select * into v_scope_trip from public.trips t where t.id = p_trip_id;
  end if;

  -- A scoped old trip must read in its own zone. For "all trips" the top line
  -- uses the active trip; each aging/event row carries its own snapshot.
  v_tz := public.safe_timezone(coalesce(
    v_scope_trip.timezone,
    v_active_trip.timezone,
    (select ts.admin_timezone from public.trip_settings ts where ts.id = 1)
  ));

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
                 'trip_timezone', t.trip_timezone,
                 'age_minutes', floor(extract(epoch from (v_now - t.created_at)) / 60)::int,
                 'dp_amount', t.dp_amount
               ) order by t.created_at
             ), '[]'::jsonb) as rows
      from (
        select o.order_code, o.created_at, o.trip_timezone, o.dp_amount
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
                 'trip_timezone', t.trip_timezone,
                 'from_status', t.from_status,
                 'to_status', t.to_status,
                 'actor', t.actor,
                 'created_at', t.created_at
               ) order by t.created_at desc, t.id desc
             ), '[]'::jsonb) as rows
      from (
        select e.id, e.from_status, e.to_status, e.actor, e.created_at,
               o.order_code, o.trip_city, o.trip_timezone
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
      'timezone', v_tz,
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
        'timezone', v_active_trip.timezone,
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


commit;

-- ============================================================================
--  Optional post-run checks (run manually):
--
--    select * from public.trip_settings;
--    select id, name, category, price, quota_available from public.products;
--    select tablename, rowsecurity from pg_tables where schemaname = 'public';
--
--    -- as anon this must fail with "permission denied for table orders":
--    begin;
--    set local role anon;
--    select count(*) from public.orders;
--    rollback;
--
--    -- as anon this must also fail: direct writes are closed (v0.5.0)
--    begin;
--    set local role anon;
--    insert into public.orders (order_code, customer_name, customer_wa,
--      shipping_address, courier, total_amount, dp_amount, remaining_amount)
--    values ('FAKE-0001', 'Palsu', '6281234567890', 'Alamat palsu panjang', 'JNE', 1, 0, 1);
--    rollback;
--
--    -- status history for one order
--    select e.created_at, e.from_status, e.to_status, e.actor
--      from public.order_events e
--     where e.order_id = '<uuid>'
--     order by e.created_at;
--
--    -- expiry sweep: how old is the oldest unpaid order, and what is due?
--    select count(*) filter (where created_at < now() - make_interval(mins => 120)) as due,
--           count(*) as unpaid
--      from public.orders where status = 'PENDING_DP';
--
--    -- run the sweep by hand (idempotent, bounded):
--    select public.release_expired_orders();
-- ============================================================================
