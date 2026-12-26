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
 *     lookup_order(code, wa): it returns status, amounts, item names and prices,
 *     additional fees and the admin contact — never the customer's name,
 *     address or phone.
 *   - The only table read is trip_settings (footer_tagline and branding),
 *     which is public by design (RLS: anyone may read row 1). It feeds the
 *     footer and the site branding, and nothing else.
 *   - Both factors are required by the RPC, so a leaked code alone reveals
 *     nothing.
 *   - lookup_order() is rate-limited server-side (0.36.0). A PT429 /
 *     RATE_LIMITED answer becomes an accessible countdown; the page never
 *     retries in a loop or shortens the server's window.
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

  /**
   * The public branding bundle (site name, theme, header, footer). Same row as
   * the tagline, so an older database without the column just yields null and
   * the page keeps its built-in defaults.
   * @returns {Promise<object|null>}
   */
  const fetchBranding = async () => {
    try {
      const { data, error } = await getClient()
        .from('trip_settings')
        .select('branding')
        .eq('id', CONFIG.TRIP_SETTINGS_ID)
        .maybeSingle();
      if (error) throw error;
      return data?.branding ?? null;
    } catch (error) {
      console.warn('[Lookup] branding unavailable', error);
      return null;
    }
  };

  return { lookup, fetchFooterTagline, fetchBranding };
})();

const LookupUI = (() => {
  const els = {};
  let invoice = null;
  let lastOrder = null;
  let busy = false;
  let configDisabled = false;
  let rateLimitUntil = 0;
  let rateLimitTimer = null;
  let rateLimitExpiryTimer = null;
  // The lookup payload carries no branding (it is trip config, not order data),
  // so the page reads it separately and keeps the normalised bundle here for
  // the invoice heading and footer note.
  let branding = normalizeBranding(null);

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
      'lookup-rate', 'lookup-rate-text', 'lookup-rate-count', 'lookup-rate-sr',
      'lookup-result', 'result-code', 'result-badge', 'result-pay-badge', 'result-hint', 'result-steps',
      'result-total', 'result-paid', 'result-paid-label', 'result-remaining',
      'result-remaining-row', 'result-settled',
      'result-items', 'result-meta', 'result-wa', 'lookup-again',
      'result-tracking', 'result-tracking-number', 'result-tracking-link',
      'result-fees', 'result-fees-list', 'result-print', 'result-share',
      'result-purchases', 'result-purchases-list',
      'result-pay', 'result-pay-detail', 'result-pay-qr', 'result-pay-instructions',
      'result-pay-copy', 'result-pay-download',
      'result-action-note', 'invoice-print',
    ];
    ids.forEach((id) => {
      const key = id.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      els[key] = document.getElementById(id);
    });
    els.tplItem = document.getElementById('tpl-item');
    els.tplFee = document.getElementById('tpl-fee');
    els.tplPurchase = document.getElementById('tpl-purchase');
  };

  const isRateLimited = () => Date.now() < rateLimitUntil;

  const syncControls = () => {
    const locked = busy || configDisabled;
    const limited = isRateLimited();
    if (els.lookupSubmit) els.lookupSubmit.disabled = locked || limited;
    if (els.lookupCode) els.lookupCode.disabled = locked;
    if (els.lookupWa) els.lookupWa.disabled = locked;
    els.lookupSpinner?.classList.toggle('hidden', !busy);
    if (els.lookupLabel) {
      els.lookupLabel.textContent = busy ? 'Memeriksa…' : (limited ? 'Tunggu…' : 'Cek pesanan');
    }
  };

  const setBusy = (value) => {
    busy = Boolean(value);
    syncControls();
  };

  /** Disables the form without claiming a lookup is running. */
  const setDisabled = (value) => {
    configDisabled = Boolean(value);
    syncControls();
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
      const quantity = Math.max(0, Math.trunc(Number(item?.quantity) || 0));
      row.querySelector('[data-name]').textContent = String(item?.name ?? 'Produk');
      row.querySelector('[data-qty]').textContent = `${quantity} pcs`;

      // A pre-0.25 lookup payload has no unit prices. Show the detail line only
      // when the numbers exist; the totals above still come from the order.
      if (item?.price !== undefined) {
        const price = Math.max(0, Math.trunc(Number(item.price) || 0));
        const fee = Math.max(0, Math.trunc(Number(item.fee) || 0));
        const detail = row.querySelector('[data-detail]');
        detail.textContent = `${quantity} x ${formatRupiah(price + fee)} = ${formatRupiah(quantity * (price + fee))}`
          + (fee > 0 ? ` · jastip ${formatRupiah(fee)}/pcs` : '');
        detail.classList.remove('hidden');
      }
      els.resultItems.append(row);
    });
  };

  const renderFees = (fees) => {
    if (!els.resultFees || !els.resultFeesList) return;
    const list = Array.isArray(fees) ? fees : [];
    els.resultFees.classList.toggle('hidden', list.length === 0);
    if (list.length === 0 || !els.tplFee) {
      els.resultFeesList.replaceChildren();
      return;
    }
    const rows = list.map((fee) => {
      const row = els.tplFee.content.firstElementChild.cloneNode(true);
      row.querySelector('[data-fee-label]').textContent = String(fee?.label ?? 'Biaya tambahan');
      row.querySelector('[data-fee-amount]').textContent = formatRupiah(fee?.amount);

      const link = row.querySelector('[data-fee-receipt]');
      const expired = row.querySelector('[data-fee-receipt-expired]');
      const url = feeReceiptUrl(fee);
      if (link && url) {
        link.href = url;
        link.textContent = String(fee?.receipt?.mime_type ?? '') === 'application/pdf'
          ? 'Lihat bukti (PDF)'
          : 'Lihat bukti';
        link.classList.remove('hidden');
      } else if (expired && fee?.receipt?.expired === true) {
        expired.classList.remove('hidden');
      }
      return row;
    });
    els.resultFeesList.replaceChildren(...rows);
  };

  const renderPurchaseReceipts = (receipts) => {
    if (!els.resultPurchases || !els.resultPurchasesList) return;
    const list = Array.isArray(receipts) ? receipts : [];
    els.resultPurchases.classList.toggle('hidden', list.length === 0);
    if (list.length === 0 || !els.tplPurchase) {
      els.resultPurchasesList.replaceChildren();
      return;
    }
    const rows = list.map((receipt, index) => {
      const row = els.tplPurchase.content.firstElementChild.cloneNode(true);
      row.querySelector('[data-purchase-label]').textContent = `Bukti belanja ${index + 1}`;

      const link = row.querySelector('[data-purchase-link]');
      const expired = row.querySelector('[data-purchase-expired]');
      const url = feeReceiptUrl({ receipt });
      if (link && url) {
        link.href = url;
        link.textContent = String(receipt?.mime_type ?? '') === 'application/pdf'
          ? 'Lihat bukti (PDF)'
          : 'Lihat bukti';
        link.classList.remove('hidden');
      } else if (expired && receipt?.expired === true) {
        expired.classList.remove('hidden');
      }
      return row;
    });
    els.resultPurchasesList.replaceChildren(...rows);
  };

  const invoiceEl = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  };

  const invoiceRow = (label, value, strong = false) => {
    const row = invoiceEl('div', strong
      ? 'flex justify-between border-t border-slate-200 pt-1 font-bold text-slate-900'
      : 'flex justify-between text-slate-600');
    row.append(invoiceEl('span', '', label), invoiceEl('span', '', value));
    return row;
  };

  /**
   * The buyer's printable invoice. Built from the same invoiceSummary() model
   * as the admin panel, with createElement/textContent only.
   */
  const buildInvoiceSheet = (summary) => {
    const sheet = invoiceEl('article', 'mx-auto w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-5 text-slate-800');
    const header = invoiceEl('div', 'flex items-start justify-between gap-4 border-b border-slate-100 pb-3');
    const brand = invoiceEl('div');
    brand.append(
      invoiceEl('p', 'text-base font-extrabold tracking-tight text-slate-900', summary.siteName || 'Jastip Lokal'),
      invoiceEl('p', 'text-[11px] font-semibold uppercase tracking-[0.16em] text-brand-600', 'Invoice pesanan')
    );
    const meta = invoiceEl('div', 'text-right text-[11px] text-slate-500');
    meta.append(
      invoiceEl('p', 'font-mono text-xs font-bold text-slate-800', summary.code || '—'),
      invoiceEl('p', '', summary.createdAt ? formatDateTimeId(summary.createdAt) : '')
    );
    // The workflow status stays off the bill; a voided order still has to say so.
    if (summary.cancelled) {
      meta.append(invoiceEl(
        'p',
        'mt-1 inline-flex rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-rose-700 ring-1 ring-rose-200',
        'Dibatalkan'
      ));
    }
    header.append(brand, meta);
    sheet.append(header);

    const table = invoiceEl('table', 'mt-4 w-full border-collapse text-[11px]');
    const headRow = invoiceEl('tr', 'border-b border-slate-200 text-left text-slate-500');
    ['Produk', 'Qty', 'Harga', 'Jastip', 'Total'].forEach((heading) => {
      headRow.append(invoiceEl('th', 'py-1.5 pr-2 font-bold', heading));
    });
    const thead = invoiceEl('thead');
    thead.append(headRow);
    table.append(thead);
    const tbody = invoiceEl('tbody');
    summary.lines.forEach((line) => {
      const row = invoiceEl('tr', 'border-b border-slate-100 align-top');
      row.append(
        invoiceEl('td', 'py-1.5 pr-2 font-semibold text-slate-700', line.name),
        invoiceEl('td', 'py-1.5 pr-2', String(line.quantity)),
        invoiceEl('td', 'py-1.5 pr-2 text-right', summary.priced ? formatRupiah(line.price) : '—'),
        invoiceEl('td', 'py-1.5 pr-2 text-right', summary.priced ? formatRupiah(line.fee) : '—'),
        invoiceEl('td', 'py-1.5 text-right font-semibold', summary.priced ? formatRupiah(line.lineTotal) : '—')
      );
      tbody.append(row);
    });
    table.append(tbody);
    sheet.append(table);

    if (summary.feeLines.length > 0) {
      const fees = invoiceEl('div', 'mt-3 rounded-xl bg-amber-50 p-3 text-[11px]');
      fees.append(invoiceEl('p', 'font-bold text-amber-800', 'Biaya tambahan'));
      summary.feeLines.forEach((fee) => fees.append(invoiceRow(fee.label, formatRupiah(fee.amount))));
      sheet.append(fees);
    }

    const totals = invoiceEl('div', 'mt-3 space-y-1 text-[11px]');
    if (summary.priced) {
      totals.append(invoiceRow('Subtotal produk', formatRupiah(summary.itemsTotal)));
      totals.append(invoiceRow('Biaya jastip', formatRupiah(summary.jastipTotal)));
      totals.append(invoiceRow('Biaya tambahan', formatRupiah(summary.feesTotal)));
    }
    totals.append(invoiceRow('Total', formatRupiah(summary.total), true));
    totals.append(invoiceRow(`Skema: ${summary.schemeText}`, `${summary.paidLabel} ${formatRupiah(summary.paid)}`));
    if (summary.paymentChannelText) {
      totals.append(invoiceRow('Metode', summary.paymentChannelText));
    }
    if (summary.paymentChannelKind === PAYMENT_CHANNEL_KINDS.QRIS && summary.paymentChannel?.qrImageUrl) {
      totals.append(invoiceRow('Gambar QRIS', summary.paymentChannel.qrImageUrl));
    }
    if (summary.settled && summary.settledAt) {
      totals.append(invoiceRow('Lunas pada', formatDateTimeId(summary.settledAt)));
    }
    if (summary.showRemaining) totals.append(invoiceRow('Sisa', formatRupiah(summary.remaining)));
    sheet.append(totals);

    if (summary.invoiceNote) {
      sheet.append(invoiceEl(
        'p',
        'mt-4 whitespace-pre-line border-t border-slate-100 pt-2 text-[10px] leading-snug text-slate-500',
        summary.invoiceNote
      ));
    }
    return sheet;
  };

  const renderInvoiceSheet = (order) => {
    lastOrder = order ?? null;
    invoice = invoiceSummary(order, {
      items: Array.isArray(order?.items) ? order.items : [],
      fees: Array.isArray(order?.fees) ? order.fees : [],
      includeCustomer: false,
      branding,
    });
    els.invoicePrint?.replaceChildren(buildInvoiceSheet(invoice));
    return invoice;
  };

  /** The branding read can land after the first result; repaint the invoice then. */
  const setBranding = (value) => {
    branding = normalizeBranding(value);
    if (lastOrder) renderInvoiceSheet(lastOrder);
  };

  const currentInvoice = () => invoice;

  const setActionNote = (message) => {
    if (!els.resultActionNote) return;
    els.resultActionNote.textContent = String(message ?? '');
    els.resultActionNote.classList.toggle('hidden', !message);
  };

  /**
   * Where the buyer sends the money, with the same actions as checkout: copy a
   * bank line or an e-wallet number, download a QRIS image. The invoice prints
   * the same destination, but a URL on paper is not something anyone scans.
   */
  const renderPaymentChannel = (channel) => {
    const card = els.resultPay;
    if (!card) return;

    const value = normalizePaymentChannel(channel);
    card.classList.toggle('hidden', !value);
    if (!value) return;

    const wallet = value.kind === PAYMENT_CHANNEL_KINDS.EWALLET;
    const qr = value.kind === PAYMENT_CHANNEL_KINDS.QRIS;
    const detail = qr ? '' : formatPaymentChannel(value);

    if (els.resultPayDetail) {
      els.resultPayDetail.textContent = detail;
      els.resultPayDetail.classList.toggle('hidden', !detail);
    }
    if (els.resultPayInstructions) {
      els.resultPayInstructions.textContent = paymentChannelInstructions(value);
    }

    const qrImage = qr ? safeImageUrl(value.qrImageUrl) : '';
    if (els.resultPayQr) {
      els.resultPayQr.classList.toggle('hidden', !qrImage);
      if (qrImage) {
        els.resultPayQr.src = qrImage;
        els.resultPayQr.alt = `QRIS ${value.label}`;
      } else {
        els.resultPayQr.removeAttribute('src');
      }
    }

    const copy = els.resultPayCopy;
    if (copy) {
      const copyText = qrImage ? '' : (wallet ? value.accountNumber : formatPaymentChannel(value));
      copy.classList.toggle('hidden', !copyText);
      copy.dataset.copyChannel = copyText;
      copy.dataset.copyMessage = wallet ? 'Nomor e-wallet disalin.' : 'Detail pembayaran disalin.';
      copy.setAttribute('aria-label', wallet ? 'Salin nomor e-wallet' : 'Salin detail pembayaran');
    }

    const download = els.resultPayDownload;
    if (download) {
      download.classList.toggle('hidden', !qrImage);
      download.dataset.downloadQr = qrImage;
      download.dataset.qrLabel = value.label;
      download.setAttribute('aria-label', 'Unduh gambar QRIS');
    }
  };

  const renderResult = (order) => {
    const status = String(order?.status ?? '');
    const scheme = order?.payment_scheme === PAYMENT.FULL ? PAYMENT.FULL : PAYMENT.DP;
    const code = String(order?.order_code ?? '');
    const invoiceModel = renderInvoiceSheet(order);

    if (els.resultCode) els.resultCode.textContent = code || '—';
    if (els.resultBadge) {
      els.resultBadge.textContent = statusLabel(status, scheme);
      els.resultBadge.dataset.tone = STATUS_TONE[status] ?? 'active';
    }
    const payState = paymentState(order);
    if (els.resultPayBadge) {
      els.resultPayBadge.textContent = payState ? PAYMENT_STATE_LABELS[payState] : '';
      els.resultPayBadge.classList.toggle('hidden', !payState);
      els.resultPayBadge.dataset.state = payState ?? '';
      els.resultPayBadge.classList.remove(
        'bg-emerald-50', 'text-emerald-700', 'ring-emerald-200',
        'bg-amber-50', 'text-amber-700', 'ring-amber-200',
        'bg-slate-50', 'text-slate-600', 'ring-slate-200'
      );
      const tone = payState === 'SETTLED'
        ? ['bg-emerald-50', 'text-emerald-700', 'ring-emerald-200']
        : payState === 'BALANCE_DUE'
          ? ['bg-amber-50', 'text-amber-700', 'ring-amber-200']
          : ['bg-slate-50', 'text-slate-600', 'ring-slate-200'];
      els.resultPayBadge.classList.add(...tone);
    }
    if (els.resultHint) els.resultHint.textContent = statusHint(status, scheme, Boolean(invoiceModel?.settled));

    renderSteps(status);

    if (els.resultTotal) els.resultTotal.textContent = formatRupiah(order?.total_amount);
    if (els.resultPaid) els.resultPaid.textContent = formatRupiah(invoiceModel.paid);
    if (els.resultPaidLabel) els.resultPaidLabel.textContent = invoiceModel.paidLabel;
    // A cancelled order owes nothing, and a settled one has nothing left to
    // pay: showing "Sisa Rp 19.000" next to a Dibatalkan badge reads as a bill.
    const owes = hasOutstandingBalance(order);
    if (els.resultRemaining) els.resultRemaining.textContent = formatRupiah(order?.remaining_amount);
    els.resultRemainingRow?.classList.toggle('hidden', !owes);
    if (els.resultSettled) {
      const settledAt = invoiceModel.settled ? invoiceModel.settledAt : null;
      els.resultSettled.textContent = settledAt
        ? `Lunas pada ${formatDateTimeId(settledAt)}`
        : '';
      els.resultSettled.classList.toggle('hidden', !settledAt);
    }

    renderTracking(order);
    renderItems(order?.items);
    renderFees(order?.fees);
    renderPurchaseReceipts(order?.purchase_receipts);
    setActionNote('');

    renderPaymentChannel(order?.payment_channel);

    if (els.resultMeta) {
      const courier = String(order?.courier ?? '—');
      const channel = normalizePaymentChannel(order?.payment_channel);
      const channelText = channel ? ` · Metode ${channel.label}` : '';
      els.resultMeta.textContent =
        `Dipesan ${formatDateTimeId(order?.created_at)} · Diperbarui ${formatDateTimeId(order?.updated_at)} · Kurir ${courier}${channelText}`;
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

  const hideResult = () => {
    els.lookupResult?.classList.add('hidden');
    setActionNote('');
  };

  const formatRetry = (ms) => {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
  };

  const paintRateLimit = () => {
    if (!rateLimitUntil) return;
    const remaining = rateLimitUntil - Date.now();
    if (remaining <= 0) {
      if (rateLimitTimer) {
        clearInterval(rateLimitTimer);
        rateLimitTimer = null;
      }
      if (rateLimitExpiryTimer) {
        clearTimeout(rateLimitExpiryTimer);
        rateLimitExpiryTimer = null;
      }
      rateLimitUntil = 0;
      if (els.lookupRateText) els.lookupRateText.textContent = 'Silakan coba lagi.';
      if (els.lookupRateCount) els.lookupRateCount.textContent = '';
      if (els.lookupRateSr) els.lookupRateSr.textContent = '';
      syncControls();
      return;
    }
    if (els.lookupRateCount) els.lookupRateCount.textContent = formatRetry(remaining);
  };

  const clearRateLimit = () => {
    if (rateLimitTimer) {
      clearInterval(rateLimitTimer);
      rateLimitTimer = null;
    }
    if (rateLimitExpiryTimer) {
      clearTimeout(rateLimitExpiryTimer);
      rateLimitExpiryTimer = null;
    }
    rateLimitUntil = 0;
    els.lookupRate?.classList.add('hidden');
    if (els.lookupRateText) els.lookupRateText.textContent = 'Terlalu banyak percobaan. Coba lagi dalam ';
    if (els.lookupRateCount) els.lookupRateCount.textContent = '';
    if (els.lookupRateSr) els.lookupRateSr.textContent = 'beberapa saat lagi.';
    syncControls();
  };

  const showRateLimit = (seconds) => {
    const wait = Math.max(1, Math.floor(Number(seconds) || 60));
    clearError();
    hideResult();
    rateLimitUntil = Date.now() + wait * 1000;
    if (els.lookupRateText) els.lookupRateText.textContent = 'Terlalu banyak percobaan. Coba lagi dalam ';
    if (els.lookupRateSr) els.lookupRateSr.textContent = 'beberapa saat lagi.';
    els.lookupRate?.classList.remove('hidden');
    paintRateLimit();
    if (rateLimitTimer) clearInterval(rateLimitTimer);
    if (rateLimitExpiryTimer) clearTimeout(rateLimitExpiryTimer);
    rateLimitTimer = setInterval(paintRateLimit, 1000);
    // The interval can fire a few ms before the deadline; this exact timer
    // makes the button available on time instead of one tick late.
    rateLimitExpiryTimer = setTimeout(paintRateLimit, wait * 1000 + 50);
    syncControls();
  };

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
    isRateLimited,
    showRateLimit,
    clearRateLimit,
    refreshRateLimit: paintRateLimit,
    currentInvoice,
    setBranding,
    setActionNote,
    renderPaymentChannel,
  };
})();

const LookupApp = (() => {
  const MAX_CODE_LENGTH = 40;
  let isSubmitting = false;

  const NOT_FOUND = 'Pesanan tidak ditemukan. Periksa kembali kode dan nomor WhatsApp yang digunakan.';

  /** Server errors arrive with a stable code; the copy stays ours. */
  const messageFor = (error) => {
    const code = String(error?.code ?? '');
    if (String(error?.hint ?? '') === 'RATE_LIMITED' || code === 'PT429') {
      return 'Terlalu banyak percobaan. Coba lagi beberapa saat lagi.';
    }
    // lookup_order() returns null on a miss; a project that has not re-run the
    // 0.10.0 delta yet still raises this, so keep answering it.
    if (code === 'P0006') return NOT_FOUND;
    if (code === '22023') return 'Kode atau nomor WhatsApp tidak valid. Harap periksa kembali.';
    if (code === '42883' || code === 'PGRST202') {
      return 'Layanan cek pesanan belum aktif. Hubungi admin lewat WhatsApp dulu ya.';
    }
    return 'Gagal memeriksa pesanan. Periksa koneksi internet lalu coba lagi.';
  };

  /**
   * PT429 / RATE_LIMITED carries retry_after_seconds in the detail JSON.
   * PostgREST exposes it as `details`; raw PostgreSQL/PGlite uses `detail`.
   * Missing or malformed detail falls back to a minute, never to a retry loop.
   */
  const rateLimitFrom = (error) => {
    const code = String(error?.code ?? '');
    const hint = String(error?.hint ?? '');
    if (code !== 'PT429' && hint !== 'RATE_LIMITED') return null;

    let data = {};
    const raw = error?.details ?? error?.detail;
    if (typeof raw === 'string') {
      try {
        data = JSON.parse(raw);
      } catch {
        data = {};
      }
    } else if (raw && typeof raw === 'object') {
      data = raw;
    }

    const window = Math.max(1, Number(data.window_seconds) || 900);
    const seconds = Math.min(Math.max(1, Math.floor(Number(data.retry_after_seconds) || 60)), window);
    return { seconds, scope: String(data.scope ?? 'unknown') };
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
    if (LookupUI.isRateLimited()) return;
    LookupUI.clearError();
    LookupUI.clearRateLimit();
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
      // The RPC carries the order's trip zone. Set it before the first date is
      // formatted; a pre-0.37 function only has the current setting mirror.
      setDisplayTimezone(order?.trip_timezone || order?.admin_timezone);
      LookupUI.renderResult(order);
      rememberInUrl(String(order.order_code ?? code));
    } catch (error) {
      const limited = rateLimitFrom(error);
      if (limited) LookupUI.showRateLimit(limited.seconds);
      else LookupUI.showError(messageFor(error));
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

  const printInvoice = () => {
    if (!LookupUI.currentInvoice()) return;
    const body = document.body;
    body.classList.add('printing-invoice');
    const cleanup = () => body.classList.remove('printing-invoice');
    window.addEventListener('afterprint', cleanup, { once: true });
    window.print();
    // Safari does not always fire afterprint when print is cancelled.
    window.setTimeout(cleanup, 1000);
  };

  const shareInvoice = async () => {
    const summary = LookupUI.currentInvoice();
    if (!summary) return;
    const text = invoiceText(summary);
    const title = `Invoice ${summary.code || summary.siteName || 'Jastip Lokal'}`;
    LookupUI.setActionNote('');

    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, text });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }

    const copied = await copyTextToClipboard(text);
    if (copied) {
      LookupUI.setActionNote('Invoice disalin. Tempel di chat atau catatan.');
      return;
    }

    LookupUI.setActionNote('Bagikan tidak tersedia di browser ini. Gunakan Cetak / PDF.');
  };

  const copyPayment = async (button) => {
    const text = String(button?.dataset.copyChannel ?? '').trim();
    if (!text) return;
    const copied = await copyTextToClipboard(text);
    LookupUI.setActionNote(copied
      ? (button.dataset.copyMessage || 'Detail pembayaran disalin.')
      : `Tidak bisa menyalin otomatis. Salin manual: ${text}`);
  };

  const downloadPaymentQr = async (button) => {
    const url = String(button?.dataset.downloadQr ?? '').trim();
    if (!url || button.dataset.busy === '1') return;
    button.dataset.busy = '1';
    LookupUI.setActionNote('Menyiapkan gambar QRIS…');

    const result = await downloadQrImage(url, button.dataset.qrLabel);

    delete button.dataset.busy;
    if (result === 'downloaded') LookupUI.setActionNote('Gambar QRIS diunduh.');
    else if (result === 'opened') LookupUI.setActionNote('Gambar QRIS dibuka di tab baru. Simpan dari sana ya.');
    else LookupUI.setActionNote('Gambar QRIS tidak bisa diunduh. Minta admin mengirim gambarnya lewat WhatsApp.');
  };

  const bind = () => {
    const { els } = LookupUI;
    els.lookupForm?.addEventListener('submit', submit);
    els.resultPrint?.addEventListener('click', printInvoice);
    els.resultShare?.addEventListener('click', shareInvoice);
    els.resultPayCopy?.addEventListener('click', (event) => copyPayment(event.currentTarget));
    els.resultPayDownload?.addEventListener('click', (event) => downloadPaymentQr(event.currentTarget));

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
      // The server key is the phone; correcting it may be a different key, so
      // let the buyer try again. The server still enforces its window and IP.
      LookupUI.clearRateLimit();
    });

    els.lookupAgain?.addEventListener('click', () => {
      LookupUI.hideResult();
      LookupUI.clearError();
      LookupUI.clearRateLimit();
      if (els.lookupCode) els.lookupCode.value = '';
      if (els.lookupWa) els.lookupWa.value = '';
      els.lookupCode?.focus();
    });

    // A background tab gets its interval throttled; re-paint on return.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) LookupUI.refreshRateLimit();
    });
  };

  const init = () => {
    LookupUI.cacheElements();

    if (!isConfigReady()) {
      LookupUI.showError('Konfigurasi situs belum lengkap, fitur cek pesanan belum bisa dipakai.');
      LookupUI.setDisabled(true);
      return;
    }

    bind();
    prefill();
    LookupApi.fetchFooterTagline().then(renderFooterTagline);
    LookupApi.fetchBranding().then((branding) => {
      applyBranding(branding, { meta: false, title: false });
      LookupUI.setBranding(branding);
      document.title = `Cek Pesanan — ${normalizeBranding(branding).site_name}`;
    });
  };

  return { init };
})();

LookupApp.init();
