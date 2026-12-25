-- 0.33.0 — terms cover settlement, additional fees, unboxing and privacy.
--
-- The default in schema.sql only seeds a fresh project. This delta updates the
-- live singleton, but only while terms_text still carries the old default, so
-- an admin's edited terms are never overwritten. A blank terms_text is the
-- admin's "no terms" choice and is never resurrected. Safe to re-run.
--
-- Apply after 0.29.0: the manual-courier section is part of the old default.

do $migration$
declare
  v_old_full text := $old_full$Syarat & Ketentuan Jastip Lokal

Dengan menekan "Buat Pesanan", kamu menyatakan sudah membaca dan menyetujui aturan main berikut.

1. Pembayaran
- DP: bayar 50% saat pesanan dibuat. Sisa pelunasan dibayar setelah barang tiba atau saat admin meminta konfirmasi.
- Full Payment: bayar 100% saat pesanan dibuat, tidak ada sisa pembayaran.
- Pesanan yang belum dibayar sampai batas waktu yang tertera akan dibatalkan otomatis dan stoknya dilepas.

2. Stok, event, dan harga
- Jastip bergantung pada ketersediaan barang di kota, toko, event, atau lokasi tujuan.
- Jika barang habis, varian berubah, atau harga naik, admin akan menghubungi kamu. Kamu bisa menyetujui penyesuaian, mengganti barang, atau membatalkan pesanan sesuai kesepakatan.
- Harga yang tampil adalah perkiraan sampai admin membeli barang. Selisih harga akan dikonfirmasi sebelum dibayar.

3. Pembatalan dan pengembalian dana
- Pembatalan sebelum barang dibeli: dana dikembalikan sesuai kesepakatan, dikurangi biaya yang sudah timbul (misalnya biaya transfer).
- Setelah barang dibeli: pembatalan hanya bisa jika memungkinkan; barang yang sudah dibeli tidak selalu bisa dikembalikan.
- Pembatalan oleh admin karena barang tidak tersedia atau event batal: dana dikembalikan penuh.

4. Pengiriman
- Barang dikirim lewat kurir yang kamu pilih. Nomor resi dibagikan setelah paket dikirim.
- Keterlambatan, kehilangan, atau kerusakan selama pengiriman mengikuti ketentuan kurir. Admin akan membantu proses klaim.
- Periksa paket saat diterima dan laporkan masalah maksimal 1x24 jam setelah paket diterima.

5. Lain-lain
- Ketentuan ini dapat diperbarui admin. Versi yang berlaku adalah yang tampil saat kamu checkout.
- Dengan menyetujui ketentuan ini, kamu setuju dihubungi admin lewat WhatsApp untuk konfirmasi pesanan.

6. Kurir tanpa kurir
- Tanpa kurir (Ambil sendiri): pesanan diambil langsung di lokasi yang disepakati dengan admin. Tidak ada ongkos kirim.
- Tanpa kurir (Diantar langsung): admin mengantar pesanan langsung ke alamat yang sudah dikenal. Ongkos kirim, jika ada, disepakati lewat WhatsApp.
- Pilih opsi ini hanya jika kamu sudah berkoordinasi dengan admin. Status "Dikirim" untuk opsi ini berarti pesanan siap diambil atau sedang diantar, bukan pengiriman lewat ekspedisi.$old_full$;
  v_old_base text := $old_base$Syarat & Ketentuan Jastip Lokal

Dengan menekan "Buat Pesanan", kamu menyatakan sudah membaca dan menyetujui aturan main berikut.

1. Pembayaran
- DP: bayar 50% saat pesanan dibuat. Sisa pelunasan dibayar setelah barang tiba atau saat admin meminta konfirmasi.
- Full Payment: bayar 100% saat pesanan dibuat, tidak ada sisa pembayaran.
- Pesanan yang belum dibayar sampai batas waktu yang tertera akan dibatalkan otomatis dan stoknya dilepas.

2. Stok, event, dan harga
- Jastip bergantung pada ketersediaan barang di kota, toko, event, atau lokasi tujuan.
- Jika barang habis, varian berubah, atau harga naik, admin akan menghubungi kamu. Kamu bisa menyetujui penyesuaian, mengganti barang, atau membatalkan pesanan sesuai kesepakatan.
- Harga yang tampil adalah perkiraan sampai admin membeli barang. Selisih harga akan dikonfirmasi sebelum dibayar.

3. Pembatalan dan pengembalian dana
- Pembatalan sebelum barang dibeli: dana dikembalikan sesuai kesepakatan, dikurangi biaya yang sudah timbul (misalnya biaya transfer).
- Setelah barang dibeli: pembatalan hanya bisa jika memungkinkan; barang yang sudah dibeli tidak selalu bisa dikembalikan.
- Pembatalan oleh admin karena barang tidak tersedia atau event batal: dana dikembalikan penuh.

4. Pengiriman
- Barang dikirim lewat kurir yang kamu pilih. Nomor resi dibagikan setelah paket dikirim.
- Keterlambatan, kehilangan, atau kerusakan selama pengiriman mengikuti ketentuan kurir. Admin akan membantu proses klaim.
- Periksa paket saat diterima dan laporkan masalah maksimal 1x24 jam setelah paket diterima.

5. Lain-lain
- Ketentuan ini dapat diperbarui admin. Versi yang berlaku adalah yang tampil saat kamu checkout.
- Dengan menyetujui ketentuan ini, kamu setuju dihubungi admin lewat WhatsApp untuk konfirmasi pesanan.$old_base$;
  v_new text := $new$Syarat & Ketentuan Jastip Lokal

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
- Dengan menyetujui ketentuan ini, kamu setuju dihubungi admin lewat WhatsApp untuk konfirmasi pesanan.$new$;
  v_current text;
  v_norm_current text;
begin
  select terms_text into v_current
    from public.trip_settings
   where id = 1;

  if not found then
    raise notice '0.33.0: no trip_settings row; nothing to update.';
  elsif v_current is null or btrim(v_current) = '' then
    raise notice '0.33.0: terms_text is blank (admin choice); left alone.';
  else
    v_norm_current := regexp_replace(btrim(v_current), '[[:space:]]+', ' ', 'g');

    if v_norm_current = regexp_replace(btrim(v_new), '[[:space:]]+', ' ', 'g') then
      raise notice '0.33.0: terms_text is already up to date.';
    elsif v_norm_current = regexp_replace(btrim(v_old_full), '[[:space:]]+', ' ', 'g')
       or v_norm_current = regexp_replace(btrim(v_old_base), '[[:space:]]+', ' ', 'g') then
      update public.trip_settings
         set terms_text = v_new
       where id = 1;
      raise notice '0.33.0: terms_text replaced with the settlement-aware default.';
    else
      raise notice '0.33.0: terms_text was customized; left alone.';
    end if;
  end if;
end
$migration$;
