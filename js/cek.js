/* ============================================================================
 * js/cek.js — customer order lookup ("Cek pesanan")
 * Loaded after js/config.js. Exposes globals: LookupApi, LookupUI, LookupApp.
 *
 * Modules:
 *   1. LookupApi — the only place that talks to Supabase
 *   2. LookupUI  — rendering only, never fetches
 *   3. LookupApp — validation, event wiring, URL prefill
 *
 * Security notes:
 *   - Only the anon key is used. The one RPC is the SECURITY DEFINER
 *     lookup_order(code, wa): it returns status, amounts, item names and the
 *     admin contact — never the customer's name, address or phone.
 *   - The only table read is trip_settings.footer_tagline, which is public by
 *     design (RLS: anyone may read row 1). It feeds the footer and nothing else.
 *   - Both factors are required by the RPC, so a leaked code alone reveals
 *     nothing.
 *   - Every value from the database is written with textContent. No innerHTML.
 * ==========================================================================*/

'use strict';

const LookupApi = (() => {
  let client = null;

  const getClient = () => {
    if (client) return client;
    if (typeof supabase === 'undefined' || typeof supabase.createClient !== 'function') {
      throw new Error('Pustaka Supabase gagal dimuat. Periksa koneksi internet lalu muat ulang halaman.');
    }
    client = supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    return client;
  };

  /**
   * @param {string} code order code, already trimmed
   * @param {string} wa   raw WhatsApp number; the RPC normalises it
   * @returns {Promise<object|null>}
   */
  const lookup = async (code, wa) => {
    const { data, error } = await getClient().rpc('lookup_order', { p_code: code, p_wa: wa });
    if (error) throw error;
    return data ?? null;
  };

  /**
   * The footer line the admin edits. Public by design, and never fatal: a
   * database without the 0.13.0 column, or a flaky network, just leaves the
   * footer hidden.
   * @returns {Promise<string|null>}
   */
  const fetchFooterTagline = async () => {
    try {
      const { data, error } = await getClient()
        .from('trip_settings')
        .select('footer_tagline')
        .eq('id', CONFIG.TRIP_SETTINGS_ID)
        .maybeSingle();
      if (error) throw error;
      return data?.footer_tagline ?? null;
    } catch (error) {
      console.warn('[Lookup] footer tagline unavailable', error);
      return null;
    }
  };

  return { lookup, fetchFooterTagline };
})();

const LookupUI = (() => {
  const els = {};

  /** Status -> badge tone. Unknown statuses fall back to the in-progress look. */
  const STATUS_TONE = Object.freeze({
    PENDING_DP: 'pending',
    DP_PAID: 'active',
    PURCHASED: 'active',
    DISIAPKAN: 'active',
    SHIPPED: 'active',
    COMPLETED: 'done',
    CANCELLED: 'cancelled',
  });

  /** Must match ORDER_STATUS_FLOW in js/config.js, minus the cancellation branch. */
  const STEP_FLOW = Object.freeze(['PENDING_DP', 'DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED']);

  const cacheElements = () => {
    const ids = [
      'lookup-form', 'lookup-code', 'lookup-wa', 'lookup-code-error', 'lookup-wa-error',
      'lookup-submit', 'lookup-spinner', 'lookup-label', 'lookup-error',
      'lookup-result', 'result-code', 'result-badge', 'result-hint', 'result-steps',
      'result-total', 'result-paid', 'result-paid-label', 'result-remaining',
      'result-remaining-row',
      'result-items', 'result-meta', 'result-wa', 'lookup-again',
      'result-tracking', 'result-tracking-number', 'result-tracking-link',
    ];
    ids.forEach((id) => {
      const key = id.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      els[key] = document.getElementById(id);
    });
    els.tplItem = document.getElementById('tpl-item');
  };

  const setBusy = (busy) => {
    if (els.lookupSubmit) els.lookupSubmit.disabled = busy;
    if (els.lookupCode) els.lookupCode.disabled = busy;
    if (els.lookupWa) els.lookupWa.disabled = busy;
    els.lookupSpinner?.classList.toggle('hidden', !busy);
    if (els.lookupLabel) els.lookupLabel.textContent = busy ? 'Memeriksa…' : 'Cek pesanan';
  };

  /** Disables the form without claiming a lookup is running. */
  const setDisabled = (disabled) => {
    [els.lookupSubmit, els.lookupCode, els.lookupWa].forEach((node) => {
      if (node) node.disabled = disabled;
    });
  };

  const clearError = () => {
    els.lookupError?.classList.add('hidden');
    if (els.lookupError) els.lookupError.textContent = '';
  };

  const showError = (message) => {
    if (!els.lookupError) return;
    els.lookupError.textContent = String(message ?? '');
    els.lookupError.classList.remove('hidden');
  };

  const setFieldError = (field, message) => {
    const input = field === 'code' ? els.lookupCode : els.lookupWa;
    const slot = field === 'code' ? els.lookupCodeError : els.lookupWaError;
    if (!input || !slot) return;
    const hasError = Boolean(message);
    input.setAttribute('aria-invalid', hasError ? 'true' : 'false');
    slot.textContent = hasError ? String(message) : '';
    slot.classList.toggle('hidden', !hasError);
  };

  const clearFieldErrors = () => {
    setFieldError('code', '');
    setFieldError('wa', '');
  };

  const renderSteps = (status) => {
    if (!els.resultSteps) return;
    const cancelled = status === 'CANCELLED';
    els.resultSteps.classList.toggle('hidden', cancelled);
    if (cancelled) return;

    const current = STEP_FLOW.indexOf(status);
    [...els.resultSteps.querySelectorAll('[data-step]')].forEach((node, index) => {
      let state = 'todo';
      if (current >= 0 && index < current) state = 'done';
      else if (current >= 0 && index === current) state = 'current';
      node.dataset.state = state;
    });
  };

  /**
   * Tracking only appears once the parcel exists, and never on a cancelled
   * order: there is no parcel to follow, so the card would only confuse the
   * buyer. The link is re-validated here as well as on write — a stored
   * `javascript:` URL must never become an href, and this page trusts nothing
   * it renders. A hidden card also drops its href, so a lookup that follows a
   * shipped order cannot leave a stale link behind.
   */
  const renderTracking = (order) => {
    if (!els.resultTracking) return;
    const cancelled = String(order?.status ?? '') === 'CANCELLED';
    const resi = String(order?.tracking_number ?? '').trim();
    const url = isValidTrackingUrl(order?.tracking_url) ? String(order?.tracking_url ?? '').trim() : '';
    const show = !cancelled && Boolean(resi || url);

    els.resultTracking.classList.toggle('hidden', !show);
    if (els.resultTrackingLink) {
      els.resultTrackingLink.classList.toggle('hidden', !show || !url);
      if (show && url) els.resultTrackingLink.href = url;
      else els.resultTrackingLink.removeAttribute('href');
    }
    if (!show) return;

    if (els.resultTrackingNumber) els.resultTrackingNumber.textContent = resi || '—';
  };

  const renderItems = (items) => {
    if (!els.resultItems || !els.tplItem) return;
    els.resultItems.replaceChildren();
    const list = Array.isArray(items) ? items : [];

    if (list.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'py-2 text-xs text-slate-500';
      empty.textContent = 'Tidak ada rincian barang.';
      els.resultItems.append(empty);
      return;
    }

    list.forEach((item) => {
      const row = els.tplItem.content.firstElementChild.cloneNode(true);
      row.querySelector('[data-name]').textContent = String(item?.name ?? 'Produk');
      row.querySelector('[data-qty]').textContent = `${Math.max(0, Math.trunc(Number(item?.quantity) || 0))} pcs`;
      els.resultItems.append(row);
    });
  };

  const renderResult = (order) => {
    const status = String(order?.status ?? '');
    const scheme = order?.payment_scheme === PAYMENT.FULL ? PAYMENT.FULL : PAYMENT.DP;
    const code = String(order?.order_code ?? '');

    if (els.resultCode) els.resultCode.textContent = code || '—';
    if (els.resultBadge) {
      els.resultBadge.textContent = statusLabel(status, scheme);
      els.resultBadge.dataset.tone = STATUS_TONE[status] ?? 'active';
    }
    if (els.resultHint) els.resultHint.textContent = statusHint(status, scheme);

    renderSteps(status);

    if (els.resultTotal) els.resultTotal.textContent = formatRupiah(order?.total_amount);
    if (els.resultPaid) els.resultPaid.textContent = formatRupiah(order?.dp_amount);
    if (els.resultPaidLabel) {
      // dp_amount is the amount due at checkout, not proof it was paid. Only
      // call it "Dibayar" once the order has moved past the first payment.
      if (status === 'PENDING_DP') {
        els.resultPaidLabel.textContent = scheme === PAYMENT.FULL ? 'Tagihan penuh' : 'Tagihan DP';
      } else if (status === 'CANCELLED') {
        els.resultPaidLabel.textContent = scheme === PAYMENT.FULL ? 'Nilai pembayaran' : 'Nilai DP';
      } else {
        els.resultPaidLabel.textContent = scheme === PAYMENT.FULL ? 'Dibayar (lunas)' : 'Dibayar (DP)';
      }
    }
    // A cancelled order owes nothing, and a settled one has nothing left to
    // pay: showing "Sisa Rp 19.000" next to a Dibatalkan badge reads as a bill.
    const owes = hasOutstandingBalance(order);
    if (els.resultRemaining) els.resultRemaining.textContent = formatRupiah(order?.remaining_amount);
    els.resultRemainingRow?.classList.toggle('hidden', !owes);

    renderTracking(order);
    renderItems(order?.items);

    if (els.resultMeta) {
      const courier = String(order?.courier ?? '—');
      els.resultMeta.textContent =
        `Dipesan ${formatDateTimeId(order?.created_at)} · Diperbarui ${formatDateTimeId(order?.updated_at)} · Kurir ${courier}`;
    }

    const digits = normalizePhoneId(order?.admin_whatsapp);
    const canContact = isValidWaNumber(order?.admin_whatsapp);
    if (els.resultWa) {
      // A class, not the attribute: `.btn-wa` sets display, which would beat
      // the attribute's UA rule.
      els.resultWa.classList.toggle('hidden', !canContact);
      if (canContact) {
        const message = `Halo admin, saya mau menanyakan pesanan ${code}.`;
        els.resultWa.href = `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
      } else {
        els.resultWa.removeAttribute('href');
      }
    }

    els.lookupResult?.classList.remove('hidden');
    els.lookupResult?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    els.lookupResult?.focus({ preventScroll: true });
  };

  const hideResult = () => els.lookupResult?.classList.add('hidden');

  return {
    els,
    cacheElements,
    setBusy,
    setDisabled,
    clearError,
    showError,
    setFieldError,
    clearFieldErrors,
    renderResult,
    hideResult,
  };
})();

const LookupApp = (() => {
  const MAX_CODE_LENGTH = 40;
  let isSubmitting = false;

  const NOT_FOUND = 'Pesanan tidak ditemukan. Periksa kembali kode dan nomor WhatsApp-nya.';

  /** Server errors arrive with a stable code; the copy stays ours. */
  const messageFor = (error) => {
    const code = String(error?.code ?? '');
    // lookup_order() returns null on a miss; a project that has not re-run the
    // 0.10.0 delta yet still raises this, so keep answering it.
    if (code === 'P0006') return NOT_FOUND;
    if (code === '22023') return 'Kode atau nomor WhatsApp belum valid. Periksa lagi ya.';
    if (code === '42883' || code === 'PGRST202') {
      return 'Layanan cek pesanan belum aktif. Hubungi admin lewat WhatsApp dulu ya.';
    }
    return 'Gagal memeriksa pesanan. Periksa koneksi internet lalu coba lagi.';
  };

  const readCode = () => String(LookupUI.els.lookupCode?.value ?? '').trim().toUpperCase();

  const validate = () => {
    LookupUI.clearFieldErrors();
    let valid = true;

    const code = readCode();
    if (code.length < 6) {
      LookupUI.setFieldError('code', 'Kode pesanan minimal 6 karakter.');
      valid = false;
    }

    const wa = String(LookupUI.els.lookupWa?.value ?? '').trim();
    if (!isValidWaNumber(wa)) {
      LookupUI.setFieldError('wa', 'Nomor WhatsApp belum valid. Contoh: 08123456789.');
      valid = false;
    }

    return valid;
  };

  const rememberInUrl = (code) => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('kode', code);
      window.history.replaceState(null, '', url);
    } catch {
      // file:// or a sandboxed frame: the lookup still works, the URL is cosmetic.
    }
  };

  const submit = async (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    LookupUI.clearError();
    LookupUI.hideResult();
    if (!validate()) return;

    const code = readCode();
    const wa = String(LookupUI.els.lookupWa?.value ?? '').trim();

    isSubmitting = true;
    LookupUI.setBusy(true);
    try {
      const order = await LookupApi.lookup(code, wa);
      if (!order) {
        LookupUI.showError(NOT_FOUND);
        return;
      }
      // The RPC carries the trip's display zone. Set it before the first date is
      // formatted; an old function without the key falls back to WIB.
      setDisplayTimezone(order?.admin_timezone);
      LookupUI.renderResult(order);
      rememberInUrl(String(order.order_code ?? code));
    } catch (error) {
      LookupUI.showError(messageFor(error));
    } finally {
      isSubmitting = false;
      LookupUI.setBusy(false);
    }
  };

  /** ?kode=JL… comes from the WhatsApp message the admin sends. */
  const prefill = () => {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('kode') ?? params.get('code') ?? '';
    const clean = String(raw).replace(/[^A-Za-z0-9-]/g, '').slice(0, MAX_CODE_LENGTH).toUpperCase();

    if (clean.length >= 6 && LookupUI.els.lookupCode) {
      LookupUI.els.lookupCode.value = clean;
      LookupUI.els.lookupWa?.focus();
      return;
    }
    LookupUI.els.lookupCode?.focus();
  };

  const bind = () => {
    const { els } = LookupUI;
    els.lookupForm?.addEventListener('submit', submit);

    els.lookupCode?.addEventListener('input', () => {
      const input = els.lookupCode;
      const upper = input.value.toUpperCase();
      if (input.value !== upper) input.value = upper;
      LookupUI.setFieldError('code', '');
      LookupUI.clearError();
    });

    els.lookupWa?.addEventListener('input', () => {
      LookupUI.setFieldError('wa', '');
      LookupUI.clearError();
    });

    els.lookupAgain?.addEventListener('click', () => {
      LookupUI.hideResult();
      LookupUI.clearError();
      if (els.lookupCode) els.lookupCode.value = '';
      if (els.lookupWa) els.lookupWa.value = '';
      els.lookupCode?.focus();
    });
  };

  const init = () => {
    LookupUI.cacheElements();

    if (!isConfigReady()) {
      LookupUI.showError('Konfigurasi situs belum lengkap, jadi cek pesanan belum bisa dipakai.');
      LookupUI.setDisabled(true);
      return;
    }

    bind();
    prefill();
    LookupApi.fetchFooterTagline().then(renderFooterTagline);
  };

  return { init };
})();

LookupApp.init();
