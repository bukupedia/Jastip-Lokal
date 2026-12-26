-- ============================================================================
-- 0.40.0 — retire the deprecated {{akun_bank}} template tokens
--
-- 0.39.0 kept `{{akun_bank}}`, `{{akun_bank_1}}` and `{{akun_bank_2}}` as
-- aliases of the order's `payment_channel` snapshot so overrides saved before
-- payment channels kept rendering. 0.40.0 drops them: `metode_pembayaran`,
-- `instruksi_pembayaran` and `qris_url` are the only destination tokens.
--
-- An override that still names an old token would print it literally, because
-- renderMessageTemplate() leaves an unknown token visible on purpose. This
-- delta rewrites the stored bodies instead:
--
--   {{akun_bank}} / {{akun_bank_1}}  -> {{metode_pembayaran}}
--   {{akun_bank_2}}                  -> removed (it was always empty)
--
-- Only `trip_settings.message_templates` (the saved overrides) changes; the
-- defaults live in js/config.js. Values that are not strings are left alone,
-- spacing inside the braces is tolerated (`{{ akun_bank }}` matched too), and
-- a row with nothing to rewrite is not updated at all.
--
-- Safe to re-run: a second run finds no old token and reports a no-op.
-- ============================================================================

do $fn$
declare
  v_templates jsonb;
  v_fixed     jsonb;
  v_changed   boolean := false;
  rec         record;
  v_body      text;
  v_rewritten text;
begin
  if to_regclass('public.trip_settings') is null then
    raise notice '0.40.0: no trip_settings table — nothing to rewrite';
    return;
  end if;

  select message_templates into v_templates
  from public.trip_settings
  where id = 1;

  if v_templates is null or jsonb_typeof(v_templates) <> 'object' then
    raise notice '0.40.0: no message template overrides — nothing to rewrite';
    return;
  end if;

  v_fixed := v_templates;

  for rec in select key, value from jsonb_each(v_templates) loop
    if jsonb_typeof(rec.value) <> 'string' then
      continue;
    end if;

    v_body := rec.value #>> '{}';
    v_rewritten := regexp_replace(v_body, '\{\{\s*akun_bank_2\s*\}\}', '', 'gi');
    v_rewritten := regexp_replace(v_rewritten, '\{\{\s*akun_bank_?1?\s*\}\}', '{{metode_pembayaran}}', 'gi');

    if v_rewritten is distinct from v_body then
      v_fixed := jsonb_set(v_fixed, array[rec.key], to_jsonb(v_rewritten), false);
      v_changed := true;
      raise notice '0.40.0: rewrote akun_bank tokens in template "%"', rec.key;
    end if;
  end loop;

  if not v_changed then
    raise notice '0.40.0: message templates already use metode_pembayaran';
    return;
  end if;

  update public.trip_settings
  set message_templates = v_fixed
  where id = 1;

  raise notice '0.40.0: message template overrides rewritten';
end
$fn$;
