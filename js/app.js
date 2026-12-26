/* ============================================================================
 * js/app.js — storefront logic
 *
 * Module map (top to bottom):
 *   ApiService — the only code that talks to Supabase
 *   Store      — single source of truth + pub/sub + cart persistence
 *   UI         — DOM rendering; every dynamic value goes through textContent
 *   App        — wiring: events, load orchestration, user-facing actions
 *
 * Requires js/config.js (CONFIG, escapeHTML, formatRupiah, …).
 * ==========================================================================*/

'use strict';

/* ==========================================================================
 * 1. API SERVICE
 * ==========================================================================*/
const ApiService = (() => {
  let client = null;

  const getClient = () => {
    if (client) return client;

    if (typeof supabase === 'undefined' || typeof supabase.createClient !== 'function') {
      throw new Error('Pustaka Supabase gagal dimuat. Periksa koneksi internet lalu muat ulang halaman.');
    }
    if (!isConfigReady()) {
      throw new Error('Konfigurasi Supabase belum diisi. Lengkapi SUPABASE_URL dan SUPABASE_ANON_KEY di js/config.js.');
    }

    client = supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
      // The storefront is anonymous: no session to keep, nothing to refresh.
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    return client;
  };

  // dp_percentage is retired: checkout prices from a server constant, so the
  // storefront has no reason to read it.
  //
  // Newest first. A project that has not run a migration rejects the whole
  // select over one unknown column, which would blank the trip banner and close
  // the shop, so each older list is a fallback: the DP deadline hint, the
  // footer tagline and the default payment option stay at their old values
  // until an admin applies supabase/schema.sql.
  const TRIP_COLUMN_SETS = [
    'id, destination_city, is_open, close_date, arrival_estimate, ' +
      'admin_whatsapp, pending_dp_expiry_minutes, footer_tagline, default_payment_scheme, terms_text, default_courier, admin_timezone, branding, default_payment_channel',
    'id, destination_city, is_open, close_date, arrival_estimate, ' +
      'admin_whatsapp, pending_dp_expiry_minutes, footer_tagline, default_payment_scheme, terms_text, default_courier, admin_timezone, branding',
    'id, destination_city, is_open, close_date, arrival_estimate, ' +
      'admin_whatsapp, pending_dp_expiry_minutes, footer_tagline, default_payment_scheme, terms_text',
    'id, destination_city, is_open, close_date, arrival_estimate, ' +
      'admin_whatsapp, pending_dp_expiry_minutes, footer_tagline, default_payment_scheme',
    'id, destination_city, is_open, close_date, arrival_estimate, ' +
      'admin_whatsapp, pending_dp_expiry_minutes, footer_tagline',
    'id, destination_city, is_open, close_date, arrival_estimate, ' +
      'admin_whatsapp, pending_dp_expiry_minutes',
    'id, destination_city, is_open, close_date, arrival_estimate, admin_whatsapp',
  ];

  /**
   * A fallback list can predate `admin_timezone`. Ask for that one column alone
   * so the banner still shows the trip's zone instead of falling back to WIB.
   * Missing column/network is non-fatal: the display zone then stays WIB.
   */
  const attachAdminTimezone = async (trip) => {
    if (!trip || Object.prototype.hasOwnProperty.call(trip, 'admin_timezone')) return trip;
    try {
      const { data, error } = await getClient()
        .from('trip_settings')
        .select('admin_timezone')
        .eq('id', CONFIG.TRIP_SETTINGS_ID)
        .maybeSingle();
      if (error) return trip;
      return { ...trip, admin_timezone: data?.admin_timezone ?? null };
    } catch {
      return trip;
    }
  };

  /**
   * @returns {Promise<object|null>} the singleton trip row, or null if unset
   */
  const fetchTripSettings = async () => {
    let error = null;

    for (const columns of TRIP_COLUMN_SETS) {
      const result = await getClient()
        .from('trip_settings')
        .select(columns)
        .eq('id', CONFIG.TRIP_SETTINGS_ID)
        .maybeSingle();

      if (!result.error) return attachAdminTimezone(result.data ?? null);

      error = result.error;
      if (!['42703', 'PGRST204'].includes(String(error.code ?? ''))) break;
      console.warn('[ApiService] trip_settings is missing a column — run supabase/schema.sql');
    }

    // PostgREST messages can leak schema details — log them, show a generic one.
    console.error('[ApiService] fetchTripSettings failed', error);
    throw new Error('Informasi trip gagal dimuat. Periksa koneksi internet lalu coba lagi.');
  };

  /** @returns {Promise<Array<object>>} */
  const fetchProducts = async () => {
    const { data, error } = await getClient()
      .from('products')
      .select('id, name, category, store_location, price, jastip_fee, quota_available, image_url, description, created_at')
      .order('created_at', { ascending: false });

    if (error) {
      console.error('[ApiService] fetchProducts failed', error);
      throw new Error('Katalog produk gagal dimuat. Periksa koneksi internet lalu coba lagi.');
    }
    return Array.isArray(data) ? data : [];
  };

  /**
   * Asks the server to cancel unpaid orders past the DP window and release
   * their quota. Public by design: the clock and the window live server-side,
   * this call only asks it to tidy up. Never fatal to the catalog.
   * @returns {Promise<{released: number}|null>}
   */
  const releaseExpiredOrders = async () => {
    const { data, error } = await getClient().rpc('release_expired_orders');
    if (error) throw error;
    return data ?? null;
  };

  /** Carries the Postgres error code/hint so App can map it to Indonesian copy. */
  class OrderError extends Error {
    constructor(cause) {
      super(String(cause?.message ?? 'Pesanan gagal dibuat.'));
      this.name = 'OrderError';
      this.code = String(cause?.code ?? '');
      this.hint = String(cause?.hint ?? '');
    }
  }

  /**
   * Creates the order. The client only sends product ids, quantities and
   * notes — prices, fees, DP and quotas are all resolved inside the RPC.
   * @param {{customer_name: string, customer_wa: string, shipping_address: string,
   *          courier: string, items: Array<{product_id: string, quantity: number, notes: string}>}} payload
   * @returns {Promise<object>} RPC result (order_code, total_amount, dp_amount, …)
   */
  const submitOrder = async (payload) => {
    const { data, error } = await getClient().rpc('submit_jastip_order', { payload });

    if (error) {
      console.error('[ApiService] submit_jastip_order failed', error);
      throw new OrderError(error);
    }
    if (!data || typeof data !== 'object') {
      throw new OrderError({ message: 'Respons server tidak dikenali.' });
    }
    return data;
  };

  /**
   * Categories and couriers live in their own tables from 0.15.0. Both are
   * optional to the page: an un-migrated project (PGRST205 / 42P01) or an empty
   * list falls back to the built-in menu in js/config.js, so the storefront
   * never renders an empty filter bar or an empty courier select.
   * @param {'categories'|'couriers'} table
   * @param {ReadonlyArray<{value: string, label: string}>} fallback
   */
  const fetchLookupList = async (table, fallback) => {
    const { data, error } = await getClient().from(table).select('name').order('name');
    if (error) {
      console.warn(`[ApiService] ${table} unavailable, using the built-in list`, error);
      return fallback;
    }
    const names = (Array.isArray(data) ? data : [])
      .map((row) => String(row?.name ?? '').trim())
      .filter(Boolean);
    return names.length > 0 ? names.map((name) => ({ value: name, label: name })) : fallback;
  };

  const fetchCategories = () => fetchLookupList('categories', CATEGORIES.slice(1));
  const fetchCouriers = () => fetchLookupList('couriers', COURIERS);

  /**
   * Active manual payment channels. A pre-0.38 database has no table; the
   * checkout hides the destination block instead of blocking the order.
   * @returns {Promise<{channels: object[], supported: boolean}>}
   */
  const fetchPaymentChannels = async () => {
    const { data, error } = await getClient()
      .from('payment_channels')
      .select('id, kind, provider, label, account_number, account_holder_name, qr_image_url, instructions, sort_order')
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true });

    if (error) {
      console.warn('[ApiService] payment_channels unavailable, using bank accounts', error);
      return { channels: [], supported: false };
    }

    const channels = (Array.isArray(data) ? data : [])
      .map(normalizePaymentChannel)
      .filter(Boolean);
    return { channels, supported: true };
  };

  return {
    getClient, fetchTripSettings, fetchProducts, releaseExpiredOrders, submitOrder,
    fetchCategories, fetchCouriers, fetchPaymentChannels, OrderError,
  };
})();

/* ==========================================================================
 * 2. STORE
 * ==========================================================================*/
const Store = (() => {
  const listeners = new Set();

  /** Free text is stored as a plain string and rendered with textContent. */
  const cleanNotes = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);

  const state = {
    status: 'idle', // idle | loading | ready | error
    errorMessage: '',
    trip: null,
    tripError: false,
    products: [],
    // Seeded from js/config.js so the first paint has a filter bar, replaced by
    // the database lists once load() returns.
    categories: CATEGORIES,
    couriers: COURIERS,
    paymentChannels: [],
    paymentChannelsSupported: false,
    category: 'all',
    search: '',
    cart: readCart(),
    // The admin picks which option the checkout preselects; the buyer can still
    // switch, and a switch sticks until the cart is emptied.
    defaultScheme: PAYMENT.DP,
    paymentScheme: PAYMENT.DP,
    schemeChosen: false,
    defaultChannelId: '',
    selectedChannelId: '',
    channelChosen: false,
  };

  function readCart() {
    try {
      const raw = window.localStorage.getItem(CONFIG.CART_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const lines = new Map();
      parsed.forEach((line) => {
        if (!line || typeof line.id !== 'string' || line.id.length === 0) return;
        const qty = clampInt(line.qty, 1, CONFIG.MAX_QTY_PER_ITEM);
        const notes = cleanNotes(line.notes);
        const existing = lines.get(line.id);
        if (existing) {
          existing.qty = Math.min(CONFIG.MAX_QTY_PER_ITEM, existing.qty + qty);
          if (!existing.notes && notes) existing.notes = notes;
        } else {
          lines.set(line.id, { id: line.id, qty, notes });
        }
      });
      return [...lines.values()];
    } catch (error) {
      return [];
    }
  }

  function writeCart() {
    try {
      window.localStorage.setItem(CONFIG.CART_STORAGE_KEY, JSON.stringify(state.cart));
    } catch (error) {
      /* private mode / quota exceeded — the cart simply won't survive reload */
    }
  }

  const notify = () => {
    listeners.forEach((listener) => {
      try {
        listener(state);
      } catch (error) {
        console.error('[Store] listener failed', error);
      }
    });
  };

  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  const setState = (patch) => {
    Object.assign(state, patch);
    notify();
  };

  const getState = () => state;

  const setCategory = (category) => {
    if (!state.categories.some((item) => item.value === category) || category === state.category) return;
    setState({ category });
  };

  const setSearch = (search) => {
    const next = String(search ?? '');
    if (next === state.search) return;
    setState({ search: next });
  };

  const normalize = (value) => String(value ?? '').toLowerCase().trim();

  /** Search + category are applied client-side: the catalogue is small and
   *  this keeps one round-trip per page load. */
  const getVisibleProducts = () => {
    const term = normalize(state.search);
    return state.products.filter((product) => {
      if (state.category !== 'all' && product.category !== state.category) return false;
      if (!term) return true;
      return normalize(product.name).includes(term) || normalize(product.store_location).includes(term);
    });
  };

  const isTripOpen = () => isTripAccepting(state.trip);

  const findProduct = (productId) => state.products.find((product) => product.id === productId) ?? null;

  const quotaOf = (product) => Math.max(0, Math.trunc(Number(product?.quota_available) || 0));


  /** Max units a customer may put in the cart for one product. */
  const limitOf = (product) => Math.min(CONFIG.MAX_QTY_PER_ITEM, quotaOf(product));

  /** Drops cart lines whose product disappeared and clamps quantities to the
   *  current quota, so a stale localStorage snapshot can never oversell. */
  const pruneCart = () => {
    const next = state.cart
      .map((line) => {
        const product = findProduct(line.id);
        if (!product) return null;
        const limit = limitOf(product);
        if (limit < 1) return null;
        return { id: line.id, qty: clampInt(line.qty, 1, limit), notes: line.notes ?? '' };
      })
      .filter(Boolean);

    const changed =
      next.length !== state.cart.length ||
      next.some(
        (line, index) =>
          line.qty !== state.cart[index]?.qty ||
          line.id !== state.cart[index]?.id ||
          line.notes !== state.cart[index]?.notes
      );

    if (changed) {
      state.cart = next;
      writeCart();
      notify();
    }
  };

  /** @returns {{ok: boolean, message: string}} */
  const addToCart = (productId) => {
    const product = findProduct(productId);
    if (!product) return { ok: false, message: 'Produk tidak ditemukan.' };
    if (!isTripOpen()) return { ok: false, message: 'PO sedang ditutup, pesanan belum bisa dibuat.' };

    const limit = limitOf(product);
    if (limit < 1) return { ok: false, message: 'Stok produk ini sudah habis.' };

    const line = state.cart.find((item) => item.id === productId);
    if (line && line.qty >= limit) {
      return { ok: false, message: `Maksimal ${limit} pcs untuk produk ini.` };
    }

    if (line) line.qty += 1;
    else state.cart.push({ id: productId, qty: 1, notes: '' });

    writeCart();
    notify();
    return { ok: true, message: `${product.name} ditambahkan ke keranjang.` };
  };

  /** @returns {{ok: boolean, message: string}} */
  const changeQty = (productId, delta) => {
    const line = state.cart.find((item) => item.id === productId);
    if (!line) return { ok: false, message: 'Produk tidak ada di keranjang.' };

    const product = findProduct(productId);
    if (!product) {
      removeFromCart(productId);
      return { ok: false, message: 'Produk sudah tidak tersedia.' };
    }

    const limit = limitOf(product);
    const nextQty = line.qty + Math.trunc(Number(delta) || 0);

    if (nextQty < 1) {
      removeFromCart(productId);
      return { ok: true, message: `${product.name} dihapus dari keranjang.` };
    }
    if (nextQty > limit) {
      return { ok: false, message: `Maksimal ${limit} pcs untuk produk ini.` };
    }

    line.qty = nextQty;
    writeCart();
    notify();
    return { ok: true, message: '' };
  };

  /** Notes never affect totals, so this deliberately does NOT notify:
   *  re-rendering the list while the customer types would drop focus. */
  const setNote = (productId, notes) => {
    const line = state.cart.find((item) => item.id === productId);
    if (!line) return;
    const value = cleanNotes(notes);
    if (line.notes === value) return;
    line.notes = value;
    writeCart();
  };

  const removeFromCart = (productId) => {
    const before = state.cart.length;
    state.cart = state.cart.filter((line) => line.id !== productId);
    if (state.cart.length === before) return;
    writeCart();
    notify();
  };

  const clearCart = () => {
    if (state.cart.length === 0) return;
    state.cart = [];
    // A finished cart takes its payment choice with it, so the next order
    // starts on the admin's default rather than silently reusing the last one.
    state.paymentScheme = state.defaultScheme;
    state.schemeChosen = false;
    const channel = state.paymentChannels.find((item) => item.id === state.defaultChannelId)
      ?? state.paymentChannels[0]
      ?? null;
    state.selectedChannelId = channel?.id ?? '';
    state.channelChosen = false;
    writeCart();
    notify();
  };

  /** Cart lines joined with live product data + integer-rupiah totals. */
  const getCartSummary = () => {
    const lines = state.cart
      .map((line) => {
        const product = findProduct(line.id);
        if (!product) return null;
        const unitPrice = Math.max(0, Math.trunc(Number(product.price) || 0));
        const unitFee = Math.max(0, Math.trunc(Number(product.jastip_fee) || 0));
        const unitTotal = unitPrice + unitFee;
        const qty = clampInt(line.qty, 1, Math.max(1, limitOf(product)));
        return {
          product,
          qty,
          notes: line.notes ?? '',
          limit: limitOf(product),
          unitPrice,
          unitFee,
          unitTotal,
          productTotal: unitPrice * qty,
          feeTotal: unitFee * qty,
          lineTotal: unitTotal * qty,
        };
      })
      .filter(Boolean);

    const productSubtotal = lines.reduce((sum, line) => sum + line.productTotal, 0);
    const totalFees = lines.reduce((sum, line) => sum + line.feeTotal, 0);
    const grandTotal = productSubtotal + totalFees;

    // Two options only, and the server re-derives both: 50% DP or 100% full.
    const scheme = state.paymentScheme === PAYMENT.FULL ? PAYMENT.FULL : PAYMENT.DP;
    // The cart previews the DP path (the smallest amount you can pay today);
    // the checkout summary shows whichever option is selected.
    const dpPreview = calcDp(grandTotal, PAYMENT.DP_PERCENTAGE);
    const due = calcAmountDue(grandTotal, scheme);

    return {
      lines,
      productSubtotal,
      totalFees,
      grandTotal,
      subtotal: grandTotal,
      scheme,
      dpPreview,
      dpPreviewRemaining: grandTotal - dpPreview,
      due,
      remaining: grandTotal - due,
      count: lines.reduce((sum, line) => sum + line.qty, 0),
    };
  };

  /** The buyer picked an option: from here on the trip default no longer applies. */
  const setPaymentScheme = (scheme) => {
    const next = normalizePaymentScheme(scheme);
    state.schemeChosen = true;
    if (state.paymentScheme === next) return;
    state.paymentScheme = next;
    notify();
  };

  /**
   * The admin's trip_settings.default_payment_scheme. Applied on every trip
   * load so the preselect follows a settings change, but never over a choice
   * the buyer already made in this cart.
   */
  const applyDefaultScheme = (scheme) => {
    const next = normalizePaymentScheme(scheme);
    const changed = state.defaultScheme !== next;
    state.defaultScheme = next;
    if (state.schemeChosen) {
      if (changed) notify();
      return;
    }
    if (state.paymentScheme === next) return;
    state.paymentScheme = next;
    notify();
  };

  const findPaymentChannel = (id) => (
    state.paymentChannels.find((channel) => channel.id === String(id ?? '')) ?? null
  );

  /** The admin default when it is active, otherwise the first active channel. */
  const defaultPaymentChannel = () => (
    findPaymentChannel(state.defaultChannelId) ?? state.paymentChannels[0] ?? null
  );

  const getSelectedPaymentChannel = () => findPaymentChannel(state.selectedChannelId);

  /**
   * The admin's trip_settings.default_payment_channel. Like the scheme preset,
   * it never overrides a channel the buyer already picked in this cart, but a
   * channel that disappeared from the active list is replaced.
   */
  const applyDefaultPaymentChannel = (defaultId) => {
    const nextDefault = String(defaultId ?? '').trim();
    const fallback = findPaymentChannel(nextDefault)
      ?? state.paymentChannels[0]
      ?? null;
    const previousDefault = state.defaultChannelId;
    const previousSelected = state.selectedChannelId;
    state.defaultChannelId = fallback?.id ?? '';
    const selectedExists = Boolean(findPaymentChannel(state.selectedChannelId));
    if (!state.channelChosen || !selectedExists) {
      state.selectedChannelId = fallback?.id ?? '';
      if (!selectedExists) state.channelChosen = false;
    }
    if (previousDefault !== state.defaultChannelId || previousSelected !== state.selectedChannelId) {
      notify();
    }
  };

  /** The buyer picked a destination: the admin default no longer applies. */
  const setPaymentChannel = (id) => {
    const channel = findPaymentChannel(id);
    if (!channel) return;
    state.channelChosen = true;
    if (state.selectedChannelId === channel.id) return;
    state.selectedChannelId = channel.id;
    notify();
  };

  return {
    subscribe,
    getState,
    setState,
    setCategory,
    setSearch,
    getVisibleProducts,
    isTripOpen,
    addToCart,
    changeQty,
    setNote,
    removeFromCart,
    clearCart,
    pruneCart,
    setPaymentScheme,
    applyDefaultScheme,
    applyDefaultPaymentChannel,
    setPaymentChannel,
    getSelectedPaymentChannel,
    getCartSummary,
  };
})();

/* ==========================================================================
 * 3. UI (rendering only — no data fetching, no state mutation)
 * ==========================================================================*/
const UI = (() => {
  const els = {};
  let lastFocusedElement = null;
  let copyResetTimer = 0;

  const TOAST_STYLES = {
    success: 'fa-circle-check text-emerald-600',
    error: 'fa-circle-exclamation text-rose-600',
    info: 'fa-circle-info text-brand-600',
  };

  const cacheElements = () => {
    const ids = [
      'banner-skeleton', 'banner-content', 'trip-city', 'trip-status', 'trip-status-text',
      'trip-close', 'trip-countdown', 'trip-arrival', 'trip-dp', 'trip-note', 'trip-note-text',
      'result-count', 'search-input', 'search-clear', 'category-filters', 'product-grid',
      'empty-state', 'empty-state-title', 'empty-state-term', 'empty-state-desc',
      'empty-state-desc-empty', 'empty-reset', 'error-state', 'error-message', 'error-retry',
      'cart-button', 'cart-count', 'cart-backdrop', 'cart-drawer', 'cart-title-text',
      'cart-title-count', 'cart-step-cart', 'cart-step-checkout', 'cart-step-success',
      'cart-items', 'cart-empty', 'cart-footer', 'cart-product-subtotal', 'cart-fees',
      'cart-grand-total', 'cart-checkout',
      'cart-checkout-note', 'cart-clear',
      'co-total', 'co-due', 'co-remaining', 'pay-dp', 'pay-full', 'pay-dp-amount',
      'pay-dp-remaining', 'pay-full-amount', 'co-name', 'co-wa', 'co-address',
      'co-courier', 'co-courier-hint', 'checkout-terms', 'co-terms', 'terms-open', 'terms-dialog',
      'terms-dialog-body', 'terms-close', 'terms-accept',
      'checkout-channels', 'checkout-channel-list', 'checkout-channel-empty',
      'checkout-error', 'checkout-error-text', 'checkout-submit', 'checkout-back',
      'success-code', 'success-copy', 'success-total', 'success-due', 'success-remaining', 'success-wa',
      'success-track',
      'success-deadline', 'success-deadline-text',
      'success-wa-note', 'success-close',
      'success-pay', 'success-pay-detail', 'success-pay-qr', 'success-pay-instructions',
      'success-pay-copy', 'success-pay-download',
      'toast-region',
    ];

    ids.forEach((id) => {
      const key = id.replace(/-([a-z])/g, (_, char) => char.toUpperCase());
      els[key] = document.getElementById(id);
    });

    els.tplProduct = document.getElementById('tpl-product');
    els.tplSkeleton = document.getElementById('tpl-skeleton');
    els.tplCartItem = document.getElementById('tpl-cart-item');
    els.tplPaymentChannel = document.getElementById('tpl-payment-channel');
  };

  /* ---------------------------------------------------------------- banner */
  const renderTripCountdown = (trip) => {
    if (!els.tripCountdown) return;
    els.tripCountdown.textContent = trip?.close_date ? formatTripCountdown(trip.close_date) : '';
  };

  const renderBanner = ({ status, trip, tripOpen, tripError }) => {
    const isLoading = status === 'idle' || status === 'loading';
    els.bannerSkeleton?.classList.toggle('hidden', !isLoading);
    els.bannerContent?.classList.toggle('hidden', isLoading);
    if (isLoading || !els.bannerContent) return;

    const open = tripOpen;
    const city = String(trip?.destination_city ?? '').trim();
    const unavailable = Boolean(tripError);

    els.tripCity.textContent = unavailable ? 'Info belum tersedia' : (city || 'Lokasi belum diatur');
    els.tripStatus.dataset.state = unavailable || !trip ? 'unknown' : (open ? 'open' : 'closed');
    els.tripStatusText.textContent = unavailable
      ? 'Info belum tersedia'
      : (trip ? (open ? 'PO Dibuka' : 'PO Ditutup') : 'Info belum tersedia');

    els.tripClose.textContent = unavailable
      ? 'Belum diketahui'
      : (trip?.close_date ? formatDateTimeId(trip.close_date) : 'Belum ditentukan');
    renderTripCountdown(unavailable ? null : trip);
    els.tripArrival.textContent = unavailable
      ? 'Belum diketahui'
      : (String(trip?.arrival_estimate ?? '').trim() || 'Belum ditentukan');

    els.tripDp.textContent = `DP ${PAYMENT.DP_PERCENTAGE}% / Full Payment`;

    const showNote = unavailable || !trip || !open;
    els.tripNote.classList.toggle('hidden', !showNote);
    els.tripNote.classList.toggle('flex', showNote);
    if (showNote) {
      const closedBy = unavailable ? null : tripClosedBy(trip);
      if (unavailable) {
        els.tripNoteText.textContent =
          'Informasi trip gagal dimuat. Katalog tetap bisa dilihat, tetapi pemesanan belum dibuka.';
      } else if (closedBy === 'unknown') {
        els.tripNoteText.textContent =
          'Admin belum mengatur trip. Katalog tetap bisa dilihat, tetapi pemesanan belum dibuka.';
      } else if (closedBy === 'schedule') {
        els.tripNoteText.textContent =
          `Pemesanan ditutup sesuai jadwal (${formatDateTimeId(trip.close_date)}). ` +
          'Katalog tetap bisa dilihat, tunggu trip berikutnya.';
      } else {
        els.tripNoteText.textContent =
          'Pemesanan untuk trip ini sudah ditutup. Kamu masih bisa melihat katalog dan menunggu trip berikutnya.';
      }
    }

    document.title = buildBrandTitle(trip?.branding, city);
  };

  /* -------------------------------------------------------------- category */
  const renderCategories = () => {
    const container = els.categoryFilters;
    if (!container) return;

    const fragment = document.createDocumentFragment();
    Store.getState().categories.forEach(({ value, label }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip';
      button.dataset.category = value;
      button.setAttribute('aria-pressed', 'false');
      button.textContent = label;
      fragment.append(button);
    });
    container.replaceChildren(fragment);
  };

  const syncCategories = (activeCategory) => {
    els.categoryFilters?.querySelectorAll('[data-category]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.category === activeCategory));
    });
  };

  /* ---------------------------------------------------------------- search */
  const syncSearch = (value) => {
    if (!els.searchInput) return;
    if (els.searchInput.value !== value) els.searchInput.value = value;
    els.searchClear?.classList.toggle('hidden', value.length === 0);
  };

  /* --------------------------------------------------------------- product */
  const showImageFallback = (img, fallback) => {
    img.classList.add('hidden');
    fallback.classList.remove('hidden');
    fallback.classList.add('flex');
  };

  const buildProductCard = (product, tripOpen) => {
    const node = els.tplProduct.content.firstElementChild.cloneNode(true);
    const find = (selector) => node.querySelector(selector);

    const name = String(product?.name ?? '').trim() || 'Produk tanpa nama';
    const store = String(product?.store_location ?? '').trim();
    const description = String(product?.description ?? '').trim();
    const quota = Math.max(0, Math.trunc(Number(product?.quota_available) || 0));
    const price = Math.max(0, Math.trunc(Number(product?.price) || 0));
    const fee = Math.max(0, Math.trunc(Number(product?.jastip_fee) || 0));

    find('[data-name]').textContent = name;
    find('[data-store]').textContent = store || 'Lokasi toko belum diisi';
    find('[data-price]').textContent = formatRupiah(price);
    find('[data-fee]').textContent = formatRupiah(fee);
    find('[data-category]').textContent = String(product?.category ?? 'Lainnya');

    const quotaBadge = find('[data-quota]');
    quotaBadge.textContent = quota > 0 ? `Sisa ${quota}` : 'Stok habis';
    quotaBadge.dataset.state = quota === 0 ? 'empty' : quota <= 3 ? 'low' : 'ok';

    const details = find('[data-details]');
    if (description) {
      details.classList.remove('hidden');
      find('[data-description]').textContent = description;
      find('summary').setAttribute('aria-label', `Detail produk ${name}`);
    }

    const img = find('[data-img]');
    const fallback = find('[data-img-fallback]');
    const src = safeImageUrl(product?.image_url);
    if (src) {
      img.alt = `Foto ${name}`;
      img.addEventListener('error', () => showImageFallback(img, fallback), { once: true });
      img.src = src;
    } else {
      showImageFallback(img, fallback);
    }

    const button = find('[data-add]');
    const label = find('[data-add-label]');
    if (quota === 0) {
      button.disabled = true;
      label.textContent = 'Stok Habis';
      button.setAttribute('aria-label', `${name} sedang habis`);
    } else if (!tripOpen) {
      button.disabled = true;
      label.textContent = 'PO Ditutup';
      button.setAttribute('aria-label', `PO ditutup, ${name} belum bisa dipesan`);
    } else {
      button.setAttribute('aria-label', `Tambah ${name} ke keranjang`);
      button.addEventListener('click', () => App.addToCart(product.id));
    }

    return node;
  };

  const renderProducts = ({ status, products, totalCount, errorMessage, searchTerm, tripOpen }) => {
    const grid = els.productGrid;
    if (!grid) return;

    const isLoading = status === 'idle' || status === 'loading';
    const isError = status === 'error';
    const isEmpty = !isLoading && !isError && products.length === 0;

    grid.setAttribute('aria-busy', String(isLoading));
    // The markup ships the `hidden` attribute, so toggling the class alone
    // never reveals these panels. Set the property as well.
    els.errorState.hidden = !isError;
    els.emptyState.hidden = !isEmpty;
    els.errorState.classList.toggle('hidden', !isError);
    els.emptyState.classList.toggle('hidden', !isEmpty);

    if (isError) {
      els.errorMessage.textContent = errorMessage || 'Terjadi kesalahan saat menghubungi server.';
      grid.replaceChildren();
      grid.classList.add('hidden');
      els.resultCount.textContent = '';
      return;
    }

    if (isLoading) {
      grid.classList.remove('hidden');
      const fragment = document.createDocumentFragment();
      for (let index = 0; index < CONFIG.SKELETON_COUNT; index += 1) {
        fragment.append(els.tplSkeleton.content.cloneNode(true));
      }
      grid.replaceChildren(fragment);
      els.resultCount.textContent = 'Memuat produk…';
      return;
    }

    if (isEmpty) {
      const catalogueEmpty = totalCount === 0;
      grid.replaceChildren();
      grid.classList.add('hidden');
      els.emptyStateTitle.textContent = catalogueEmpty ? 'Katalog masih kosong' : 'Produk tidak ditemukan';
      els.emptyStateDesc.classList.toggle('hidden', catalogueEmpty);
      els.emptyStateDescEmpty.classList.toggle('hidden', !catalogueEmpty);
      els.emptyStateTerm.textContent = String(searchTerm ?? '').trim() || 'filter ini';
      els.resultCount.textContent = catalogueEmpty ? 'Belum ada produk' : `0 dari ${totalCount} produk`;
      return;
    }

    grid.classList.remove('hidden');
    const fragment = document.createDocumentFragment();
    products.forEach((product) => fragment.append(buildProductCard(product, tripOpen)));
    grid.replaceChildren(fragment);
    els.resultCount.textContent = `Menampilkan ${products.length} dari ${totalCount} produk`;
  };

  /* ------------------------------------------------------------------ cart */
  const CART_STEPS = { cart: 'cart-step-cart', checkout: 'cart-step-checkout', success: 'cart-step-success' };
  const CART_TITLES = { cart: 'Keranjang', checkout: 'Data Pengiriman', success: 'Pesanan Dibuat' };

  /** Swaps the drawer between cart → checkout → success. */
  const setCartStep = (step) => {
    const target = CART_STEPS[step] ? step : 'cart';
    els.cartStepCart?.classList.toggle('hidden', target !== 'cart');
    els.cartStepCheckout?.classList.toggle('hidden', target !== 'checkout');
    els.cartStepSuccess?.classList.toggle('hidden', target !== 'success');
    if (els.cartTitleText) els.cartTitleText.textContent = CART_TITLES[target];
    if (els.cartTitleCount) els.cartTitleCount.classList.toggle('hidden', target !== 'cart');
    return target;
  };

  /** Explains the two "Tanpa kurir" options; hidden for every courier. */
  const renderCourierHint = () => {
    if (!els.coCourierHint) return;
    const hint = courierHint(els.coCourier?.value);
    els.coCourierHint.textContent = hint;
    els.coCourierHint.classList.toggle('hidden', !hint);
  };

  /**
   * Re-filled after load() so the database list replaces the built-in one. The
   * buyer's current choice is kept when it still exists, otherwise the default
   * courier is selected.
   */
  const fillCouriers = () => {
    if (!els.coCourier) return;
    const state = Store.getState();
    const list = state.couriers;
    const saved = String(state.trip?.default_courier ?? '').trim();
    const preferred = list.some((courier) => courier.value === saved)
      ? saved
      : (list.some((courier) => courier.value === COURIER_DEFAULT)
        ? COURIER_DEFAULT
        : String(list[0]?.value ?? ''));
    const previous = els.coCourier.dataset.userChosen === '1' ? els.coCourier.value : '';
    els.coCourier.replaceChildren(
      ...list.map((courier) => {
        const option = document.createElement('option');
        option.value = courier.value;
        option.textContent = courier.label;
        option.selected = courier.value === preferred;
        return option;
      })
    );
    if (previous && list.some((courier) => courier.value === previous)) {
      els.coCourier.value = previous;
    }
    renderCourierHint();
  };

  const buildCartLine = (line) => {
    const node = els.tplCartItem.content.firstElementChild.cloneNode(true);
    const find = (selector) => node.querySelector(selector);

    node.dataset.id = line.product.id;

    const name = String(line.product.name ?? '').trim() || 'Produk tanpa nama';
    find('[data-name]').textContent = name;
    find('[data-qty]').textContent = String(line.qty);
    find('[data-qty]').setAttribute('aria-label', `Jumlah ${name}`);
    find('[data-total]').textContent = formatRupiah(line.lineTotal);
    find('[data-meta]').textContent = `${formatRupiah(line.unitPrice)} + jastip ${formatRupiah(line.unitFee)}`;

    find('[data-limit]').textContent = line.qty >= line.limit ? 'Stok maks.' : `Sisa ${line.limit}`;
    find('[data-action="inc"]').disabled = line.qty >= line.limit;

    const notes = find('[data-notes]');
    notes.value = line.notes;
    notes.dataset.notesFor = line.product.id;
    notes.setAttribute('aria-label', `Catatan untuk ${name}`);

    const img = find('[data-img]');
    const fallback = find('[data-img-fallback]');
    const src = safeImageUrl(line.product.image_url);
    if (src) {
      img.alt = name;
      img.addEventListener('error', () => showImageFallback(img, fallback), { once: true });
      img.src = src;
    } else {
      showImageFallback(img, fallback);
    }

    return node;
  };

  const setCartBadge = (count) => {
    if (!els.cartCount) return;
    els.cartCount.textContent = count > 99 ? '99+' : String(count);
    els.cartCount.classList.toggle('hidden', count === 0);
    els.cartButton?.setAttribute('aria-label', count > 0 ? `Buka keranjang, ${count} item` : 'Buka keranjang');
  };

  const renderCart = (summary, trip, tripOpen) => {
    const hasItems = summary.lines.length > 0;

    els.cartItems?.classList.toggle('hidden', !hasItems);
    els.cartEmpty?.classList.toggle('hidden', hasItems);
    els.cartEmpty?.classList.toggle('flex', !hasItems);
    els.cartFooter?.classList.toggle('hidden', !hasItems);
    if (els.cartTitleCount) els.cartTitleCount.textContent = hasItems ? `${summary.count} item` : '';

    if (els.cartItems) {
      const fragment = document.createDocumentFragment();
      summary.lines.forEach((line) => fragment.append(buildCartLine(line)));
      els.cartItems.replaceChildren(fragment);
    }

    els.cartProductSubtotal.textContent = formatRupiah(summary.productSubtotal);
    els.cartFees.textContent = formatRupiah(summary.totalFees);
    els.cartGrandTotal.textContent = formatRupiah(summary.grandTotal);
    setCartBadge(summary.count);

    if (els.cartCheckout) els.cartCheckout.disabled = !hasItems || !tripOpen;
    if (els.cartCheckoutNote) {
      els.cartCheckoutNote.textContent = !hasItems
        ? ''
        : !tripOpen
          ? 'PO sudah ditutup. Pesanan baru tidak bisa dibuat.'
          : 'Pilih DP 50% / Full Payment di langkah berikutnya. Harga dan kuota dihitung ulang oleh server.';
    }

    const onSuccess = Boolean(els.cartStepSuccess) && !els.cartStepSuccess.classList.contains('hidden');
    if (!hasItems && !onSuccess) setCartStep('cart');
  };

  /** Active manual destinations. A pre-0.38 project just hides the block. */
  const renderPaymentChannels = ({ channels, selectedId, supported }) => {
    const list = (Array.isArray(channels) ? channels : [])
      .map(normalizePaymentChannel)
      .filter(Boolean);

    if (els.checkoutChannels) {
      els.checkoutChannels.classList.toggle('hidden', !supported);
    }
    if (!supported || !els.checkoutChannelList || !els.checkoutChannelEmpty) {
      els.checkoutChannelEmpty?.classList.add('hidden');
      return;
    }

    els.checkoutChannelEmpty.classList.toggle('hidden', list.length > 0);
    els.checkoutChannelList.classList.toggle('hidden', list.length === 0);

    if (!els.tplPaymentChannel) return;
    const fragment = document.createDocumentFragment();
    list.forEach((channel) => {
      const node = els.tplPaymentChannel.content.firstElementChild.cloneNode(true);
      const find = (selector) => node.querySelector(selector);
      node.dataset.channelId = channel.id;

      const radio = find('[data-channel-radio]');
      radio.value = channel.id;
      radio.checked = channel.id === selectedId;
      radio.setAttribute('aria-label', `Pilih ${channel.label}`);

      find('[data-channel-label]').textContent = channel.label;
      find('[data-channel-kind]').textContent = paymentChannelKindLabel(channel);

      const detail = find('[data-channel-detail]');
      const detailText = channel.kind === PAYMENT_CHANNEL_KINDS.QRIS
        ? ''
        : formatPaymentChannel(channel);
      detail.textContent = detailText;
      detail.classList.toggle('hidden', !detailText);

      find('[data-channel-instructions]').textContent = paymentChannelInstructions(channel);

      const qr = find('[data-channel-qr]');
      if (qr && channel.qrImageUrl) {
        qr.alt = `QRIS ${channel.label}`;
        qr.src = channel.qrImageUrl;
        qr.classList.remove('hidden');
      }

      // One action per kind: a bank copies the whole account line, an e-wallet
      // copies just the number (that is what a wallet app pastes), and a QRIS
      // row saves the image instead.
      const copy = find('[data-copy-channel]');
      const download = find('[data-download-qr]');
      if (channel.kind === PAYMENT_CHANNEL_KINDS.QRIS) {
        copy?.classList.add('hidden');
        if (download && channel.qrImageUrl) {
          download.dataset.downloadQr = channel.qrImageUrl;
          download.dataset.qrLabel = channel.label;
          download.classList.remove('hidden');
        }
      } else if (copy) {
        const wallet = channel.kind === PAYMENT_CHANNEL_KINDS.EWALLET;
        const copyText = wallet ? channel.accountNumber : formatPaymentChannel(channel);
        copy.classList.toggle('hidden', !copyText);
        copy.dataset.copyChannel = copyText;
        copy.dataset.copyMessage = wallet ? 'Nomor e-wallet disalin.' : 'Detail pembayaran disalin.';
        copy.setAttribute('aria-label', wallet ? `Salin nomor e-wallet ${channel.label}` : `Salin ${channel.label}`);
      }

      fragment.append(node);
    });
    els.checkoutChannelList.replaceChildren(fragment);
  };

  const renderCheckoutSummary = (summary) => {
    if (els.coTotal) els.coTotal.textContent = formatRupiah(summary.grandTotal);
    if (els.coDue) els.coDue.textContent = formatRupiah(summary.due);
    if (els.coRemaining) els.coRemaining.textContent = formatRupiah(summary.remaining);
    if (els.payDpAmount) els.payDpAmount.textContent = formatRupiah(summary.dpPreview);
    if (els.payDpRemaining) els.payDpRemaining.textContent = formatRupiah(summary.dpPreviewRemaining);
    if (els.payFullAmount) els.payFullAmount.textContent = formatRupiah(summary.grandTotal);
    if (els.payDp) els.payDp.checked = summary.scheme === PAYMENT.DP;
    if (els.payFull) els.payFull.checked = summary.scheme === PAYMENT.FULL;
  };

  const setCheckoutPending = (pending) => {
    const busy = Boolean(pending);
    if (els.checkoutSubmit) {
      els.checkoutSubmit.disabled = busy;
      els.checkoutSubmit.setAttribute('aria-busy', String(busy));
      els.checkoutSubmit.querySelector('[data-submit-spinner]')?.classList.toggle('hidden', !busy);
      const label = els.checkoutSubmit.querySelector('[data-submit-label]');
      if (label) label.textContent = busy ? 'Memproses pesanan…' : 'Buat Pesanan';
    }
    if (els.checkoutBack) els.checkoutBack.disabled = busy;
  };

  const showCheckoutError = (message) => {
    const text = String(message ?? '').trim();
    if (els.checkoutError) els.checkoutError.hidden = !text;
    els.checkoutError?.classList.toggle('hidden', !text);
    if (els.checkoutErrorText) els.checkoutErrorText.textContent = text;
  };

  const clearCheckoutError = () => showCheckoutError('');

  const resetCheckoutForm = () => {
    els.cartStepCheckout?.reset();
    if (els.coCourier) delete els.coCourier.dataset.userChosen;
    renderCourierHint();
    clearCheckoutError();
    setCheckoutPending(false);
  };

  /**
   * Terms are site copy, not catalogue data: when the admin has not written
   * any, the consent block is hidden and checkout does not require it. The text
   * is painted as textContent; `whitespace-pre-line` keeps the admin's line
   * breaks without turning anything into markup.
   */
  const renderTerms = (text) => {
    const value = String(text ?? '').trim();
    const version = termsVersion(value);
    if (els.termsDialogBody) els.termsDialogBody.textContent = value;
    els.checkoutTerms?.classList.toggle('hidden', !value);
    if (els.coTerms && els.checkoutTerms?.dataset.termsVersion !== version) {
      els.coTerms.checked = false;
    }
    if (els.checkoutTerms) els.checkoutTerms.dataset.termsVersion = version;
  };

  const buildOrderConfirmationLink = (digits, order, trip) => {
    const city = String(trip?.destination_city ?? '').trim();
    const isFull = order.scheme === PAYMENT.FULL;
    const header = city
      ? `Halo Admin Jastip (${city}), saya sudah membuat pesanan dan ingin konfirmasi pembayaran.`
      : 'Halo Admin, saya sudah membuat pesanan dan ingin konfirmasi pembayaran.';

    const rows = order.items.map((item, index) => {
      const parts = [
        `${index + 1}. ${item.name}`,
        `   ${item.qty} x ${formatRupiah(item.unitTotal)} = ${formatRupiah(item.lineTotal)}`,
      ];
      if (item.store) parts.push(`   Toko: ${item.store}`);
      if (item.notes) parts.push(`   Catatan: ${item.notes}`);
      return parts.join('\n');
    });

    const paymentLines = isFull
      ? [`Lunas 100%: ${formatRupiah(order.due)}`, 'Sisa pelunasan: Rp 0']
      : [
          `DP ${PAYMENT.DP_PERCENTAGE}%: ${formatRupiah(order.due)}`,
          `Sisa pelunasan: ${formatRupiah(order.remaining)}`,
        ];

    const channel = normalizePaymentChannel(order.paymentChannel);
    const destinationLines = channel
      ? [
          `Metode pembayaran: ${formatPaymentChannel(channel)}`,
          paymentChannelInstructions(channel),
          ...(channel.kind === PAYMENT_CHANNEL_KINDS.QRIS && channel.qrImageUrl
            ? [`Gambar QRIS: ${channel.qrImageUrl}`]
            : []),
        ]
      : ['Transfer ke: rekening admin'];

    const closing = isFull
      ? `Saya akan transfer LUNAS sebesar ${formatRupiah(order.due)} dan mengirim bukti transfernya. Terima kasih.`
      : `Saya akan transfer DP sebesar ${formatRupiah(order.due)} dan mengirim bukti transfernya. Terima kasih.`;

    const message = [
      header,
      '',
      `Kode Pesanan: ${order.code}`,
      `Nama: ${order.customerName}`,
      `Kurir: ${order.courier}`,
      '',
      'Rincian pesanan:',
      ...rows,
      '',
      `Grand total: ${formatRupiah(order.total)}`,
      ...paymentLines,
      ...destinationLines,
      '',
      closing,
    ].join('\n');

    return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
  };

  /* -------------------------------------------------------- copy order code */
  const resetCopyButton = () => {
    const button = els.successCopy;
    if (!button) return;
    const label = button.querySelector('span');
    const icon = button.querySelector('i');
    if (label) label.textContent = 'Salin kode';
    if (icon) icon.className = 'fa-regular fa-copy';
  };

  const copyOrderCode = async () => {
    const code = (els.successCode?.textContent ?? '').trim();
    if (!code || code === '—') return;

    const copied = await copyTextToClipboard(code);
    if (!copied) {
      showToast(`Tidak bisa menyalin otomatis. Salin manual: ${code}`, 'info');
      return;
    }

    const label = els.successCopy?.querySelector('span');
    const icon = els.successCopy?.querySelector('i');
    if (label) label.textContent = 'Tersalin';
    if (icon) icon.className = 'fa-solid fa-check';
    window.clearTimeout(copyResetTimer);
    copyResetTimer = window.setTimeout(resetCopyButton, 2000);
    showToast('Kode pesanan disalin.', 'success');
  };

  const resetPaymentCopyButton = (button) => {
    if (!button?.isConnected) return;
    const label = button.querySelector('span');
    const icon = button.querySelector('i');
    if (label) label.textContent = 'Salin';
    if (icon) icon.className = 'fa-regular fa-copy';
  };

  const copyPaymentDetail = async (button, text, message = 'Detail pembayaran disalin.') => {
    const value = String(text ?? '').trim();
    if (!button || !value) return;

    const copied = await copyTextToClipboard(value);
    if (!copied) {
      showToast(`Tidak bisa menyalin otomatis. Salin manual: ${value}`, 'info');
      return;
    }

    const label = button.querySelector('span');
    const icon = button.querySelector('i');
    if (label) label.textContent = 'Tersalin';
    if (icon) icon.className = 'fa-solid fa-check';
    window.clearTimeout(Number(button.dataset.resetTimer) || 0);
    button.dataset.resetTimer = String(window.setTimeout(() => resetPaymentCopyButton(button), 2000));
    showToast(message, 'success');
  };

  /** Waits for the save and says which of the three endings happened. */
  const downloadPaymentQr = async (button, url, label) => {
    if (!button || button.dataset.busy === '1') return;
    button.dataset.busy = '1';
    const text = button.querySelector('span');
    const icon = button.querySelector('i');
    const originalText = text?.textContent ?? 'Unduh QRIS';
    const originalIcon = icon?.className ?? 'fa-solid fa-download mr-1';
    if (text) text.textContent = 'Menyiapkan…';
    if (icon) icon.className = 'fa-solid fa-spinner fa-spin mr-1';

    const result = await downloadQrImage(url, label);

    if (text) text.textContent = originalText;
    if (icon) icon.className = originalIcon;
    delete button.dataset.busy;

    if (result === 'downloaded') showToast('Gambar QRIS diunduh.', 'success');
    else if (result === 'opened') showToast('Gambar QRIS dibuka di tab baru. Simpan dari sana ya.', 'info');
    else showToast('Gambar QRIS tidak bisa diunduh. Minta admin mengirim gambarnya lewat WhatsApp.', 'error');
  };

  /**
   * The destination the buyer just chose, repeated on the success screen: the
   * order code lives in a WhatsApp chat people close, but they still have to
   * pay now. Same three actions as the checkout card.
   */
  const renderSuccessPayment = (channel) => {
    const card = els.successPay;
    if (!card) return;

    const value = normalizePaymentChannel(channel);
    card.classList.toggle('hidden', !value);
    if (!value) return;

    const wallet = value.kind === PAYMENT_CHANNEL_KINDS.EWALLET;
    const qr = value.kind === PAYMENT_CHANNEL_KINDS.QRIS;
    const detail = qr ? '' : formatPaymentChannel(value);
    if (els.successPayDetail) {
      els.successPayDetail.textContent = detail;
      els.successPayDetail.classList.toggle('hidden', !detail);
    }
    if (els.successPayInstructions) {
      els.successPayInstructions.textContent = paymentChannelInstructions(value);
    }

    const qrImage = qr ? safeImageUrl(value.qrImageUrl) : '';
    if (els.successPayQr) {
      els.successPayQr.classList.toggle('hidden', !qrImage);
      if (qrImage) {
        els.successPayQr.src = qrImage;
        els.successPayQr.alt = `QRIS ${value.label}`;
      } else {
        els.successPayQr.removeAttribute('src');
      }
    }

    const copy = els.successPayCopy;
    if (copy) {
      const copyText = qrImage ? '' : (wallet ? value.accountNumber : formatPaymentChannel(value));
      copy.classList.toggle('hidden', !copyText);
      copy.dataset.copyChannel = copyText;
      copy.dataset.copyMessage = wallet ? 'Nomor e-wallet disalin.' : 'Detail pembayaran disalin.';
      copy.setAttribute('aria-label', wallet ? 'Salin nomor e-wallet' : 'Salin detail pembayaran');
    }

    const download = els.successPayDownload;
    if (download) {
      download.classList.toggle('hidden', !qrImage);
      download.dataset.downloadQr = qrImage;
      download.dataset.qrLabel = value.label;
      download.setAttribute('aria-label', 'Unduh gambar QRIS');
    }
  };

  const renderSuccess = (order, trip) => {
    resetCopyButton();
    if (els.successCode) els.successCode.textContent = order.code || '—';
    if (els.successTrack) {
      els.successTrack.href = order.code ? `cek.html?kode=${encodeURIComponent(order.code)}` : 'cek.html';
    }
    if (els.successTotal) els.successTotal.textContent = formatRupiah(order.total);
    if (els.successDue) els.successDue.textContent = formatRupiah(order.due);
    if (els.successRemaining) els.successRemaining.textContent = formatRupiah(order.remaining);

    const digits = normalizePhoneId(trip?.admin_whatsapp);
    const canConfirm = isValidWaNumber(trip?.admin_whatsapp);

    const windowMinutes = Math.trunc(Number(trip?.pending_dp_expiry_minutes) || 0);
    if (els.successDeadline) {
      els.successDeadline.classList.toggle('hidden', windowMinutes <= 0);
      if (els.successDeadlineText && windowMinutes > 0) {
        const verb = order.scheme === PAYMENT.FULL ? 'Selesaikan pembayaran' : 'Bayar DP';
        els.successDeadlineText.textContent =
          `${verb} dalam ${formatDurationId(windowMinutes)} atau pesanan otomatis dibatalkan dan stok dilepas.`;
      }
    }

    if (els.successWa) {
      if (canConfirm) {
        els.successWa.href = buildOrderConfirmationLink(digits, order, trip);
        els.successWa.classList.remove('pointer-events-none', 'opacity-50');
        els.successWa.removeAttribute('aria-disabled');
      } else {
        els.successWa.removeAttribute('href');
        els.successWa.classList.add('pointer-events-none', 'opacity-50');
        els.successWa.setAttribute('aria-disabled', 'true');
      }
    }
    renderSuccessPayment(order.paymentChannel);

    if (els.successWaNote) {
      const channel = normalizePaymentChannel(order.paymentChannel);
      els.successWaNote.textContent = canConfirm
        ? `${channel ? `Pembayaran via ${channel.label}. ` : ''}Ringkasan pesanan otomatis terisi di WhatsApp.`
        : 'Nomor WhatsApp admin belum diatur. Hubungi admin lewat kanal lain.';
    }
  };

  /* --------------------------------------------------------------- toasts */
  const showToast = (message, variant = 'success') => {
    if (!els.toastRegion || !message) return;

    const iconClass = TOAST_STYLES[variant] ?? TOAST_STYLES.info;
    const toast = document.createElement('div');
    toast.className =
      'flex w-full max-w-sm translate-y-2 items-start gap-2.5 rounded-2xl bg-white px-4 py-3 text-sm font-medium text-slate-700 opacity-0 shadow-lg ring-1 ring-slate-200 transition-all duration-300';

    const icon = document.createElement('i');
    icon.className = `fa-solid ${iconClass} mt-0.5`;
    icon.setAttribute('aria-hidden', 'true');

    const text = document.createElement('p');
    text.className = 'flex-1 leading-snug';
    text.textContent = message; // never innerHTML

    toast.append(icon, text);
    els.toastRegion.append(toast);

    while (els.toastRegion.children.length > 3) {
      els.toastRegion.firstElementChild?.remove();
    }

    window.requestAnimationFrame(() => toast.classList.remove('translate-y-2', 'opacity-0'));
    window.setTimeout(() => {
      toast.classList.add('translate-y-2', 'opacity-0');
      window.setTimeout(() => toast.remove(), 320);
    }, 3200);
  };

  /* ---------------------------------------------------------------- drawer */
  const isCartOpen = () => Boolean(els.cartDrawer) && !els.cartDrawer.hasAttribute('inert');

  /** Keep the page behind the modal out of the tab order and the a11y tree. */
  const setPageInert = (inert) => {
    const keep = new Set([els.cartDrawer, els.cartBackdrop, els.termsDialog, els.toastRegion]);
    [...document.body.children].forEach((node) => {
      if (keep.has(node) || node.tagName === 'SCRIPT') return;
      if (inert) node.setAttribute('inert', '');
      else node.removeAttribute('inert');
    });
  };

  const openCart = () => {
    if (!els.cartDrawer || isCartOpen()) return;
    lastFocusedElement = document.activeElement;
    els.cartBackdrop.classList.remove('hidden');
    els.cartDrawer.classList.remove('translate-x-full');
    els.cartDrawer.removeAttribute('inert');
    els.cartButton?.setAttribute('aria-expanded', 'true');
    document.body.classList.add('overflow-hidden', 'cart-open');
    setPageInert(true);
    window.setTimeout(() => els.cartDrawer.querySelector('[data-cart-close]')?.focus(), 50);
  };

  const closeCart = () => {
    if (!els.cartDrawer || !isCartOpen()) return;
    els.cartDrawer.classList.add('translate-x-full');
    els.cartDrawer.setAttribute('inert', '');
    els.cartBackdrop.classList.add('hidden');
    els.cartButton?.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('overflow-hidden', 'cart-open');
    setPageInert(false);
    if (lastFocusedElement instanceof HTMLElement) lastFocusedElement.focus();
  };

  const trapFocus = (event) => {
    if (event.key !== 'Tab' || !isCartOpen()) return;
    // Hidden steps stay in the DOM, so the selector alone would include their
    // controls and the trap would think a hidden button is the last stop.
    const focusables = [...els.cartDrawer.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), ' +
        'select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )].filter((node) => node.getClientRects().length > 0);
    if (focusables.length === 0) return;

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return {
    els,
    cacheElements,
    renderBanner,
    renderTripCountdown,
    renderCategories,
    syncCategories,
    syncSearch,
    renderProducts,
    renderCart,
    setCartStep,
    fillCouriers,
    renderCourierHint,
    renderCheckoutSummary,
    renderPaymentChannels,
    setCheckoutPending,
    showCheckoutError,
    clearCheckoutError,
    resetCheckoutForm,
    renderTerms,
    renderSuccess,
    copyOrderCode,
    copyPaymentDetail,
    downloadPaymentQr,
    showToast,
    openCart,
    closeCart,
    isCartOpen,
    trapFocus,
  };
})();

/* ==========================================================================
 * 4. APP (wiring)
 * ==========================================================================*/
const App = (() => {
  const render = (state) => {
    const visible = Store.getVisibleProducts();
    const tripOpen = Store.isTripOpen();
    UI.syncCategories(state.category);
    UI.renderBanner({ status: state.status, trip: state.trip, tripOpen, tripError: state.tripError });
    UI.renderProducts({
      status: state.status,
      products: visible,
      totalCount: state.products.length,
      errorMessage: state.errorMessage,
      searchTerm: state.search,
      tripOpen,
    });
    UI.renderCart(Store.getCartSummary(), state.trip, tripOpen);
    if (state.paymentChannelsSupported) {
      UI.renderPaymentChannels({
        channels: state.paymentChannels,
        selectedId: state.selectedChannelId,
        supported: true,
      });
    } else {
      UI.renderPaymentChannels({ channels: [], selectedId: '', supported: false });
    }
  };

  /**
   * The window closes on its own: the RPC starts rejecting orders the moment
   * `close_date` passes, but a page left open keeps advertising an open PO
   * until something re-renders. The same tick keeps the countdown honest;
   * the full banner repaint only happens when the open/closed answer flips.
   */
  const tripWatch = { timer: 0, open: null };

  const watchTripWindow = () => {
    const state = Store.getState();
    UI.renderTripCountdown(state.trip);
    const open = Store.isTripOpen();
    if (tripWatch.open === open) return;
    tripWatch.open = open;
    render(state);
  };

  /** A timer for the exact deadline; the interval covers sleep and clock drift. */
  const armTripWatch = () => {
    const trip = Store.getState().trip;
    tripWatch.open = Store.isTripOpen();
    window.clearTimeout(tripWatch.timer);
    const ms = msUntilTripClose(trip);
    if (ms !== null && ms <= 2_147_000_000) tripWatch.timer = window.setTimeout(watchTripWindow, ms + 250);
  };

  const load = async () => {
    Store.setState({ status: 'loading', errorMessage: '' });

    // Quota is deducted when an order is created, so unpaid orders can pin
    // stock until someone cancels them. Ask the server to release whatever has
    // expired before reading the catalog — otherwise the shop advertises
    // "Stok habis" for stock it would happily sell.
    try {
      await ApiService.releaseExpiredOrders();
    } catch (error) {
      console.warn('[App] release_expired_orders failed', error);
    }

    const [tripResult, productsResult, categoriesResult, couriersResult, channelsResult] = await Promise.allSettled([
      ApiService.fetchTripSettings(),
      ApiService.fetchProducts(),
      ApiService.fetchCategories(),
      ApiService.fetchCouriers(),
      ApiService.fetchPaymentChannels(),
    ]);

    // The trip is set before the courier menu is filled: the admin's default
    // courier lives on that row, so filling first would preselect the built-in.
    const trip = tripResult.status === 'fulfilled' ? tripResult.value : null;
    const tripError = tripResult.status === 'rejected';
    const products = productsResult.status === 'fulfilled' ? productsResult.value : [];
    const channelResult = channelsResult.status === 'fulfilled'
      ? channelsResult.value
      : { channels: [], supported: false };

    // Set this before Store.setState() notifies the renderer: every date in the
    // banner uses the shared formatter, and the close date is a trip-local clock.
    setDisplayTimezone(trip?.admin_timezone);

    // The two lists are presentation only: a failed request keeps the built-in
    // menu rather than blocking the catalogue.
    Store.setState({
      categories: categoriesResult.status === 'fulfilled'
        ? [{ value: 'all', label: 'Semua' }, ...categoriesResult.value]
        : CATEGORIES,
      couriers: couriersResult.status === 'fulfilled' ? couriersResult.value : COURIERS,
      paymentChannels: channelResult.channels,
      paymentChannelsSupported: channelResult.supported,
      trip,
      tripError,
    });
    UI.renderCategories();
    UI.fillCouriers();

    // The footer and the terms are site copy, not catalogue data: paint them
    // even when the catalogue request failed.
    renderFooterTagline(trip?.footer_tagline);
    applyBranding(trip?.branding, { city: trip?.destination_city });
    UI.renderTerms(trip?.terms_text);

    if (productsResult.status === 'rejected') {
      const message =
        productsResult.reason?.message ?? 'Katalog gagal dimuat. Periksa koneksi lalu coba lagi.';
      Store.setState({ status: 'error', errorMessage: message, trip, tripError });
      return;
    }

    Store.applyDefaultScheme(trip?.default_payment_scheme);
    Store.applyDefaultPaymentChannel(trip?.default_payment_channel);
    Store.setState({ status: 'ready', trip, products, errorMessage: '', tripError });
    Store.pruneCart();
    armTripWatch();

    if (tripResult.status === 'rejected') {
      UI.showToast(
        tripResult.reason?.message ?? 'Informasi trip gagal dimuat, sebagian data mungkin tidak lengkap.',
        'error',
      );
    }
  };

  const addToCart = (productId) => {
    const result = Store.addToCart(productId);
    UI.showToast(result.message, result.ok ? 'success' : 'error');
  };

  const changeQty = (productId, delta) => {
    const result = Store.changeQty(productId, delta);
    if (!result.ok && result.message) UI.showToast(result.message, 'error');
  };

  const removeFromCart = (productId) => {
    Store.removeFromCart(productId);
    UI.showToast('Produk dihapus dari keranjang.', 'info');
  };

  /* ------------------------------------------------------------- checkout */
  let isSubmitting = false;

  const ORDER_ERROR_MESSAGES = {
    VALIDATION_ERROR: 'Data pesanan belum lengkap atau tidak valid. Periksa kembali isianmu.',
    TRIP_NOT_CONFIGURED: 'Trip belum dikonfigurasi admin. Coba lagi nanti.',
    TRIP_CLOSED: 'PO untuk trip ini sudah ditutup.',
    PRODUCT_NOT_FOUND: 'Salah satu produk sudah tidak tersedia. Keranjang sudah diperbarui.',
    OUT_OF_STOCK: 'Stok salah satu produk tidak lagi mencukupi. Kuota sudah diperbarui, sesuaikan jumlahnya.',
    PAYMENT_CHANNEL_NOT_FOUND: 'Metode pembayaran yang dipilih sudah tidak tersedia. Pilih metode lain.',
    PAYMENT_CHANNEL_INACTIVE: 'Metode pembayaran yang dipilih sudah tidak aktif. Pilih metode lain.',
    ORDER_CODE_FAILED: 'Gagal membuat kode pesanan. Coba lagi.',
    INTERNAL_ERROR: 'Terjadi kesalahan di server. Coba beberapa saat lagi.',
  };

  const currentStep = () => {
    if (UI.els.cartStepSuccess && !UI.els.cartStepSuccess.classList.contains('hidden')) return 'success';
    if (UI.els.cartStepCheckout && !UI.els.cartStepCheckout.classList.contains('hidden')) return 'checkout';
    return 'cart';
  };

  const mapOrderError = (error) => {
    const hint = String(error?.hint ?? '');
    if (ORDER_ERROR_MESSAGES[hint]) return ORDER_ERROR_MESSAGES[hint];
    if (error?.name === 'OrderError' && error.code === '42501') {
      return 'Pesanan ditolak server. Muat ulang halaman lalu coba lagi.';
    }
    if (error?.name === 'TypeError' || /fetch|network/i.test(String(error?.message ?? ''))) {
      return 'Koneksi ke server gagal. Periksa internetmu lalu coba lagi.';
    }
    return 'Pesanan gagal dibuat. Coba beberapa saat lagi.';
  };

  /** Mirrors the RPC constraints so the customer gets feedback before the round trip. */
  const readCheckoutForm = () => {
    const name = String(UI.els.coName?.value ?? '').replace(/\s+/g, ' ').trim();
    const wa = String(UI.els.coWa?.value ?? '').trim();
    const address = String(UI.els.coAddress?.value ?? '').replace(/\s+/g, ' ').trim();
    const courier = String(UI.els.coCourier?.value ?? '').trim();
    const termsText = String(Store.getState().trip?.terms_text ?? '').trim();
    const termsAccepted = Boolean(UI.els.coTerms?.checked);
    const state = Store.getState();
    const channels = state.paymentChannelsSupported ? state.paymentChannels : [];
    const channel = channels.length > 0 ? Store.getSelectedPaymentChannel() : null;

    if (name.length < 3 || name.length > 100) {
      return { ok: false, message: 'Nama lengkap harus 3-100 karakter.', focus: 'co-name' };
    }
    if (!isValidWaNumber(wa)) {
      return { ok: false, message: 'Nomor WhatsApp tidak valid. Gunakan format 08… atau 628….', focus: 'co-wa' };
    }
    if (address.length < 10 || address.length > 400) {
      return { ok: false, message: 'Alamat pengiriman harus 10-400 karakter.', focus: 'co-address' };
    }
    if (!Store.getState().couriers.some((option) => option.value === courier)) {
      return { ok: false, message: 'Pilih kurir pengiriman.', focus: 'co-courier' };
    }
    if (channels.length > 0 && !channel) {
      return { ok: false, message: 'Pilih metode pembayaran.' };
    }
    if (termsText && !termsAccepted) {
      return { ok: false, message: 'Harap centang persetujuan Syarat & Ketentuan. Pastikan sudah membacanya.', focus: 'co-terms' };
    }

    return {
      ok: true,
      values: {
        name, wa: normalizePhoneId(wa), address, courier, termsText, termsAccepted,
        channelId: channel?.id ?? '',
      },
    };
  };

  const refreshProducts = async () => {
    try {
      const products = await ApiService.fetchProducts();
      Store.setState({ products });
      Store.pruneCart();
    } catch (error) {
      console.error('[App] refreshProducts failed', error);
    }
  };

  /**
   * The trip switch can be flipped or the schedule can pass while this tab is
   * open. A server-side TRIP_CLOSED is the first news we get, so re-read the
   * row before leaving a banner that still advertises an open PO.
   */
  const refreshTrip = async () => {
    try {
      const trip = await ApiService.fetchTripSettings();
      setDisplayTimezone(trip?.admin_timezone);
      Store.setState({ trip, tripError: false });
      UI.fillCouriers();
      renderFooterTagline(trip?.footer_tagline);
      applyBranding(trip?.branding, { city: trip?.destination_city });
      UI.renderTerms(trip?.terms_text);
      Store.applyDefaultScheme(trip?.default_payment_scheme);
      Store.applyDefaultPaymentChannel(trip?.default_payment_channel);
      armTripWatch();
    } catch (error) {
      console.warn('[App] refreshTrip failed', error);
    }
  };

  const goToCheckout = () => {
    const summary = Store.getCartSummary();
    if (summary.lines.length === 0) return;
    if (!Store.isTripOpen()) {
      UI.showToast('PO sudah ditutup, pesanan baru tidak bisa dibuat.', 'error');
      return;
    }
    UI.renderCheckoutSummary(summary);
    UI.clearCheckoutError();
    UI.setCartStep('checkout');
    window.setTimeout(() => UI.els.coName?.focus(), 60);
  };

  const handleCheckoutSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting) return; // guards double submits

    const summary = Store.getCartSummary();
    if (summary.lines.length === 0) {
      UI.showCheckoutError('Keranjangmu masih kosong.');
      return;
    }
    if (!Store.isTripOpen()) {
      UI.showCheckoutError('PO untuk trip ini sudah ditutup.');
      return;
    }

    const form = readCheckoutForm();
    if (!form.ok) {
      UI.showCheckoutError(form.message);
      document.getElementById(form.focus)?.focus();
      return;
    }

    isSubmitting = true;
    UI.clearCheckoutError();
    UI.setCheckoutPending(true);

    // Snapshot the lines: the cart is cleared as soon as the RPC succeeds.
    const items = summary.lines.map((line) => ({
      name: String(line.product.name ?? '').trim() || 'Produk',
      store: String(line.product.store_location ?? '').trim(),
      qty: line.qty,
      notes: line.notes,
      unitTotal: line.unitTotal,
      lineTotal: line.lineTotal,
    }));

    try {
      const payload = {
        customer_name: form.values.name,
        customer_wa: form.values.wa,
        shipping_address: form.values.address,
        courier: form.values.courier,
        payment_scheme: summary.scheme,
        items: summary.lines.map((line) => ({
          product_id: line.product.id,
          quantity: line.qty,
          notes: line.notes,
        })),
      };
      if (form.values.channelId) payload.payment_channel_id = form.values.channelId;
      // Only an order that actually accepted terms carries a version. The RPC
      // records it for the audit trail but does not require it, so a cached
      // pre-0.17 client is never locked out.
      if (form.values.termsText) {
        payload.terms_accepted = true;
        payload.terms_version = termsVersion(form.values.termsText);
      }

      const result = await ApiService.submitOrder(payload);

      const order = {
        code: String(result?.order_code ?? '').trim(),
        total: Math.max(0, Math.trunc(Number(result?.total_amount) || 0)),
        due: Math.max(0, Math.trunc(Number(result?.dp_amount) || 0)),
        remaining: Math.max(0, Math.trunc(Number(result?.remaining_amount) || 0)),
        scheme: result?.payment_scheme === PAYMENT.FULL ? PAYMENT.FULL : PAYMENT.DP,
        paymentChannel: normalizePaymentChannel(result?.payment_channel)
          ?? Store.getSelectedPaymentChannel(),
        customerName: String(result?.customer_name ?? form.values.name).trim(),
        courier: form.values.courier,
        items,
      };

      UI.setCartStep('success'); // before clearCart, so the empty-cart guard leaves us here
      Store.clearCart();
      UI.renderSuccess(order, Store.getState().trip);
      UI.showToast(`Pesanan ${order.code || ''} berhasil dibuat.`.trim(), 'success');
      window.setTimeout(() => UI.els.successWa?.focus(), 60);

      await refreshProducts();
    } catch (error) {
      UI.showCheckoutError(mapOrderError(error));
      const hint = String(error?.hint ?? '');
      if (['OUT_OF_STOCK', 'PRODUCT_NOT_FOUND'].includes(hint)) {
        await refreshProducts();
      } else if (['TRIP_CLOSED', 'TRIP_NOT_CONFIGURED'].includes(hint)) {
        await Promise.all([refreshProducts(), refreshTrip()]);
      }
    } finally {
      isSubmitting = false;
      UI.setCheckoutPending(false);
    }
  };

  let cancelPendingSearch = () => {};

  const resetFilters = () => {
    cancelPendingSearch();
    Store.setCategory('all');
    Store.setSearch('');
    UI.syncSearch('');
    UI.els.searchInput?.focus();
  };

  const bindEvents = () => {
    const { els } = UI;

    // category chips (event delegation — chips are rendered dynamically)
    els.categoryFilters?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-category]');
      if (button) Store.setCategory(button.dataset.category);
    });

    // search
    const applySearch = debounce((value) => Store.setSearch(value), CONFIG.SEARCH_DEBOUNCE_MS);
    cancelPendingSearch = applySearch.cancel;
    els.searchInput?.addEventListener('input', (event) => {
      const value = event.target.value;
      els.searchClear?.classList.toggle('hidden', value.length === 0);
      applySearch(value);
    });
    els.searchInput?.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && els.searchInput.value) {
        event.preventDefault();
        cancelPendingSearch();
        els.searchInput.value = '';
        els.searchClear?.classList.add('hidden');
        Store.setSearch('');
      }
    });
    els.searchClear?.addEventListener('click', () => {
      cancelPendingSearch();
      els.searchInput.value = '';
      els.searchClear.classList.add('hidden');
      Store.setSearch('');
      els.searchInput.focus();
    });

    // states
    els.emptyReset?.addEventListener('click', resetFilters);
    els.errorRetry?.addEventListener('click', () => {
      load();
    });

    // cart drawer
    els.cartButton?.addEventListener('click', () => {
      if (currentStep() === 'success') {
        UI.resetCheckoutForm();
        UI.setCartStep('cart');
      }
      UI.openCart();
    });
    document.querySelectorAll('[data-cart-close]').forEach((node) => {
      node.addEventListener('click', () => UI.closeCart());
    });
    document.addEventListener('keydown', (event) => {
      // The terms dialog owns Escape and focus while it is open.
      if (UI.els.termsDialog?.open) return;
      if (event.key === 'Escape') UI.closeCart();
      UI.trapFocus(event);
    });

    // Terms: read first, then consent. "Saya sudah membaca" ticks the box so the
    // buyer does not have to hunt for it after closing the dialog.
    els.termsOpen?.addEventListener('click', () => {
      if (els.termsDialog && !els.termsDialog.open) els.termsDialog.showModal?.();
    });
    els.termsClose?.addEventListener('click', () => els.termsDialog?.close?.());
    els.termsAccept?.addEventListener('click', () => {
      if (els.coTerms) els.coTerms.checked = true;
      els.termsDialog?.close?.();
      UI.clearCheckoutError();
    });

    els.cartItems?.addEventListener('click', (event) => {
      const actionButton = event.target.closest('[data-action]');
      if (!actionButton) return;
      const line = actionButton.closest('[data-id]');
      const productId = line?.dataset?.id;
      if (!productId) return;

      const action = actionButton.dataset.action;
      if (action === 'inc') changeQty(productId, 1);
      else if (action === 'dec') changeQty(productId, -1);
      else if (action === 'remove') removeFromCart(productId);
    });

    els.cartClear?.addEventListener('click', () => {
      Store.clearCart();
      UI.showToast('Keranjang dikosongkan.', 'info');
    });

    // per-item notes — Store.setNote is silent, so the field keeps focus
    els.cartItems?.addEventListener('input', (event) => {
      const input = event.target.closest('[data-notes]');
      if (!input?.dataset.notesFor) return;
      Store.setNote(input.dataset.notesFor, input.value);
    });

    // checkout flow
    els.cartStepCheckout?.addEventListener('input', () => UI.clearCheckoutError());
    els.cartCheckout?.addEventListener('click', goToCheckout);

    // payment choice — two options only; re-render the amounts it changes
    [els.payDp, els.payFull].forEach((input) => {
      input?.addEventListener('change', () => {
        if (!input.checked) return;
        Store.setPaymentScheme(input.value);
        UI.renderCheckoutSummary(Store.getCartSummary());
      });
    });

    els.coCourier?.addEventListener('change', () => {
      els.coCourier.dataset.userChosen = '1';
      UI.renderCourierHint();
    });

    els.checkoutChannelList?.addEventListener('change', (event) => {
      const radio = event.target.closest('[data-channel-radio]');
      if (!radio?.checked) return;
      Store.setPaymentChannel(radio.value);
    });

    // The card is a label, so every action button must stop the click from
    // re-dispatching a radio change.
    els.checkoutChannelList?.addEventListener('click', (event) => {
      const copy = event.target.closest('[data-copy-channel]');
      if (copy) {
        if (!copy.dataset.copyChannel) return;
        event.preventDefault();
        event.stopPropagation();
        UI.copyPaymentDetail(copy, copy.dataset.copyChannel, copy.dataset.copyMessage);
        return;
      }

      const download = event.target.closest('[data-download-qr]');
      if (download) {
        event.preventDefault();
        event.stopPropagation();
        UI.downloadPaymentQr(download, download.dataset.downloadQr, download.dataset.qrLabel);
      }
    });

    els.successPayCopy?.addEventListener('click', (event) => {
      const button = event.currentTarget;
      UI.copyPaymentDetail(button, button.dataset.copyChannel, button.dataset.copyMessage);
    });
    els.successPayDownload?.addEventListener('click', (event) => {
      const button = event.currentTarget;
      UI.downloadPaymentQr(button, button.dataset.downloadQr, button.dataset.qrLabel);
    });

    els.cartStepCheckout?.addEventListener('submit', handleCheckoutSubmit);
    els.checkoutBack?.addEventListener('click', () => {
      UI.clearCheckoutError();
      UI.setCartStep('cart');
      window.setTimeout(() => UI.els.cartCheckout?.focus(), 60);
    });
    els.successClose?.addEventListener('click', () => UI.closeCart());
    els.successCopy?.addEventListener('click', () => UI.copyOrderCode());
  };

  const init = () => {
    UI.cacheElements();
    UI.renderCategories();
    UI.syncSearch('');
    UI.fillCouriers();
    UI.setCartStep('cart');
    bindEvents();
    Store.subscribe(render);
    window.setInterval(watchTripWindow, 15_000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) watchTripWindow();
    });
    load();
  };

  return { init, addToCart, load };
})();

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => App.init(), { once: true });
} else {
  App.init();
}
