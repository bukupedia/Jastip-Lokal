-- ============================================================================
--  0.29.0 — manual courier options ("Tanpa kurir")
--
--  Two options for buyers who do not need an expedition:
--
--    Tanpa kurir (Ambil sendiri)    — self-pickup at an agreed location
--    Tanpa kurir (Diantar langsung) — the admin delivers in person
--
--  They are ordinary rows in public.couriers, so the checkout menu, the admin
--  Kurir tab, the order filter and the message templates need no new column.
--  The names are 29 and 33 characters, inside couriers_name_len_chk (1–40) and
--  submit_jastip_order()'s 2–60 check.
--
--  `apply_order_status()` still refuses SHIPPED without a tracking number or
--  URL. The panel pre-fills "Ambil sendiri" / "Diantar langsung" in the resi
--  field for these orders, so the guard passes without inventing a fake resi.
--
--  The buyer-facing rules are appended to trip_settings.terms_text only when
--  the text is non-blank and does not already mention the pickup option. A
--  blank terms_text is the admin's "no terms" choice and is never resurrected.
--
--  Safe to re-run. Requires 0.15.0 (couriers) and 0.17.0 (terms_text).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Courier rows. The ten-courier trigger is respected row by row, so a full
--    list skips the new options with a notice instead of aborting the migration.
-- ----------------------------------------------------------------------------
do $manual_couriers$
declare
  v_name  text;
  v_count integer;
begin
  if to_regclass('public.couriers') is null then
    raise notice '0.29.0: public.couriers is missing; run 0.15.0 first.';
    return;
  end if;

  foreach v_name in array array[
    'Tanpa kurir (Ambil sendiri)',
    'Tanpa kurir (Diantar langsung)'
  ] loop
    if exists (select 1 from public.couriers where name = v_name) then
      continue;
    end if;

    select count(*) into v_count from public.couriers;
    if v_count >= 10 then
      raise notice '0.29.0: courier limit reached; skipped %', v_name;
      continue;
    end if;

    insert into public.couriers (name) values (v_name);
  end loop;
end
$manual_couriers$;

-- ----------------------------------------------------------------------------
-- 2. Buyer-facing terms. Appended only to existing, non-blank text; the marker
--    keeps a re-run from duplicating the section.
-- ----------------------------------------------------------------------------
do $manual_terms$
declare
  v_text  text;
  v_block text := $terms$

6. Kurir tanpa kurir
- Tanpa kurir (Ambil sendiri): pesanan diambil langsung di lokasi yang disepakati dengan admin. Tidak ada ongkos kirim.
- Tanpa kurir (Diantar langsung): admin mengantar pesanan langsung ke alamat yang sudah dikenal. Ongkos kirim, jika ada, disepakati lewat WhatsApp.
- Pilih opsi ini hanya jika kamu sudah berkoordinasi dengan admin. Status "Dikirim" untuk opsi ini berarti pesanan siap diambil atau sedang diantar, bukan pengiriman lewat ekspedisi.$terms$;
begin
  select terms_text into v_text from public.trip_settings where id = 1;

  if v_text is null or btrim(v_text) = '' then
    raise notice '0.29.0: terms_text is blank; left alone.';
    return;
  end if;

  if position('Tanpa kurir (Ambil sendiri)' in v_text) > 0 then
    return;
  end if;

  if length(btrim(v_text)) + length(v_block) > 5000 then
    raise notice '0.29.0: terms_text would exceed 5000 characters; left alone.';
    return;
  end if;

  update public.trip_settings
     set terms_text = rtrim(v_text) || v_block
   where id = 1;
end
$manual_terms$;
