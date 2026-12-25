/* ============================================================================
 * js/admin.js — Phase 4 admin panel
 * Loaded after js/config.js. Exposes globals: AdminApi, AdminStore, AdminUI,
 * AdminApp.
 *
 * Modules:
 *   1. AdminApi   — the only place that talks to Supabase
 *   2. AdminStore — session + data snapshot, tiny pub/sub
 *   3. AdminUI    — rendering only, never mutates data
 *   4. AdminApp   — auth flow, event wiring, validation
 *
 * Security notes:
 *   - Only the anon key is used. Every read/write is gated by the RLS policies
 *     in supabase/schema.sql, which grant write access to `authenticated` only.
 *   - Database values are rendered with textContent (or created nodes), never
 *     innerHTML, so product names / customer input can never inject markup.
 *   - The dashboard element keeps the `inert` attribute and is cleared on
 *     sign-out, so an expired session cannot leave PII on screen.
 * ==========================================================================*/

'use strict';

/* ORDER_STATUS_LABELS and statusLabel() live in js/config.js: the storefront's
   "Cek pesanan" page describes the same statuses, and one copy cannot drift.
   ORDER_STATUS_FLOW lives there too, for the same reason: it is the order the
   database enforces in apply_order_status(). */

/** Every value the status filter offers, in workflow order. */
const ORDER_STATUS_ORDER = Object.freeze([...ORDER_STATUS_FLOW, 'CANCELLED']);

/** A finished order is read-only: its stock and payment trail must not be reopened by a stray click. */
const ORDER_STATUS_TERMINAL = Object.freeze(['COMPLETED', 'CANCELLED']);

/** Mirrors the database triggers in 0.19.0; the server is the real gate. */
const BANK_ACCOUNT_LIMIT = 5;
const COURIER_LIMIT = 10;

/* ==========================================================================
 * 1. API (Supabase service)
 * ==========================================================================*/
const AdminApi = (() => {
  let client = null;

  const getClient = () => {
    if (client) return client;
    if (!isConfigReady()) throw new Error('Supabase belum dikonfigurasi di js/config.js.');
    if (!window.supabase?.createClient) {
      throw new Error('Pustaka Supabase gagal dimuat. Periksa koneksi lalu muat ulang halaman.');
    }
    client = window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    });
    return client;
  };

  /* ------------------------------------------------------------------ auth */
  const getSession = async () => {
    const { data, error } = await getClient().auth.getSession();
    if (error) throw error;
    return data?.session ?? null;
  };

  const signIn = async (email, password) => {
    const { data, error } = await getClient().auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data?.session ?? null;
  };

  /**
   * Admin membership, decided by the database. A session alone proves nothing:
   * the `authenticated` role is handed to anyone who signs up, so the panel
   * asks public.is_admin() instead of trusting the session.
   * @returns {Promise<boolean>}
   */
  const isAdmin = async () => {
    const { data, error } = await getClient().rpc('is_admin');
    if (error) throw error;
    return data === true;
  };

  const signOut = async () => {
    const { error } = await getClient().auth.signOut();
    if (error) throw error;
  };

  /** @param {(event: string, session: object|null) => void} handler */
  const onAuthChange = (handler) => {
    const { data } = getClient().auth.onAuthStateChange((event, session) => handler(event, session));
    return data?.subscription ?? null;
  };

  /* ------------------------------------------------------------------ trip */
  // dp_percentage is deliberately absent: pricing is fixed at 50% DP or 100%
  // full inside submit_jastip_order(), so the panel must not offer it.
  const TRIP_COLUMNS_BASE =
    'id, destination_city, is_open, close_date, arrival_estimate, admin_whatsapp, ' +
    'pending_dp_expiry_minutes';
  const TRIP_COLUMNS_NO_SCHEME = `${TRIP_COLUMNS_BASE}, footer_tagline`;
  const TRIP_COLUMNS_NO_TERMS = `${TRIP_COLUMNS_NO_SCHEME}, default_payment_scheme`;
  const TRIP_COLUMNS_NO_TIMEZONE = `${TRIP_COLUMNS_NO_TERMS}, terms_text`;
  const TRIP_COLUMNS_NO_DEFAULT_COURIER = `${TRIP_COLUMNS_NO_TIMEZONE}, admin_timezone`;
  const TRIP_COLUMNS = `${TRIP_COLUMNS_NO_DEFAULT_COURIER}, default_courier`;
  const TRIP_COLUMNS_WITH_BRANDING = `${TRIP_COLUMNS}, branding`;
  const TRIP_COLUMNS_WITH_PAYMENT_CHANNEL = `${TRIP_COLUMNS_WITH_BRANDING}, default_payment_channel`;

  /** Each settings column arrived in its own migration; the form hides it when absent. */
  let taglineSupported = false;
  let schemeSupported = false;
  let termsSupported = false;
  let timezoneSupported = false;
  let defaultCourierSupported = false;
  let brandingSupported = false;
  let paymentChannelSupported = false;
  const supportsTagline = () => taglineSupported;
  const supportsScheme = () => schemeSupported;
  const supportsTerms = () => termsSupported;
  const supportsTimezone = () => timezoneSupported;
  const supportsDefaultCourier = () => defaultCourierSupported;
  const supportsBranding = () => brandingSupported;
  const supportsPaymentChannel = () => paymentChannelSupported;

  /**
   * 0.15.0 landed as one migration: Disiapkan, tracking on Dikirim, editable
   * templates, and the category/courier tables. Three cheap probes decide what
   * the panel may offer — an un-migrated database must show a note instead of
   * letting the operator pick a status its CHECK constraint would reject.
   */
  let features = { tracking: false, templates: false, taxonomy: false, banks: false, tripTimezone: false, orderTimezone: false };
  // The trips/orders timezone columns arrive together in 0.37.0, but each read
  // can fail independently; a positive row from either read wins over a transient
  // probe failure.
  let tripTimezoneSupported = null;
  // 0.23.x order edits are functions, not columns, so they are probed by calling
  // each RPC with a sentinel id: PGRST202/42883 means "not migrated", any other
  // answer means the function exists (P0002 for the sentinel).
  let orderEditFeatures = { details: false, scheme: false, items: false, fees: false, receipts: false, purchaseReceipts: false, settlement: false };
  // The probe is one signal; the order select is the other. Once the select has
  // answered, trust it over a transient probe failure.
  const supportsTracking = () => (trackingColumns === null ? features.tracking : trackingColumns);
  const supportsTemplates = () => features.templates;
  const supportsTaxonomy = () => features.taxonomy;
  const supportsBanks = () => features.banks;
  const supportsTripTimezone = () => (tripTimezoneSupported === null ? features.tripTimezone : tripTimezoneSupported);
  const supportsOrderTimezone = () => (orderTimezoneColumns === null ? features.orderTimezone : orderTimezoneColumns);
  const supportsOrderDetails = () => orderEditFeatures.details;
  const supportsOrderScheme = () => orderEditFeatures.scheme;
  const supportsOrderItems = () => orderEditFeatures.items;
  const supportsOrderFees = () => orderEditFeatures.fees;
  const supportsFeeReceipts = () => orderEditFeatures.receipts;
  const supportsPurchaseReceipts = () => orderEditFeatures.purchaseReceipts;
  const supportsSettlement = () => orderEditFeatures.settlement;

  const probeFeatures = async () => {
    const client = getClient();
    const has = async (table, column) => {
      try {
        const { error } = await client.from(table).select(column).limit(1);
        return !error;
      } catch {
        return false;
      }
    };
    const hasRpc = async (name, params) => {
      try {
        const { error } = await client.rpc(name, params);
        return !(error && (error.code === 'PGRST202' || error.code === '42883'));
      } catch {
        return false;
      }
    };
    const sentinel = '00000000-0000-4000-8000-000000000000';
    const [tracking, templates, taxonomy, banks, tripTimezone, orderTimezone, details, scheme, items, fees, receipts, purchaseReceipts, settlement] = await Promise.all([
      has('orders', 'tracking_number'),
      has('trip_settings', 'message_templates'),
      has('categories', 'id'),
      has('bank_accounts', 'id'),
      has('trips', 'timezone'),
      has('orders', 'trip_timezone'),
      hasRpc('admin_update_order_details', { p_order_id: sentinel, p_patch: {} }),
      hasRpc('admin_set_order_scheme', { p_order_id: sentinel, p_scheme: 'DP' }),
      hasRpc('admin_update_order_items', { p_order_id: sentinel, p_items: [{ product_id: sentinel, quantity: 1 }] }),
      hasRpc('admin_set_order_fees', { p_order_id: sentinel, p_fees: [] }),
      hasRpc('admin_set_order_fee_receipt', {
        p_order_id: sentinel,
        p_fee_id: sentinel,
        p_object_path: `orders/${sentinel}/${sentinel}/probe.jpg`,
        p_mime_type: 'image/jpeg',
        p_byte_size: 1,
        p_signed_url: 'https://example.com/probe',
        p_signed_url_expires_at: '2999-01-01T00:00:00Z',
      }),
      hasRpc('admin_add_order_purchase_receipt', {
        p_order_id: sentinel,
        p_object_path: `orders/${sentinel}/purchases/probe.jpg`,
        p_mime_type: 'image/jpeg',
        p_byte_size: 1,
        p_signed_url: 'https://example.com/probe',
        p_signed_url_expires_at: '2999-01-01T00:00:00Z',
      }),
      hasRpc('admin_settle_order', { p_order_id: sentinel }),
    ]);
    features = { tracking, templates, taxonomy, banks, tripTimezone, orderTimezone };
    orderEditFeatures = { details, scheme, items, fees, receipts, purchaseReceipts, settlement };
    return { ...features, orderEdits: orderEditFeatures };
  };

  /**
   * The Ringkasan aggregate. A missing function is a pre-0.35 database, not an
   * error: the tab shows its migration note and the rest of the panel stays
   * usable. Any other failure propagates so the caller can tell a blip from a
   * schema miss.
   */
  const fetchDashboard = async ({ tripId = null } = {}) => {
    const client = getClient();
    try {
      const { data, error } = await client.rpc('admin_dashboard', { p_trip_id: tripId || null });
      if (error) throw error;
      return { supported: true, data: data ?? null };
    } catch (error) {
      if (error?.code === 'PGRST202' || error?.code === '42883') {
        return { supported: false, data: null };
      }
      throw error;
    }
  };

  /**
   * Reads the settings singleton. One unknown column name rejects the whole
   * select, so this walks back to the oldest list instead of blanking the tab.
   */
  const TRIP_COLUMN_SETS = [
    {
      columns: TRIP_COLUMNS_WITH_PAYMENT_CHANNEL,
      flags: { tagline: true, scheme: true, terms: true, timezone: true, defaultCourier: true, branding: true, paymentChannel: true },
    },
    {
      columns: TRIP_COLUMNS_WITH_BRANDING,
      flags: { tagline: true, scheme: true, terms: true, timezone: true, defaultCourier: true, branding: true, paymentChannel: false },
    },
    {
      columns: TRIP_COLUMNS,
      flags: { tagline: true, scheme: true, terms: true, timezone: true, defaultCourier: true, branding: false },
      warning: 'trip_settings lacks branding — run supabase/migrations/0.30.0-branding-theme.sql',
    },
    {
      columns: TRIP_COLUMNS_NO_DEFAULT_COURIER,
      flags: { tagline: true, scheme: true, terms: true, timezone: true, defaultCourier: false, branding: false },
      warning: 'trip_settings lacks default_courier — run supabase/migrations/0.19.0-bank-holder-courier-limits.sql',
    },
    {
      columns: TRIP_COLUMNS_NO_TIMEZONE,
      flags: { tagline: true, scheme: true, terms: true, timezone: false, defaultCourier: false, branding: false },
      warning: 'trip_settings lacks admin_timezone — run supabase/migrations/0.18.0-admin-timezone-bank-accounts.sql',
    },
    {
      columns: TRIP_COLUMNS_NO_TERMS,
      flags: { tagline: true, scheme: true, terms: false, timezone: false, defaultCourier: false, branding: false },
      warning: 'trip_settings lacks terms_text — run supabase/migrations/0.17.0-terms-consent.sql',
    },
    {
      columns: TRIP_COLUMNS_NO_SCHEME,
      flags: { tagline: true, scheme: false, terms: false, timezone: false, defaultCourier: false, branding: false },
      warning: 'trip_settings lacks default_payment_scheme — run supabase/migrations/0.14.0-default-payment-scheme.sql',
    },
    {
      columns: TRIP_COLUMNS_BASE,
      flags: { tagline: false, scheme: false, terms: false, timezone: false, defaultCourier: false, branding: false },
      warning: 'trip_settings lacks footer_tagline — run supabase/migrations/0.13.0-footer-tagline.sql',
    },
  ];

  const applyTripCapabilities = (flags) => {
    taglineSupported = flags.tagline;
    schemeSupported = flags.scheme;
    termsSupported = flags.terms;
    timezoneSupported = flags.timezone;
    defaultCourierSupported = flags.defaultCourier;
    brandingSupported = flags.branding;
    paymentChannelSupported = Boolean(flags.paymentChannel);
  };

  const fetchTrip = async () => {
    const read = (columns) => getClient()
      .from('trip_settings')
      .select(columns)
      .eq('id', CONFIG.TRIP_SETTINGS_ID)
      .maybeSingle();

    let error = null;
    for (const set of TRIP_COLUMN_SETS) {
      const result = await read(set.columns);
      if (!result.error) {
        applyTripCapabilities(set.flags);
        return result.data ?? null;
      }
      error = result.error;
      // A network blip must not disable a field: only a schema error means the
      // column is really absent.
      if (!isMissingSchema(error)) break;
      if (set.warning) console.warn(`[Admin] ${set.warning}`);
    }
    if (error) throw error;
    return null;
  };

  /** Columns of the trip entity itself (0.11.0), not the trip_settings mirror. */
  const TRIP_LIST_COLUMNS_BASE = 'id, city, close_date, arrival_estimate, is_open, is_active, created_at, archived_at';
  /** 0.37.0 per-trip display zone; the Trips list and pickers format from it. */
  const TRIP_LIST_COLUMNS = `${TRIP_LIST_COLUMNS_BASE}, timezone`;

  /**
   * Reads trip rows with the 0.37.0 timezone column, retrying without it on a
   * pre-0.37 database so the Trips list still loads (just without a zone).
   */
  const readTripRows = async (build) => {
    let result = await build(TRIP_LIST_COLUMNS);
    if (result.error && isMissingSchema(result.error)) {
      tripTimezoneSupported = false;
      result = await build(TRIP_LIST_COLUMNS_BASE);
    } else if (!result.error) {
      tripTimezoneSupported = true;
    }
    return result;
  };

  /** One Trips-list page; the pickers use the same call with a bigger limit. */
  const TRIP_PAGE_SIZE = 10;
  const TRIP_OPTION_LIMIT = 50;

  /** null = not probed yet; true/false = the 0.22.0 RPC answered or is missing. */
  let tripScaling = null;
  const supportsTripScaling = () => tripScaling === true;
  const tripScalingKnown = () => tripScaling !== null;
  const tripScalingMissing = () => tripScaling === false;

  /**
   * One page of trips. The 0.22.0 RPC adds search, counts and a stable active
   * row; an older database falls back to the old unbounded read so the panel
   * still works, just without search/pagination.
   * @returns {Promise<{rows: object[], total: number, scaling: boolean}>}
   */
  const fetchTrips = async ({ search = '', limit = TRIP_OPTION_LIMIT, offset = 0, includeArchived = false } = {}) => {
    const client = getClient();
    if (tripScaling !== false) {
      const { data, error } = await client.rpc('admin_list_trips', {
        p_search: String(search ?? '').trim() || null,
        p_limit: Math.max(1, Math.min(200, Math.trunc(Number(limit) || TRIP_OPTION_LIMIT))),
        p_offset: Math.max(0, Math.trunc(Number(offset) || 0)),
        p_include_archived: Boolean(includeArchived),
      });
      if (!error) {
        tripScaling = true;
        const rows = Array.isArray(data?.rows) ? data.rows : [];
        if (rows.length) {
          tripTimezoneSupported = rows.every((row) => row && 'timezone' in row);
        }
        return { rows, total: Number(data?.total) || rows.length, scaling: true };
      }
      if (!isMissingSchema(error)) throw error;
      tripScaling = false;
    }

    // Pre-0.22 has no server-side paging/search: keep the old unbounded read so
    // the order filter still reaches an old trip. The Trips list says so.
    const { data, error } = await readTripRows((columns) => client
      .from('trips')
      .select(columns)
      .order('created_at', { ascending: false }));
    if (error) throw error;
    const rows = Array.isArray(data) ? data : [];
    return { rows, total: rows.length, scaling: false };
  };

  const fetchTripsByIds = async (ids = []) => {
    const unique = [...new Set(ids.map((id) => String(id ?? '')).filter(Boolean))];
    if (!unique.length) return [];
    const chunks = [];
    for (let index = 0; index < unique.length; index += 100) {
      chunks.push(unique.slice(index, index + 100));
    }
    const results = await Promise.all(chunks.map((chunk) =>
      readTripRows((columns) => getClient().from('trips').select(columns).in('id', chunk))
    ));
    const rows = [];
    for (const { data, error } of results) {
      if (error) throw error;
      rows.push(...(Array.isArray(data) ? data : []));
    }
    return rows;
  };

  const setTripArchived = async (tripId, archived) => {
    const client = getClient();
    if (tripScaling !== false) {
      const { data, error } = await client.rpc('admin_set_trip_archive', {
        p_trip_id: tripId,
        p_archived: Boolean(archived),
      });
      if (!error) return data ?? null;
      if (!isMissingSchema(error)) throw error;
      tripScaling = false;
    }
    const { data, error } = await readTripRows((columns) => client
      .from('trips')
      .update({ archived_at: archived ? new Date().toISOString() : null })
      .eq('id', tripId)
      .select(columns)
      .single());
    if (error) throw error;
    return data;
  };

  /** True when the error means "that table/column/function is not in the schema yet". */
  const SCHEMA_ERROR_CODES = ['42703', '42P01', '42883', 'PGRST200', 'PGRST202', 'PGRST204', 'PGRST205'];
  const isMissingSchema = (error) => SCHEMA_ERROR_CODES.includes(String(error?.code ?? ''));

  /**
   * Saves the whole Trip tab in one transaction (0.11.0). The RPC writes the
   * trip row, the payment window and the trip_settings mirror together; the
   * old direct UPDATE stays as a fallback for a database without the migration,
   * where the panel must keep working even if trips cannot be attributed yet.
   * @param {object} patch trip fields (destination_city, close_date,
   *   arrival_estimate, is_open, pending_dp_expiry_minutes, default_payment_scheme)
   */
  const saveTrip = async (patch) => {
    const tripFields = {
      city: patch.destination_city,
      close_date: patch.close_date ?? null,
      arrival_estimate: patch.arrival_estimate ?? null,
      is_open: Boolean(patch.is_open),
    };
    if (supportsTripTimezone() && patch.timezone) tripFields.timezone = patch.timezone;

    const { default_payment_scheme: scheme, timezone, ...legacyPatch } = patch;

    const { data, error } = await getClient().rpc('admin_save_trip', {
      p_patch: {
        ...tripFields,
        pending_dp_expiry_minutes: patch.pending_dp_expiry_minutes,
      },
    });

    if (error && !isMissingSchema(error)) throw error;

    if (error) {
      // Pre-0.11.0 database: keep the old behaviour, and say so once.
      console.warn('[Admin] admin_save_trip missing — run supabase/migrations/0.11.0-trip-attribution.sql');
      const { error: legacyError } = await getClient()
        .from('trip_settings')
        .update(legacyPatch)
        .eq('id', CONFIG.TRIP_SETTINGS_ID);
      if (legacyError) throw legacyError;
    }

    // The payment default is site setting rather than trip state: written on
    // its own so a trip save is never blocked by it, and skipped when its
    // migration is absent.
    if (schemeSupported) {
      const { error: settingsError } = await getClient()
        .from('trip_settings')
        .update({ default_payment_scheme: normalizePaymentScheme(scheme) })
        .eq('id', CONFIG.TRIP_SETTINGS_ID);
      if (settingsError) throw settingsError;
    }

    // Read it back so the form and the banner agree. The RPC response carries
    // the trip row (including its 0.37.0 zone); the settings read does not.
    const settings = await fetchTrip();
    const tripZone = (data && typeof data === 'object' ? data.timezone : null)
      || timezone
      || settings?.admin_timezone;
    return settings ? { ...settings, timezone: tripZone } : settings;
  };

  /**
   * Store-wide settings live on the same singleton row but are not trip state.
   * One write carries every supported column, so the capability flags never
   * mean four round trips. `admin_whatsapp` has existed since the first
   * schema; the others are skipped on an older database.
   * @param {{ admin_whatsapp?: string|null,
   *           terms_text?: string|null, admin_timezone?: string|null }} patch
   */
  const saveSettings = async (patch) => {
    const values = { admin_whatsapp: patch.admin_whatsapp ?? null };
    if (termsSupported) values.terms_text = patch.terms_text ?? null;
    // On 0.37.0 the active trip is the authority. Writing the hidden Setting
    // field could copy a stale zone back through the compatibility trigger.
    if (timezoneSupported && !supportsTripTimezone()) {
      values.admin_timezone = normalizeTimezone(patch.admin_timezone);
    }

    const { error } = await getClient()
      .from('trip_settings')
      .update(values)
      .eq('id', CONFIG.TRIP_SETTINGS_ID);
    if (error) throw error;

    return fetchTrip();
  };

  /**
   * The brand bundle is one jsonb column, so it is written whole. normalizeBranding()
   * bounds every field first; the storefront normalises again on read.
   * `footer_tagline` is not part of the bundle — it is its own column — but it is
   * edited in the same tab, so one update carries both. The column is skipped on
   * a pre-0.13.0 database, where sending it would reject the whole save.
   * @param {object} patch
   */
  const saveBranding = async (patch) => {
    const { footer_tagline: tagline, ...branding } = patch;
    const values = { branding: normalizeBranding(branding) };
    // Only when the form sent it: an absent key means "leave the column alone",
    // not "clear it", so a caller cannot wipe the tagline by omission.
    if (taglineSupported && 'footer_tagline' in patch) {
      values.footer_tagline = String(tagline ?? '').trim() || null;
    }

    const { error } = await getClient()
      .from('trip_settings')
      .update(values)
      .eq('id', CONFIG.TRIP_SETTINGS_ID);
    if (error) throw error;

    return fetchTrip();
  };

  /** Null means "use COURIER_DEFAULT" rather than "no courier". */
  const saveDefaultCourier = async (name) => {
    const { error } = await getClient()
      .from('trip_settings')
      .update({ default_courier: name || null })
      .eq('id', CONFIG.TRIP_SETTINGS_ID);
    if (error) throw error;
    return fetchTrip();
  };

  /**
   * Archives the active trip and opens a new one. Orders keep the trip they
   * were placed under. FRESH archives the previous catalogue; KEEP restocks it.
   * The mode is only sent when the database has the 0.21.0 function: a 4th
   * argument against the old 3-arg signature answers PGRST202 and would break
   * starting a trip entirely.
   * @param {{ city: string, close_date?: string|null, arrival_estimate?: string|null,
   *           product_mode?: 'FRESH'|'KEEP', timezone?: string }} trip
   */
  const startTrip = async (trip) => {
    const params = {
      p_city: trip.city,
      p_close_date: trip.close_date ?? null,
      p_arrival_estimate: trip.arrival_estimate ?? null,
    };
    if (supportsProductCatalog()) {
      params.p_product_mode = trip.product_mode === 'KEEP' ? 'KEEP' : 'FRESH';
    }
    // The 5th argument only exists from 0.37.0. Sending it earlier answers
    // PGRST202 and would stop every new trip, so it is gated on the column probe.
    if (supportsTripTimezone() && trip.timezone) {
      params.p_timezone = trip.timezone;
    }
    const { data, error } = await getClient().rpc('admin_start_trip', params);
    if (error) throw error;
    return data ?? null;
  };

  /**
   * Copies selected products from a source trip into the active trip.
   * @param {string|null} sourceTripId
   * @param {{ product_id: string, quota: number }[]} items
   */
  const copyProducts = async (sourceTripId, items) => {
    const { data, error } = await getClient().rpc('admin_copy_products', {
      p_source_trip_id: sourceTripId || null,
      p_items: items,
    });
    if (error) throw error;
    return data ?? null;
  };

  /* -------------------------------------------------------------- products */
  const PRODUCT_COLUMNS_BASE =
    'id, name, category, store_location, price, jastip_fee, quota_available, quota_per_trip, ' +
    'image_url, description, created_at';
  // 0.21.0: archived_at/trip_id. Asked for separately so an older database still
  // lists products instead of blanking the Produk tab.
  const PRODUCT_COLUMNS = `${PRODUCT_COLUMNS_BASE}, archived_at, trip_id`;

  const PRODUCT_PAGE_SIZE = 25;

  // Sort choices end with `id`, so equal keys page deterministically.
  const PRODUCT_SORTS = Object.freeze([
    { id: 'NEWEST', label: 'Terbaru', orders: [['created_at', false], ['id', true]] },
    { id: 'OLDEST', label: 'Terlama', orders: [['created_at', true], ['id', true]] },
    { id: 'QUOTA_ASC', label: 'Kuota tersisa: sedikit → banyak', orders: [['quota_available', true], ['id', true]] },
    { id: 'QUOTA_DESC', label: 'Kuota tersisa: banyak → sedikit', orders: [['quota_available', false], ['id', true]] },
    { id: 'PRICE_ASC', label: 'Harga: murah → mahal', orders: [['price', true], ['id', true]] },
    { id: 'PRICE_DESC', label: 'Harga: mahal → murah', orders: [['price', false], ['id', true]] },
    { id: 'FEE_ASC', label: 'Jastip fee: kecil → besar', orders: [['jastip_fee', true], ['id', true]] },
    { id: 'FEE_DESC', label: 'Jastip fee: besar → kecil', orders: [['jastip_fee', false], ['id', true]] },
  ]);
  const PRODUCT_SORT_DEFAULT = 'NEWEST';
  const findProductSort = (value) => PRODUCT_SORTS.find((item) => item.id === value) ?? null;
  const normalizeProductSort = (value) => findProductSort(value)?.id ?? PRODUCT_SORT_DEFAULT;

  /** null = not probed yet; true/false = the archive columns answered or are missing. */
  let productCatalogCapability = null;
  const supportsProductCatalog = () => productCatalogCapability === true;
  const productCatalogKnown = () => productCatalogCapability !== null;
  const productCatalogMissing = () => productCatalogCapability === false;
  const productSelect = () => (productCatalogCapability === true ? PRODUCT_COLUMNS : PRODUCT_COLUMNS_BASE);

  /**
   * One page of products for the active or archived tab. The total is the
   * server count for that tab, not the page length, so the UI can say "25 dari
   * 140" and the Prev/Next bounds are real.
   * @returns {Promise<{rows: object[], total: number}>}
   */
  const fetchProducts = async ({
    archived = false,
    limit = PRODUCT_PAGE_SIZE,
    offset = 0,
    search = '',
    category = 'ALL',
    availability = 'ALL',
    sort = PRODUCT_SORT_DEFAULT,
  } = {}) => {
    const client = getClient();
    const term = sanitizeFilterTerm(search);
    const sortSpec = findProductSort(sort) ?? findProductSort(PRODUCT_SORT_DEFAULT);
    const read = (columns, withArchive) => {
      let request = client.from('products').select(columns, { count: 'exact' });
      if (withArchive) {
        request = archived
          ? request.not('archived_at', 'is', null)
          : request.is('archived_at', null);
      }
      if (term) {
        request = request.or(`name.ilike.%${term}%,store_location.ilike.%${term}%`);
      }
      if (category && category !== 'ALL') request = request.eq('category', category);
      if (availability === 'AVAILABLE') request = request.gt('quota_available', 0);
      else if (availability === 'EMPTY') request = request.eq('quota_available', 0);
      const from = Math.max(0, Math.trunc(Number(offset) || 0));
      const size = Math.max(1, Math.trunc(Number(limit) || PRODUCT_PAGE_SIZE));
      sortSpec.orders.forEach(([column, ascending]) => {
        request = request.order(column, { ascending });
      });
      return request.range(from, from + size - 1);
    };

    const columns = productCatalogCapability === false ? PRODUCT_COLUMNS_BASE : PRODUCT_COLUMNS;
    let result = await read(columns, productCatalogCapability !== false);
    if (result.error && isMissingSchema(result.error)) {
      result = await read(PRODUCT_COLUMNS_BASE, false);
      productCatalogCapability = false;
    } else if (!result.error) {
      productCatalogCapability = true;
    }
    if (result.error) throw result.error;
    const rows = Array.isArray(result.data) ? result.data : [];
    return { rows, total: typeof result.count === 'number' ? result.count : rows.length };
  };

  /** Both tab badges in one call; each is a `head: true` count, not a row read. */
  const countProducts = async () => {
    const client = getClient();
    const count = async (archived) => {
      const run = (withArchive) => {
        let request = client.from('products').select('id', { count: 'exact', head: true });
        if (withArchive) {
          request = archived
            ? request.not('archived_at', 'is', null)
            : request.is('archived_at', null);
        }
        return request;
      };
      const withArchive = productCatalogCapability !== false;
      let result = await run(withArchive);
      if (result.error && isMissingSchema(result.error)) {
        productCatalogCapability = false;
        if (archived) return 0; // a pre-0.21 database has no archive tab
        result = await run(false);
      } else if (!result.error && withArchive) {
        productCatalogCapability = true;
      }
      if (result.error) throw result.error;
      return Number(result.count) || 0;
    };
    if (productCatalogCapability === false) {
      return { active: await count(false), archived: 0 };
    }
    const [active, archived] = await Promise.all([count(false), count(true)]);
    return { active, archived };
  };

  /** Names for the order rows, so a paginated product tab cannot blank them. */
  const fetchProductsByIds = async (ids = []) => {
    const unique = [...new Set(ids.map((id) => String(id ?? '')).filter(Boolean))];
    if (!unique.length) return [];
    const chunks = [];
    for (let index = 0; index < unique.length; index += 100) {
      chunks.push(unique.slice(index, index + 100));
    }
    const results = await Promise.all(chunks.map((chunk) =>
      getClient().from('products').select('id, name').in('id', chunk)
    ));
    const rows = [];
    for (const { data, error } of results) {
      if (error) throw error;
      rows.push(...(Array.isArray(data) ? data : []));
    }
    return rows;
  };

  /** The copy dialog loads one source trip instead of filtering the whole catalogue. */
  const fetchProductsByTrip = async (tripId = '') => {
    const id = String(tripId ?? '');
    let request = getClient()
      .from('products')
      .select(productSelect())
      .order('created_at', { ascending: false });
    request = id ? request.eq('trip_id', id) : request.is('trip_id', null);
    const { data, error } = await request;
    if (error) throw error;
    return Array.isArray(data) ? data : [];
  };

  const createProduct = async (row) => {
    const { data, error } = await getClient()
      .from('products')
      .insert(row)
      .select(productSelect())
      .single();
    if (error) throw error;
    return data;
  };

  /**
   * @param {string} id
   * @param {object} row
   * @param {number} [expectedPerTrip] the allowance this form was opened with.
   *   `quota_available` is written as a difference, so it is only correct if the
   *   allowance has not moved since; matching on it makes that a condition
   *   rather than a race.
   */
  const updateProduct = async (id, row, expectedPerTrip) => {
    let request = getClient().from('products').update(row).eq('id', id);
    if (Number.isFinite(expectedPerTrip)) request = request.eq('quota_per_trip', expectedPerTrip);

    const { data, error } = await request.select(productSelect()).maybeSingle();
    if (error) throw error;
    if (!data) {
      const conflict = new Error('Kuota produk ini baru saja berubah. Daftar dimuat ulang — silakan coba lagi.');
      conflict.code = 'KUOTA_BERUBAH';
      throw conflict;
    }
    return data;
  };

  const restoreProduct = async (id) => {
    const { data, error } = await getClient()
      .from('products')
      .update({ archived_at: null })
      .eq('id', id)
      .select(productSelect())
      .maybeSingle();
    if (error) throw error;
    return data;
  };

  const deleteProduct = async (id) => {
    const { error } = await getClient().from('products').delete().eq('id', id);
    if (error) throw error;
  };

  /* ---------------------------------------------------------------- orders */
  const ORDER_SELECT_BASE =
    'id, order_code, customer_name, customer_wa, shipping_address, courier, total_amount, ' +
    'dp_amount, remaining_amount, payment_scheme, status, created_at, ' +
    'order_items(id, product_id, quantity, notes, price_at_purchase, fee_at_purchase)';

  /** 0.11.0 attribution, asked for separately so a database without it still lists orders. */
  const ORDER_SELECT_TRIP = ', trip_id, trip_city';
  /** 0.37.0 per-order display zone, separate from attribution so 0.36 keeps trip labels. */
  const ORDER_SELECT_TRIP_TIMEZONE = ', trip_timezone';
  /** 0.15.0 tracking, asked for separately for the same reason. */
  const ORDER_SELECT_TRACKING = ', tracking_number, tracking_url';
  /** 0.24.0 additional fees, embedded as rows so the invoice can itemise them. */
  const ORDER_SELECT_FEES_BASE = ', order_fees(id, label, amount)';
  /** 0.26.0 fee receipts, embedded as a one-element relation. */
  const ORDER_SELECT_FEES = ', order_fees(id, label, amount, order_fee_receipts(id, object_path, mime_type, byte_size, signed_url, signed_url_expires_at))';
  /** 0.32.0 settlement, asked for separately so a pre-migration database still lists orders. */
  const ORDER_SELECT_SETTLEMENT = ', settled_at, settled_by';

  /** null until the first answer; false once the API says the columns are missing. */
  let tripAttribution = null;
  let trackingColumns = null;
  let orderTimezoneColumns = null;
  let feesColumns = null;
  let feeReceiptColumns = null;
  let settlementColumns = null;

  /** One screenful: enough to scan, small enough to stay quick on a phone. */
  const ORDER_PAGE_SIZE = 25;

  /**
   * The sort menu. Every entry ends with an `id` tiebreak: without one, rows that
   * share the sort key can repeat or vanish across a page boundary. Sorting runs
   * server-side, so it orders the whole result set, not the 50 rows on screen.
   */
  const ORDER_SORTS = Object.freeze([
    { value: 'NEWEST', label: 'Terbaru', by: [['created_at', false], ['id', false]] },
    { value: 'OLDEST', label: 'Terlama', by: [['created_at', true], ['id', true]] },
    { value: 'TOTAL_DESC', label: 'Tagihan tertinggi', by: [['total_amount', false], ['id', false]] },
    { value: 'TOTAL_ASC', label: 'Tagihan terendah', by: [['total_amount', true], ['id', true]] },
  ]);
  const ORDER_SORT_DEFAULT = 'NEWEST';

  /** Anything unrecognised (a stale query, a typo) falls back to the default. */
  const findOrderSort = (value) => ORDER_SORTS.find((sort) => sort.value === value) ?? ORDER_SORTS[0];
  const normalizeOrderSort = (value) => findOrderSort(value).value;

  /**
   * The receipt embed is one-to-one, so PostgREST answers with an object even
   * though the fee rows themselves are an array. Normalise once on read so every
   * renderer sees the same `order_fee_receipts: [receipt]` shape.
   */
  const normalizeOrderFees = (order) => {
    const fees = Array.isArray(order?.order_fees) ? order.order_fees : [];
    return {
      ...order,
      order_fees: fees.map((fee) => {
        const relation = fee?.order_fee_receipts;
        const receipt = fee?.receipt
          ?? (Array.isArray(relation) ? relation[0] : relation);
        const next = { ...fee, order_fee_receipts: receipt ? [receipt] : [] };
        delete next.receipt;
        return next;
      }),
    };
  };

  /**
   * One page of orders, with the total for the current filter so the panel can
   * say where you are. The old call pulled 200 rows with no count, so order 201
   * onwards simply did not exist as far as the panel was concerned.
   * @param {{ status?: string, search?: string, trip?: string, courier?: string,
   *           sort?: string, page?: number }} [query]
   * @returns {Promise<{ rows: object[], total: number, pending: number, attribution: boolean }>}
   */
  const fetchOrders = async (query = {}) => {
    const client = getClient();
    const status = String(query.status || 'ALL');
    const trip = String(query.trip || 'ALL');
    const courier = String(query.courier || 'ALL');
    const sortBy = findOrderSort(query.sort).by;
    const { from, to } = pageBounds(query.page, ORDER_PAGE_SIZE);
    const term = sanitizeFilterTerm(query.search);

    const buildPage = (withTrip, withTracking, withFees, withReceipts, withSettlement, withOrderTimezone) => {
      const feeSelect = !withFees ? '' : withReceipts ? ORDER_SELECT_FEES : ORDER_SELECT_FEES_BASE;
      const columns = ORDER_SELECT_BASE
        + (withTracking ? ORDER_SELECT_TRACKING : '')
        + (withTrip ? ORDER_SELECT_TRIP : '')
        + (withOrderTimezone ? ORDER_SELECT_TRIP_TIMEZONE : '')
        + (withSettlement ? ORDER_SELECT_SETTLEMENT : '')
        + feeSelect;
      let request = client.from('orders').select(columns, { count: 'exact' });
      if (status !== 'ALL') request = request.eq('status', status);
      if (withTrip && trip !== 'ALL') request = request.eq('trip_id', trip);
      // Exact match on purpose: every value the storefront writes comes from
      // COURIERS, so eq() counts what the filter says it counts.
      if (courier !== 'ALL') request = request.eq('courier', courier);

      if (term) {
        const like = `*${term}*`;
        const conditions = [
          `order_code.ilike.${like}`,
          `customer_name.ilike.${like}`,
          `customer_wa.ilike.${like}`,
        ];
        // Stored numbers always start with 62, so someone typing 08… would never
        // match; search the digits without their leading zeros as well.
        const digits = term.replace(/\D/g, '').replace(/^0+/, '');
        if (digits.length >= 3) conditions.push(`customer_wa.ilike.*${digits}*`);
        request = request.or(conditions.join(','));
      }

      let ordered = request;
      sortBy.forEach(([column, ascending]) => {
        ordered = ordered.order(column, { ascending });
      });

      return ordered.range(from, to);
    };

    // Each optional column pair arrived in its own migration. Try the newest
    // shape first, then drop whichever pair the database rejects, so an older
    // project still lists orders instead of blanking the tab.
    const attempts = [];
    const addAttempt = (withTrip, withTracking, withFees, withReceipts, withSettlement, withOrderTimezone) => {
      const key = `${withTrip ? 1 : 0}${withTracking ? 1 : 0}${withFees ? 1 : 0}${withReceipts ? 1 : 0}${withSettlement ? 1 : 0}${withOrderTimezone ? 1 : 0}`;
      if (!attempts.some((attempt) => attempt.key === key)) {
        attempts.push({ key, withTrip, withTracking, withFees, withReceipts, withSettlement, withOrderTimezone });
      }
    };
    const canFees = feesColumns !== false;
    const canReceipts = canFees && feeReceiptColumns !== false;
    const feeOptions = !canFees
      ? [[false, false]]
      : canReceipts
        ? [[true, true], [true, false]]
        : [[true, false]];
    const tripOptions = tripAttribution === false ? [false] : [true, false];
    const trackingOptions = trackingColumns === false ? [false] : [true, false];
    const timezoneOptions = orderTimezoneColumns === false ? [false] : [true, false];
    const settlementOptions = settlementColumns === false ? [false] : [true, false];
    tripOptions.forEach((withTrip) => {
      trackingOptions.forEach((withTracking) => {
        feeOptions.forEach(([withFees, withReceipts]) => {
          settlementOptions.forEach((withSettlement) => {
            timezoneOptions.forEach((withOrderTimezone) => {
              addAttempt(withTrip, withTracking, withFees, withReceipts, withSettlement, withOrderTimezone);
            });
          });
        });
      });
    });

    const [firstPage, pendingResult] = await Promise.all([
      buildPage(
        attempts[0].withTrip, attempts[0].withTracking,
        attempts[0].withFees, attempts[0].withReceipts,
        attempts[0].withSettlement, attempts[0].withOrderTimezone
      ),
      // The badge used to count PENDING_DP among the loaded rows. Once a page is
      // a slice, that number means nothing, so ask for the real total.
      client.from('orders').select('id', { count: 'exact', head: true }).eq('status', 'PENDING_DP'),
    ]);

    let pageResult = firstPage;
    let chosen = attempts[0];
    for (let index = 1; index < attempts.length && pageResult.error && isMissingSchema(pageResult.error); index += 1) {
      chosen = attempts[index];
      pageResult = await buildPage(
        chosen.withTrip, chosen.withTracking,
        chosen.withFees, chosen.withReceipts,
        chosen.withSettlement, chosen.withOrderTimezone
      );
    }

    if (!pageResult.error) {
      tripAttribution = chosen.withTrip;
      trackingColumns = chosen.withTracking;
      orderTimezoneColumns = chosen.withOrderTimezone;
      feesColumns = chosen.withFees;
      feeReceiptColumns = chosen.withReceipts;
      settlementColumns = chosen.withSettlement;
    }

    if (pageResult.error) throw pageResult.error;
    if (pendingResult.error) console.warn('[Admin] pending count failed', pendingResult.error);

    const rows = (Array.isArray(pageResult.data) ? pageResult.data : []).map(normalizeOrderFees);
    // The product tab is a page now, so the order rows cannot borrow its array
    // to resolve item names. Fetch just the products this page references.
    const productIds = [];
    rows.forEach((order) => {
      (Array.isArray(order.order_items) ? order.order_items : []).forEach((item) => {
        if (item?.product_id) productIds.push(item.product_id);
      });
    });
    let orderProducts = [];
    try {
      orderProducts = await fetchProductsByIds(productIds);
    } catch (error) {
      console.warn('[Admin] order product names failed', error);
    }
    return {
      rows,
      total: typeof pageResult.count === 'number' ? pageResult.count : rows.length,
      pending: typeof pendingResult.count === 'number' ? pendingResult.count : 0,
      attribution: tripAttribution !== false,
      orderProducts,
    };
  };

  /* The only write path for orders: the RPC compensates product quota and
     records an audit event, which a plain table UPDATE cannot do. */
  const setOrderStatus = async (id, status, tracking = {}) => {
    const params = { p_order_id: id, p_status: status };
    // Before 0.15.0 the RPC takes two arguments; sending four would make
    // PostgREST answer PGRST202 and break every status change, not just Dikirim.
    if (supportsTracking()) {
      params.p_tracking_number = normalizeTrackingNumber(tracking?.tracking_number);
      params.p_tracking_url = normalizeTrackingUrl(tracking?.tracking_url);
    }
    // 0.32.0 added the fifth argument. Sending it to a pre-0.32 function is
    // PGRST202, so it is gated on the same probe that enables Tandai Lunas.
    if (supportsSettlement()) {
      params.p_allow_unpaid = tracking?.allow_unpaid === true;
    }

    const { data, error } = await getClient().rpc('admin_set_order_status', params);
    if (error) throw error;
    return data ?? null;
  };

  /* 0.32.0: record the remaining balance as collected. Not a status change. */
  const settleOrder = async (id) => {
    const { data, error } = await getClient().rpc('admin_settle_order', { p_order_id: id });
    if (error) throw error;
    return data ?? null;
  };

  /* 0.23.1: contact + courier edit. Same write path rule as the status RPC —
     the function owns validation and the audit row, the panel only sends the
     fields that changed. */
  const updateOrderDetails = async (id, patch) => {
    const { data, error } = await getClient().rpc('admin_update_order_details', {
      p_order_id: id,
      p_patch: patch,
    });
    if (error) throw error;
    return data ?? null;
  };

  /* 0.23.2: DP/FULL switch, allowed only while the order is PENDING_DP. */
  const setOrderScheme = async (id, scheme) => {
    const { data, error } = await getClient().rpc('admin_set_order_scheme', {
      p_order_id: id,
      p_scheme: scheme,
    });
    if (error) throw error;
    return data ?? null;
  };

  /* 0.23.3: replace the product lines. The function owns the quota delta. */
  const updateOrderItems = async (id, items) => {
    const { data, error } = await getClient().rpc('admin_update_order_items', {
      p_order_id: id,
      p_items: items,
    });
    if (error) throw error;
    return data ?? null;
  };

  /* 0.24.0: replace the additional fee rows. No stock moves; the function owns
     the total/deposit rules and the audit row. */
  const setOrderFees = async (id, fees) => {
    const { data, error } = await getClient().rpc('admin_set_order_fees', {
      p_order_id: id,
      p_fees: fees,
    });
    if (error) throw error;
    return data ?? null;
  };

  /* 0.26.0: one optional receipt per additional fee. The file goes to a private
     bucket; the DB row carries the path, MIME, size and a signed URL. */
  const RECEIPT_BUCKET = 'order-receipts';
  const RECEIPT_MAX_BYTES = 5 * 1024 * 1024;
  const RECEIPT_MIME = Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
  const RECEIPT_URL_TTL_SECONDS = 7 * 24 * 60 * 60;
  const RECEIPT_EXTENSION = Object.freeze({
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'application/pdf': 'pdf',
  });

  const uploadReceiptObject = async (orderId, folder, file) => {
    if (!file) throw new Error('Berkas bukti tidak ditemukan.');
    if (!RECEIPT_MIME.includes(file.type)) {
      throw new Error('Tipe berkas harus JPEG, PNG, WebP, atau PDF.');
    }
    if (file.size < 1 || file.size > RECEIPT_MAX_BYTES) {
      throw new Error('Ukuran berkas maksimal 5 MB.');
    }

    const client = getClient();
    const extension = RECEIPT_EXTENSION[file.type] ?? 'bin';
    const unique = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const objectPath = `orders/${orderId}/${folder}/${unique}.${extension}`;
    const { error } = await client.storage.from(RECEIPT_BUCKET).upload(objectPath, file, {
      contentType: file.type,
      upsert: false,
    });
    if (error) throw error;

    const { data, error: signError } = await client.storage
      .from(RECEIPT_BUCKET)
      .createSignedUrl(objectPath, RECEIPT_URL_TTL_SECONDS);
    if (signError || !data?.signedUrl) {
      try {
        await client.storage.from(RECEIPT_BUCKET).remove([objectPath]);
      } catch {
        // Best effort: the upload already failed its follow-up step.
      }
      throw signError ?? new Error('Tautan bukti gagal dibuat.');
    }

    return {
      objectPath,
      mimeType: file.type,
      byteSize: file.size,
      signedUrl: data.signedUrl,
      expiresAt: new Date(Date.now() + RECEIPT_URL_TTL_SECONDS * 1000).toISOString(),
    };
  };

  const uploadFeeReceipt = (orderId, feeId, file) => uploadReceiptObject(orderId, feeId, file);

  const setOrderFeeReceipt = async (orderId, feeId, receipt) => {
    const { data, error } = await getClient().rpc('admin_set_order_fee_receipt', {
      p_order_id: orderId,
      p_fee_id: feeId,
      p_object_path: receipt.objectPath,
      p_mime_type: receipt.mimeType,
      p_byte_size: receipt.byteSize,
      p_signed_url: receipt.signedUrl,
      p_signed_url_expires_at: receipt.expiresAt,
    });
    if (error) throw error;
    return data ?? null;
  };

  const clearOrderFeeReceipt = async (orderId, feeId) => {
    const { data, error } = await getClient().rpc('admin_clear_order_fee_receipt', {
      p_order_id: orderId,
      p_fee_id: feeId,
    });
    if (error) throw error;
    return data ?? null;
  };

  const removeFeeReceiptObject = async (objectPath) => {
    if (!objectPath) return;
    try {
      const { error } = await getClient().storage.from(RECEIPT_BUCKET).remove([objectPath]);
      if (error) console.warn('[Admin] receipt object remove failed', error);
    } catch (error) {
      // The metadata is already gone; an orphan object is not worth failing a save.
      console.warn('[Admin] receipt object remove failed', error);
    }
  };

  const signFeeReceipt = async (objectPath, expiresIn = 300) => {
    if (!objectPath) return '';
    const { data, error } = await getClient().storage
      .from(RECEIPT_BUCKET)
      .createSignedUrl(objectPath, expiresIn);
    if (error) throw error;
    return data?.signedUrl ?? '';
  };

  /* 0.27.0: purchase receipts (bukti/struk belanja), up to 10 per order. The
     file goes to the same private bucket under orders/<id>/purchases/. */
  const PURCHASE_RECEIPT_LIMIT = 10;
  const PURCHASE_RECEIPT_COLUMNS =
    'id, order_id, object_path, mime_type, byte_size, signed_url, signed_url_expires_at, created_at';

  const uploadPurchaseReceipt = (orderId, file) => uploadReceiptObject(orderId, 'purchases', file);

  const fetchPurchaseReceipts = async (orderId) => {
    const { data, error } = await getClient()
      .from('order_purchase_receipts')
      .select(PURCHASE_RECEIPT_COLUMNS)
      .eq('order_id', orderId)
      .order('created_at', { ascending: true });
    if (error) throw error;
    return Array.isArray(data) ? data : [];
  };

  const addOrderPurchaseReceipt = async (orderId, receipt) => {
    const { data, error } = await getClient().rpc('admin_add_order_purchase_receipt', {
      p_order_id: orderId,
      p_object_path: receipt.objectPath,
      p_mime_type: receipt.mimeType,
      p_byte_size: receipt.byteSize,
      p_signed_url: receipt.signedUrl,
      p_signed_url_expires_at: receipt.expiresAt,
    });
    if (error) throw error;
    return data ?? null;
  };

  const refreshOrderPurchaseReceipt = async (orderId, receiptId, signedUrl, expiresAt) => {
    const { data, error } = await getClient().rpc('admin_refresh_order_purchase_receipt', {
      p_order_id: orderId,
      p_receipt_id: receiptId,
      p_signed_url: signedUrl,
      p_signed_url_expires_at: expiresAt,
    });
    if (error) throw error;
    return data ?? null;
  };

  const clearOrderPurchaseReceipt = async (orderId, receiptId) => {
    const { data, error } = await getClient().rpc('admin_clear_order_purchase_receipt', {
      p_order_id: orderId,
      p_receipt_id: receiptId,
    });
    if (error) throw error;
    return data ?? null;
  };

  const removePurchaseReceiptObject = async (objectPath) => {
    if (!objectPath) return;
    try {
      const { error } = await getClient().storage.from(RECEIPT_BUCKET).remove([objectPath]);
      if (error) console.warn('[Admin] purchase receipt object remove failed', error);
    } catch (error) {
      // The metadata is already gone; an orphan object is not worth failing a save.
      console.warn('[Admin] purchase receipt object remove failed', error);
    }
  };

  const signPurchaseReceipt = async (objectPath, expiresIn = 300) => {
    if (!objectPath) return '';
    const { data, error } = await getClient().storage
      .from(RECEIPT_BUCKET)
      .createSignedUrl(objectPath, expiresIn);
    if (error) throw error;
    return data?.signedUrl ?? '';
  };

  /* ------------------------------------------------------- message templates */
  const fetchMessageTemplates = async () => {
    const { data, error } = await getClient()
      .from('trip_settings')
      .select('message_templates')
      .eq('id', CONFIG.TRIP_SETTINGS_ID)
      .maybeSingle();
    if (error) throw error;

    const stored = data?.message_templates;
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  };

  /** Stores overrides only; an empty object means "every template is default". */
  const saveMessageTemplates = async (overrides) => {
    const { error } = await getClient()
      .from('trip_settings')
      .update({ message_templates: overrides && typeof overrides === 'object' ? overrides : {} })
      .eq('id', CONFIG.TRIP_SETTINGS_ID);
    if (error) throw error;
  };

  /* ------------------------------------------------------------ bank accounts */
  const BANK_COLUMNS =
    'id, bank_name, account_holder_name, account_number, selected_rank, created_at';
  const BANK_COLUMNS_LEGACY = 'id, bank_name, account_number, selected_rank, created_at';
  let bankHolderSupported = false;
  const supportsBankHolder = () => bankHolderSupported;

  const sortBanks = (rows) => [...rows].sort((left, right) => {
    const leftRank = Number(left?.selected_rank);
    const rightRank = Number(right?.selected_rank);
    const leftSelected = Number.isFinite(leftRank) && leftRank > 0;
    const rightSelected = Number.isFinite(rightRank) && rightRank > 0;
    if (leftSelected !== rightSelected) return leftSelected ? -1 : 1;
    if (leftSelected && leftRank !== rightRank) return leftRank - rightRank;
    return String(left?.bank_name ?? '').localeCompare(String(right?.bank_name ?? ''), 'id');
  });

  const fetchBankAccounts = async () => {
    const read = (columns) => getClient()
      .from('bank_accounts')
      .select(columns)
      .order('created_at', { ascending: true });

    let { data, error } = await read(BANK_COLUMNS);
    if (error && isMissingSchema(error)) {
      // 0.18.0 without 0.19.0: keep the list editable, with the holder field off.
      bankHolderSupported = false;
      ({ data, error } = await read(BANK_COLUMNS_LEGACY));
    } else if (!error) {
      bankHolderSupported = true;
    }
    if (error) throw error;
    return sortBanks(Array.isArray(data) ? data : []);
  };

  // The select must match the schema fetchBankAccounts detected: asking for
  // account_holder_name on a 0.18.0 database makes an otherwise valid save fail.
  const bankWriteColumns = () => (bankHolderSupported ? BANK_COLUMNS : BANK_COLUMNS_LEGACY);

  const createBankAccount = async (row) => {
    const { data, error } = await getClient()
      .from('bank_accounts')
      .insert(row)
      .select(bankWriteColumns())
      .single();
    if (error) throw error;
    return data;
  };

  const updateBankAccount = async (id, row) => {
    const { data, error } = await getClient()
      .from('bank_accounts')
      .update(row)
      .eq('id', id)
      .select(bankWriteColumns())
      .single();
    if (error) throw error;
    return data;
  };

  const deleteBankAccount = async (id) => {
    const { error } = await getClient().from('bank_accounts').delete().eq('id', id);
    if (error) throw error;
  };

  /** @param {string[]} ids in display order; at most two */
  const saveBankSelection = async (ids) => {
    const { data, error } = await getClient().rpc('admin_set_bank_selection', {
      p_ids: Array.isArray(ids) ? ids.slice(0, 2) : [],
    });
    if (error) throw error;
    return sortBanks(Array.isArray(data) ? data : []);
  };

  /* ---------------------------------------------------- payment channels */
  const PAYMENT_CHANNELS_COLUMNS =
    'id, kind, provider, label, account_number, account_holder_name, ' +
    'qr_object_path, qr_image_url, instructions, is_active, sort_order, created_at, updated_at';
  const QRIS_MAX_BYTES = 2 * 1024 * 1024;
  const QRIS_MIME = ['image/jpeg', 'image/png', 'image/webp'];

  const sortPaymentChannels = (rows) => [...rows].sort((left, right) => {
    const leftSort = Number(left?.sort_order);
    const rightSort = Number(right?.sort_order);
    if (leftSort !== rightSort) return leftSort - rightSort;
    return String(left?.created_at ?? '').localeCompare(String(right?.created_at ?? ''));
  });

  const fetchPaymentChannels = async () => {
    const { data, error } = await getClient()
      .from('payment_channels')
      .select(PAYMENT_CHANNELS_COLUMNS)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true });
    if (error) throw error;
    return sortPaymentChannels(Array.isArray(data) ? data : []);
  };

  const savePaymentChannel = async (patch) => {
    const { data, error } = await getClient().rpc('admin_save_payment_channel', {
      p_patch: patch && typeof patch === 'object' ? patch : {},
    });
    if (error) throw error;
    return data ?? null;
  };

  const setPaymentChannelActive = async (id, active) => {
    const { data, error } = await getClient().rpc('admin_set_payment_channel_active', {
      p_id: id,
      p_active: Boolean(active),
    });
    if (error) throw error;
    return data ?? null;
  };

  const deletePaymentChannel = async (id) => {
    const { data, error } = await getClient().rpc('admin_delete_payment_channel', { p_id: id });
    if (error) throw error;
    return data ?? null;
  };

  const setDefaultPaymentChannel = async (id) => {
    const { data, error } = await getClient().rpc('admin_set_default_payment_channel', {
      p_id: id || null,
    });
    if (error) throw error;
    return data ?? null;
  };

  /**
   * QRIS images live in the public payment-assets bucket. The panel uploads
   * first, then saves the public URL + object path through the RPC.
   */
  const uploadQrisImage = async (file) => {
    if (!file) throw new Error('Pilih gambar QRIS dulu.');
    if (!QRIS_MIME.includes(String(file.type ?? ''))) {
      throw new Error('Gambar QRIS harus JPG, PNG, atau WebP.');
    }
    if (file.size > QRIS_MAX_BYTES) {
      throw new Error('Ukuran gambar QRIS maksimal 2 MB.');
    }

    const client = getClient();
    const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
    const objectPath = `qris/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
    const { error } = await client.storage.from(PAYMENT_ASSET_BUCKET).upload(objectPath, file, {
      cacheControl: '3600',
      contentType: file.type,
      upsert: false,
    });
    if (error) throw error;
    const { data } = client.storage.from(PAYMENT_ASSET_BUCKET).getPublicUrl(objectPath);
    return {
      objectPath,
      url: String(data?.publicUrl ?? ''),
      mimeType: file.type,
      byteSize: file.size,
    };
  };

  const removePaymentAsset = async (objectPath) => {
    if (!objectPath) return;
    try {
      const { error } = await getClient().storage.from(PAYMENT_ASSET_BUCKET).remove([objectPath]);
      if (error) console.warn('[Admin] payment asset remove failed', error);
    } catch (error) {
      console.warn('[Admin] payment asset remove failed', error);
    }
  };

  /* ------------------------------------------------- categories and couriers */
  /** @param {'categories'|'couriers'} table */
  const fetchLookupRows = async (table) => {
    const { data, error } = await getClient().from(table).select('id, name').order('name');
    if (error) throw error;
    return Array.isArray(data) ? data : [];
  };

  const createLookupRow = async (table, name) => {
    const { data, error } = await getClient()
      .from(table)
      .insert({ name })
      .select('id, name')
      .single();
    if (error) throw error;
    return data;
  };

  /** products.category and orders.courier reference the name, so this cascades. */
  const renameLookupRow = async (table, id, name) => {
    const { data, error } = await getClient()
      .from(table)
      .update({ name })
      .eq('id', id)
      .select('id, name')
      .single();
    if (error) throw error;
    return data;
  };

  const deleteLookupRow = async (table, id) => {
    const { error } = await getClient().from(table).delete().eq('id', id);
    if (error) throw error;
  };

  return {
    getClient,
    getSession, signIn, signOut, isAdmin, onAuthChange,
    fetchTrip, saveTrip, saveSettings, saveBranding, saveDefaultCourier, fetchTrips, fetchTripsByIds,
    setTripArchived, supportsTripScaling, tripScalingKnown, tripScalingMissing, startTrip, isMissingSchema,
    TRIP_PAGE_SIZE, TRIP_OPTION_LIMIT,
    supportsTagline, supportsScheme, supportsTerms, supportsTimezone, supportsDefaultCourier, supportsBranding,
    supportsPaymentChannel,
    supportsTripTimezone, supportsOrderTimezone,
    probeFeatures, supportsTracking, supportsTemplates, supportsTaxonomy, supportsBanks,
    fetchDashboard,
    supportsOrderDetails, supportsOrderScheme, supportsOrderItems, supportsOrderFees,
    supportsFeeReceipts, uploadFeeReceipt, setOrderFeeReceipt, clearOrderFeeReceipt,
    removeFeeReceiptObject, signFeeReceipt,
    supportsPurchaseReceipts, uploadPurchaseReceipt, fetchPurchaseReceipts,
    addOrderPurchaseReceipt, refreshOrderPurchaseReceipt, clearOrderPurchaseReceipt,
    removePurchaseReceiptObject, signPurchaseReceipt, PURCHASE_RECEIPT_LIMIT,
    supportsSettlement, settleOrder,
    RECEIPT_BUCKET, RECEIPT_MAX_BYTES, RECEIPT_MIME, RECEIPT_URL_TTL_SECONDS,
    fetchMessageTemplates, saveMessageTemplates,
    fetchBankAccounts, supportsBankHolder, createBankAccount, updateBankAccount, deleteBankAccount,
    saveBankSelection,
    fetchPaymentChannels, savePaymentChannel, setPaymentChannelActive,
    deletePaymentChannel, setDefaultPaymentChannel, uploadQrisImage, removePaymentAsset,
    fetchLookupRows, createLookupRow, renameLookupRow, deleteLookupRow,
    fetchProducts, countProducts, fetchProductsByIds, fetchProductsByTrip,
    createProduct, updateProduct, restoreProduct, deleteProduct,
    supportsProductCatalog, productCatalogKnown, productCatalogMissing, copyProducts, PRODUCT_PAGE_SIZE,
    PRODUCT_SORTS, PRODUCT_SORT_DEFAULT, normalizeProductSort, findProductSort,
    ORDER_PAGE_SIZE, ORDER_SORTS, ORDER_SORT_DEFAULT, normalizeOrderSort, findOrderSort,
    fetchOrders, setOrderStatus, updateOrderDetails, setOrderScheme, updateOrderItems, setOrderFees,
  };
})();

/* ==========================================================================
 * 2. STORE (state management)
 * ==========================================================================*/
const AdminStore = (() => {
  const listeners = new Set();

  const state = {
    session: null,
    trip: null,        // the active trip as the storefront sees it (trip_settings mirror)
    trips: [],          // the Trips-list page (0.22.0)
    tripsTotal: 0,
    tripsQuery: { search: '', includeArchived: false, page: 1 },
    tripOptions: [],    // the order filter's options (searchable, recent first)
    tripScalingSupported: false,
    products: [],       // the current active/archived page (0.22.0)
    productsView: 'active', // 'active' | 'archived' (0.21.0)
    productsPage: 1,
    productsQuery: { search: '', category: 'ALL', availability: 'ALL', sort: 'NEWEST' },
    productsTotal: 0,
    productsActiveTotal: 0,
    productsArchivedTotal: 0,
    productTrips: [],   // trips referenced by the product page, for row labels
    orderProducts: [],  // products referenced by the order page, for item names
    orders: [],        // the rows on screen, not every order
    ordersTotal: 0,    // rows matching the current status/search/trip/courier filter
    ordersPending: 0,  // PENDING_DP across all pages
    ordersQuery: { status: 'ALL', search: '', trip: 'ALL', courier: 'ALL', sort: AdminApi.ORDER_SORT_DEFAULT, page: 1 },
    // WhatsApp overrides (template id -> body), the two editable lists and the
    // bank accounts buyers may be told to transfer to.
    messageTemplates: {},
    settingsLoaded: false,   // false after a failed trip/settings read
    templatesLoaded: false,  // false when the overrides could not be read
    lookups: { categories: [], couriers: [] },
    bankAccounts: [],
    paymentChannels: [],
    editingBankId: null,
    editingId: null,
    // Ringkasan (0.35.0). `dashboardSupported` is tri-state: null until the
    // first read answers, so a network blip never claims the RPC is missing.
    dashboard: null,
    dashboardSupported: null,
    dashboardScope: 'ALL',   // 'ALL' | 'ACTIVE'
    dashboardLoadedAt: 0,
    dashboardRevision: 0,    // ordersRevision when the current snapshot was read
    loaded: false,
  };

  const get = () => state;

  const set = (patch) => {
    Object.assign(state, patch);
    listeners.forEach((listener) => {
      try {
        listener(state);
      } catch (error) {
        console.error('[AdminStore] listener failed', error);
      }
    });
  };

  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  const reset = () =>
    set({
      session: null,
      trip: null,
      trips: [],
      tripsTotal: 0,
      tripsQuery: { search: '', includeArchived: false, page: 1 },
      tripOptions: [],
      tripScalingSupported: false,
      products: [],
      productsView: 'active',
      productsPage: 1,
      productsQuery: { search: '', category: 'ALL', availability: 'ALL', sort: 'NEWEST' },
      productsTotal: 0,
      productsActiveTotal: 0,
      productsArchivedTotal: 0,
      productTrips: [],
      orderProducts: [],
      orders: [],
      ordersTotal: 0,
      ordersPending: 0,
      ordersQuery: { status: 'ALL', search: '', trip: 'ALL', courier: 'ALL', sort: AdminApi.ORDER_SORT_DEFAULT, page: 1 },
      messageTemplates: {},
      settingsLoaded: false,
      templatesLoaded: false,
      lookups: { categories: [], couriers: [] },
      bankAccounts: [],
      paymentChannels: [],
      editingBankId: null,
      editingId: null,
      loaded: false,
    });

  return { get, set, subscribe, reset };
})();

/* ==========================================================================
 * 3. UI (rendering only)
 * ==========================================================================*/
const AdminUI = (() => {
  const els = {};
  let editingKey = '';
  let lastFocused = null;
  let lastOrdersRender = null;
  let lastDashboardRender = null;
  // The combobox list is a view over the native select's options, so local
  // filtering never mutates the value holder.
  let tripFilterSource = [];
  let tripFilterActive = -1;

  const TOAST_STYLES = {
    success: 'fa-circle-check text-emerald-600',
    error: 'fa-circle-exclamation text-rose-600',
    info: 'fa-circle-info text-brand-600',
  };

  const cacheElements = () => {
    const ids = [
      'admin-boot', 'config-error', 'auth-view',
      'login-form', 'login-email', 'login-password', 'login-toggle-password',
      'login-error', 'login-error-text', 'login-submit', 'login-submit-spinner', 'login-submit-label',
      'admin-app', 'admin-email', 'logout-button', 'orders-count', 'admin-main',
      'panel-ringkasan', 'dash-scope', 'dash-updated', 'dash-refresh', 'dashboard-note',
      'dash-body', 'dash-kpis', 'dash-kpi-dp', 'dash-kpi-dp-amount', 'dash-kpi-due',
      'dash-kpi-due-amount', 'dash-kpi-overdue', 'dash-kpi-overdue-hint',
      'dash-kpi-stock', 'dash-kpi-stock-hint', 'dash-status-list', 'dash-aging-hint',
      'dash-aging-list', 'dash-aging-empty', 'dash-stock-list', 'dash-stock-empty',
      'dash-events-list', 'dash-events-empty',
      'tpl-dashboard-note', 'tpl-dash-status-row', 'tpl-dash-aging-row',
      'tpl-dash-stock-row', 'tpl-dash-event-row',
      'panel-trip', 'trip-form', 'trip-state-pill', 'trip-city', 'trip-expiry', 'trip-close', 'trip-close-hint',
      'trip-timezone', 'trip-timezone-note',
      'trip-arrival', 'trip-open', 'trip-submit', 'trip-submit-spinner',
      'trip-submit-label', 'trip-saved-at',
      'panel-produk', 'product-form', 'product-form-title', 'product-cancel', 'product-id',
      'product-name', 'product-description', 'product-category', 'product-store', 'product-price', 'product-fee',
      'product-quota', 'product-quota-hint', 'product-image', 'product-error', 'product-error-text',
      'product-submit', 'product-submit-spinner', 'product-submit-label',
      'products-count', 'products-body', 'products-empty',
      'products-view-active', 'products-view-archived',
      'products-view-active-count', 'products-view-archived-count',
      'products-copy-open', 'products-catalog-note',
      'products-page-info', 'products-prev', 'products-next',
      'products-search', 'products-category', 'products-availability',
      'products-sort', 'products-filter-clear',
      'panel-pesanan', 'orders-refresh', 'orders-error', 'orders-error-text',
      'orders-status', 'orders-trip', 'orders-trip-field', 'orders-trip-note', 'orders-trip-search',
      'orders-trip-button', 'orders-trip-label', 'orders-trip-caret', 'orders-trip-panel',
      'orders-trip-options', 'orders-trip-empty',
      'orders-kurir', 'orders-sort',
      'orders-search', 'orders-search-clear', 'orders-summary',
      'orders-prev', 'orders-next', 'orders-page-info',
      'orders-body', 'orders-empty', 'toast-region',
      'trip-default-scheme', 'trip-scheme-note',
      'trip-start-form', 'trip-start-city', 'trip-start-close', 'trip-start-timezone',
      'trip-start-timezone-note', 'trip-start-arrival',
      'trip-start-submit', 'trip-start-spinner', 'trip-start-label',
      'trip-start-products-fresh', 'trip-start-products-keep',
      'trip-start-archive-count', 'trip-start-products-note',
      'trips-search', 'trips-show-archived', 'trips-note', 'trips-body', 'trips-empty',
      'trips-page-info', 'trips-prev', 'trips-next',
      'tpl-trip-start-products-note', 'tpl-trip-timezone-note', 'tpl-trips-note', 'tpl-products-catalog-note', 'tpl-orders-trip-note',
      'tpl-trip-scheme-note', 'tpl-setting-timezone-note', 'tpl-setting-terms-note',
      'panel-pesan', 'templates-list', 'templates-tokens',
      'templates-save', 'templates-save-label', 'templates-note', 'templates-error',
      'panel-kategori', 'category-note', 'category-form', 'category-new', 'category-add',
      'category-list', 'category-error', 'categories-count', 'categories-empty',
      'panel-kurir', 'courier-note', 'courier-form', 'courier-new', 'courier-add',
      'courier-list', 'courier-error', 'couriers-count', 'couriers-empty',
      'courier-default', 'courier-default-note', 'courier-default-error', 'courier-limit-note',
      'panel-bank', 'bank-note', 'bank-form', 'bank-form-title', 'bank-cancel', 'bank-id',
      'bank-name', 'bank-holder', 'bank-holder-note', 'bank-number', 'bank-limit-note',
      'bank-error', 'bank-error-text', 'bank-submit',
      'bank-submit-spinner', 'bank-submit-label', 'banks-count', 'banks-body', 'banks-empty',
      'panel-metode', 'channel-note', 'channel-form', 'channel-form-title', 'channel-cancel',
      'channel-id', 'channel-kind', 'channel-provider', 'channel-label', 'channel-number',
      'channel-holder', 'channel-instructions', 'channel-active', 'channel-sort',
      'channel-account-fields', 'channel-qris-fields',
      'channel-qr-file', 'channel-qr-url', 'channel-qr-path', 'channel-qr-preview', 'channel-qr-note',
      'channel-limit-note', 'channel-error', 'channel-error-text', 'channel-submit',
      'channel-submit-spinner', 'channel-submit-label', 'channels-count', 'channels-body',
      'channels-empty', 'channels-default', 'channels-default-label',
      'panel-setting', 'settings-form', 'setting-wa', 'setting-timezone', 'setting-timezone-field', 'setting-timezone-note',
      'setting-terms', 'setting-terms-note', 'settings-error', 'settings-error-text',
      'settings-submit', 'settings-submit-spinner', 'settings-submit-label', 'settings-saved-at',
      'panel-tampilan', 'branding-form', 'branding-note',
      'brand-site-name', 'brand-header-subtitle', 'brand-title-template',
      'brand-meta-description', 'brand-meta-keywords',
      'brand-header-icon', 'brand-logo-url', 'brand-banner-icon', 'brand-banner-icon-picks',
      'brand-banner-label',
      'brand-footer-brand', 'brand-tagline', 'brand-tagline-note', 'brand-invoice-note',
      'brand-theme', 'brand-theme-reset',
      'branding-error', 'branding-error-text', 'branding-submit',
      'branding-submit-spinner', 'branding-submit-label', 'branding-saved-at',
      'tpl-branding-note', 'tpl-branding-tagline-note',
      'copy-dialog', 'copy-form', 'copy-trip', 'copy-trip-search', 'copy-all', 'copy-list', 'copy-empty',
      'copy-error', 'copy-cancel', 'copy-submit', 'copy-spinner', 'copy-submit-label',
      'tracking-dialog', 'tracking-form', 'tracking-order-code', 'tracking-number',
      'tracking-manual-hint', 'tracking-url', 'tracking-error', 'tracking-cancel', 'tracking-save',
      'tracking-spinner', 'tracking-save-label',
      'tracking-unpaid-block', 'tracking-unpaid-amount', 'tracking-allow-unpaid',
      'settle-dialog', 'settle-form', 'settle-code', 'settle-amount', 'settle-error',
      'settle-cancel', 'settle-save', 'settle-spinner', 'settle-save-label',
      'order-edit-dialog', 'order-edit-form', 'order-edit-code', 'order-edit-wa',
      'order-edit-address', 'order-edit-courier', 'order-edit-error',
      'order-edit-cancel', 'order-edit-save', 'order-edit-spinner', 'order-edit-save-label',
      'order-scheme-form', 'order-scheme', 'order-scheme-note', 'order-scheme-save', 'order-scheme-error',
      'order-items-dialog', 'order-items-form', 'order-items-code', 'order-items-list',
      'order-items-empty', 'order-items-add-product', 'order-items-add-qty', 'order-items-add',
      'order-items-total', 'order-items-dp', 'order-items-remaining', 'order-items-hint',
      'order-items-error', 'order-items-cancel', 'order-items-save', 'order-items-spinner',
      'order-items-save-label',
      'order-fees-dialog', 'order-fees-form', 'order-fees-code', 'order-fees-list',
      'order-fees-empty', 'order-fees-add', 'order-fees-items', 'order-fees-additional',
      'order-fees-grand', 'order-fees-dp', 'order-fees-remaining', 'order-fees-hint',
      'order-fees-error', 'order-fees-cancel', 'order-fees-save', 'order-fees-spinner',
      'order-fees-save-label', 'order-fees-receipt-note',
      'order-purchase-dialog', 'order-purchase-code', 'order-purchase-list',
      'order-purchase-empty', 'order-purchase-note', 'order-purchase-add-label',
      'order-purchase-file', 'order-purchase-error', 'order-purchase-close',
      'invoice-dialog', 'invoice-code', 'invoice-preview', 'invoice-print',
      'invoice-print-button', 'invoice-share-button', 'invoice-wa-button',
      'invoice-close', 'invoice-close-top',
      'orders-fees-note', 'tpl-order-fees-note', 'tpl-order-fees-receipt-note',
      'orders-purchase-note', 'tpl-order-purchase-note',
    ];

    ids.forEach((id) => {
      els[id.replace(/-([a-z])/g, (_, char) => char.toUpperCase())] = document.getElementById(id);
    });

    els.tplProductRow = document.getElementById('tpl-product-row');
    els.tplTripRow = document.getElementById('tpl-trip-row');
    els.tplOrderRow = document.getElementById('tpl-order-row');
    els.tabs = Array.from(document.querySelectorAll('[data-tab]'));
    els.panels = {
      ringkasan: els.panelRingkasan,
      trip: els.panelTrip, produk: els.panelProduk, pesanan: els.panelPesanan,
      pesan: els.panelPesan, kategori: els.panelKategori, kurir: els.panelKurir,
      bank: els.panelBank, setting: els.panelSetting, tampilan: els.panelTampilan,
      metode: els.panelMetode,
    };
  };

  /* --------------------------------------------------------------- phases */
  const showPhase = (phase) => {
    els.adminBoot?.classList.toggle('hidden', phase !== 'boot');
    els.configError?.classList.toggle('hidden', phase !== 'config');

    const authVisible = phase === 'auth';
    els.authView?.classList.toggle('hidden', !authVisible);
    els.authView?.classList.toggle('grid', authVisible);

    const appVisible = phase === 'app';
    els.adminApp?.classList.toggle('hidden', !appVisible);
    if (els.adminApp) {
      els.adminApp.toggleAttribute('inert', !appVisible);
      els.adminApp.setAttribute('aria-hidden', String(!appVisible));
    }

    if (authVisible) window.setTimeout(() => els.loginEmail?.focus(), 60);
  };

  const selectTab = (name) => {
    Object.entries(els.panels).forEach(([key, panel]) => panel?.classList.toggle('hidden', key !== name));
    els.tabs.forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.tab === name)));
  };

  /* ---------------------------------------------------------------- login */
  const setLoginBusy = (busy) => {
    if (els.loginSubmit) {
      els.loginSubmit.disabled = busy;
      els.loginSubmit.setAttribute('aria-busy', String(busy));
    }
    els.loginSubmitSpinner?.classList.toggle('hidden', !busy);
    if (els.loginSubmitLabel) els.loginSubmitLabel.textContent = busy ? 'Memeriksa…' : 'Masuk ke panel';
  };

  const showLoginError = (message) => {
    const text = String(message ?? '').trim();
    els.loginError?.classList.toggle('hidden', !text);
    if (els.loginErrorText) els.loginErrorText.textContent = text;
  };

  const setSessionEmail = (email) => {
    if (els.adminEmail) els.adminEmail.textContent = String(email ?? '');
  };

  /* ----------------------------------------------------------------- trip */
  const toLocalInput = (value, timeZone = getDisplayTimezone()) => toZonedDateTimeInput(value, timeZone);

  /** The active trip's zone; the Setting mirror is the pre-0.37 fallback. */
  const tripTimezoneOf = (trip) => normalizeTimezone(trip?.timezone || trip?.admin_timezone || getDisplayTimezone());

  const TRIP_STATE_STYLES = {
    open: 'bg-emerald-50 text-emerald-700',
    schedule: 'bg-amber-50 text-amber-700',
    switch: 'bg-rose-50 text-rose-700',
    unknown: 'bg-slate-100 text-slate-500',
  };

  const TRIP_STATE_LABELS = {
    open: 'PO Dibuka',
    schedule: 'Ditutup otomatis',
    switch: 'PO Ditutup',
    unknown: 'Belum diatur',
  };

  /** The pill reports the *effective* state: the schedule wins over the switch. */
  const renderTripState = (trip) => {
    if (!els.tripStatePill) return;
    const state = tripClosedBy(trip) ?? 'open';
    els.tripStatePill.textContent = TRIP_STATE_LABELS[state];
    els.tripStatePill.className = `badge ${TRIP_STATE_STYLES[state]}`;
    els.tripStatePill.title =
      state === 'schedule'
        ? `Jadwal tutup ${formatDateTimeId(trip?.close_date, { timeZone: tripTimezoneOf(trip) })} sudah lewat, pemesanan ditutup otomatis.`
        : state === 'switch'
          ? 'Sakelar "PO dibuka" sedang dimatikan.'
          : '';
  };

  /** Warns while the date typed into the form is already in the past. */
  const syncCloseHint = () => {
    if (!els.tripCloseHint) return;
    const zone = els.tripTimezone?.value || getDisplayTimezone();
    const iso = fromZonedDateTimeInput(els.tripClose?.value, zone);
    const closesAt = iso ? new Date(iso).getTime() : NaN;
    els.tripCloseHint.classList.toggle('hidden', !(Number.isFinite(closesAt) && closesAt <= Date.now()));
  };

  const fillTripForm = (trip) => {
    if (!trip) return;
    const zone = tripTimezoneOf(trip);
    els.tripCity.value = String(trip.destination_city ?? '');
    els.tripExpiry.value = String(clampInt(trip.pending_dp_expiry_minutes ?? 60, 0, 20160));
    renderTripTimezoneOptions(zone);
    els.tripClose.value = toLocalInput(trip.close_date, zone);
    els.tripArrival.value = String(trip.arrival_estimate ?? '');
    if (els.tripDefaultScheme) {
      els.tripDefaultScheme.value = normalizePaymentScheme(trip.default_payment_scheme);
    }
    renderCourierDefaultOptions();
    els.tripOpen.checked = Boolean(trip.is_open);
    renderTripState(trip);
    syncCloseHint();
  };

  /** Store-wide settings: same singleton row, different tab. */
  const fillSettingsForm = (trip) => {
    if (!trip) return;
    if (els.settingWa) els.settingWa.value = String(trip.admin_whatsapp ?? '');
    renderTimezoneOptions(trip.admin_timezone);
    if (els.settingTerms) els.settingTerms.value = String(trip.terms_text ?? '');
    setTimezoneAvailable(AdminApi.supportsTimezone());
    setTermsAvailable(AdminApi.supportsTerms());
  };

  /**
   * Colour presets as a swatch grid. Built once from THEMES (the palette is
   * data, not markup) and then only re-checked, so filling the form cannot
   * replace the radio the operator just tapped.
   */
  const renderBrandingThemeOptions = () => {
    if (!els.brandTheme) return;
    if (!els.brandTheme.querySelector('input[name="theme"]')) {
      const swatches = Object.entries(THEMES).map(([key, preset]) => {
        const label = document.createElement('label');
        label.className = 'relative block cursor-pointer';

        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'theme';
        input.value = key;
        input.className = 'peer sr-only';

        const face = document.createElement('span');
        face.className = 'flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-2 transition hover:border-slate-300 peer-checked:border-slate-900 peer-checked:ring-2 peer-checked:ring-slate-900/15 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-slate-900 peer-disabled:cursor-not-allowed peer-disabled:opacity-60';

        const chip = document.createElement('span');
        chip.className = 'h-5 w-5 shrink-0 rounded-md ring-1 ring-inset ring-slate-900/10';
        chip.style.background =
          `linear-gradient(135deg, ${preset.colors['700']}, ${preset.colors['600']} 55%, ${preset.colors['500']})`;

        const name = document.createElement('span');
        name.className = 'truncate text-[11px] font-semibold text-slate-700';
        name.textContent = preset.label;

        face.append(chip, name);
        label.append(input, face);
        label.title = preset.hint || preset.label;
        return label;
      });
      els.brandTheme.replaceChildren(...swatches);
    }
    setBrandingTheme(selectedBrandingTheme());
  };

  const selectedBrandingTheme = () => {
    const checked = els.brandTheme?.querySelector('input[name="theme"]:checked');
    return normalizeTheme(checked?.value);
  };

  const setBrandingTheme = (key) => {
    if (!els.brandTheme) return;
    const target = normalizeTheme(key);
    els.brandTheme.querySelectorAll('input[name="theme"]').forEach((input) => {
      input.checked = input.value === target;
    });
  };

  /**
   * Brand form: the bundle is one jsonb object, so every field is filled from
   * it. The footer tagline is its own column but shares the tab, so it is
   * filled here and handed to the preview as a sibling of the bundle.
   */
  const fillBrandingForm = (trip) => {
    renderBrandingThemeOptions();
    const b = normalizeBranding(trip?.branding);
    if (els.brandSiteName) els.brandSiteName.value = b.site_name;
    if (els.brandHeaderSubtitle) els.brandHeaderSubtitle.value = b.header_subtitle;
    if (els.brandTitleTemplate) els.brandTitleTemplate.value = b.title_template;
    if (els.brandMetaDescription) els.brandMetaDescription.value = b.meta_description;
    if (els.brandMetaKeywords) els.brandMetaKeywords.value = b.meta_keywords;
    if (els.brandHeaderIcon) els.brandHeaderIcon.value = b.header_icon;
    if (els.brandLogoUrl) els.brandLogoUrl.value = b.logo_url;
    if (els.brandBannerIcon) els.brandBannerIcon.value = b.banner_icon;
    if (els.brandBannerLabel) els.brandBannerLabel.value = b.banner_label;
    if (els.brandFooterBrand) els.brandFooterBrand.value = b.footer_brand;
    if (els.brandTagline) els.brandTagline.value = String(trip?.footer_tagline ?? '');
    if (els.brandInvoiceNote) els.brandInvoiceNote.value = b.invoice_note;
    setBrandingTheme(b.theme);
    renderBrandingPreview({ ...b, tagline: trip?.footer_tagline });
    setBrandingAvailable(AdminApi.supportsBranding());
    setTaglineAvailable(AdminApi.supportsTagline());
  };

  /** Preview uses the preset hexes directly, so the admin panel stays unthemed. */
  const renderBrandingPreview = (value) => {
    const b = normalizeBranding(value);
    const preset = THEMES[b.theme] || THEMES[DEFAULT_THEME];
    const colors = preset.colors;

    const mark = document.querySelector('[data-brand-preview-mark]');
    if (mark) mark.style.backgroundColor = colors['600'];

    const icon = document.querySelector('[data-brand-preview-icon]');
    if (icon) icon.className = b.header_icon;

    const name = document.querySelector('[data-brand-preview-name]');
    if (name) name.textContent = b.site_name;

    const subtitle = document.querySelector('[data-brand-preview-subtitle]');
    if (subtitle) {
      subtitle.textContent = b.header_subtitle;
      subtitle.style.color = colors['600'];
    }

    const banner = document.querySelector('[data-brand-preview-banner]');
    if (banner) {
      banner.style.backgroundImage =
        `linear-gradient(135deg, ${colors['800']}, ${colors['700']} 55%, ${colors['500']})`;
    }
    const bannerIcon = document.querySelector('[data-brand-preview-banner-icon]');
    if (bannerIcon) bannerIcon.className = b.banner_icon;
    const bannerLabel = document.querySelector('[data-brand-preview-banner-label]');
    if (bannerLabel) bannerLabel.textContent = b.banner_label;

    const footer = document.querySelector('[data-brand-preview-footer]');
    if (footer) footer.textContent = b.footer_brand || '—';

    // The tagline is a column, not part of the bundle: trim it here the way
    // renderFooterTagline() does, and hide the line when there is nothing left.
    const tagline = String(value?.tagline ?? '').trim();
    const taglineEl = document.querySelector('[data-brand-preview-tagline]');
    if (taglineEl) taglineEl.textContent = tagline;
    const taglineRow = document.querySelector('[data-brand-preview-tagline-row]');
    if (taglineRow) taglineRow.classList.toggle('hidden', !tagline);

    const note = document.querySelector('[data-brand-preview-note]');
    if (note) note.textContent = b.invoice_note;
    const noteRow = document.querySelector('[data-brand-preview-note-row]');
    if (noteRow) noteRow.classList.toggle('hidden', !b.invoice_note);
  };

  /** Without 0.30.0 there is no branding column: lock the form and say what to run. */
  const setBrandingAvailable = (available) => {
    if (els.brandingForm) {
      els.brandingForm.querySelectorAll('input, textarea, select, button').forEach((field) => {
        field.disabled = !available;
      });
      els.brandingForm.classList.toggle('opacity-60', !available);
    }
    setMigrationNote(els.brandingNote, els.tplBrandingNote, !available);
  };

  const showBrandingError = (message) => {
    const text = String(message ?? '').trim();
    els.brandingError?.classList.toggle('hidden', !text);
    if (els.brandingErrorText) els.brandingErrorText.textContent = text;
  };

  const setBrandingBusy = (busy) => {
    if (els.brandingSubmit) {
      els.brandingSubmit.disabled = busy;
      els.brandingSubmit.setAttribute('aria-busy', String(busy));
    }
    els.brandingSubmitSpinner?.classList.toggle('hidden', !busy);
    if (els.brandingSubmitLabel) {
      els.brandingSubmitLabel.textContent = busy ? 'Menyimpan…' : 'Simpan tampilan';
    }
  };

  const setBrandingSavedAt = (date) => {
    if (els.brandingSavedAt) {
      els.brandingSavedAt.textContent = date ? `Terakhir disimpan ${formatDateTimeId(date)}` : '';
    }
  };

  const showSettingsError = (message) => {
    const text = String(message ?? '').trim();
    els.settingsError?.classList.toggle('hidden', !text);
    if (els.settingsErrorText) els.settingsErrorText.textContent = text;
  };

  const setSettingsBusy = (busy) => {
    if (els.settingsSubmit) {
      els.settingsSubmit.disabled = busy;
      els.settingsSubmit.setAttribute('aria-busy', String(busy));
    }
    els.settingsSubmitSpinner?.classList.toggle('hidden', !busy);
    if (els.settingsSubmitLabel) {
      els.settingsSubmitLabel.textContent = busy ? 'Menyimpan…' : 'Simpan pengaturan';
    }
  };

  const setSettingsSavedAt = (date) => {
    if (els.settingsSavedAt) {
      els.settingsSavedAt.textContent = date ? `Terakhir disimpan ${formatDateTimeId(date)}` : '';
    }
  };

  /** The "start a new trip" form has its own switch: it writes a different row. */
  const setStartTripBusy = (busy) => {
    if (els.tripStartSubmit) {
      els.tripStartSubmit.disabled = busy;
      els.tripStartSubmit.setAttribute('aria-busy', String(busy));
    }
    els.tripStartSpinner?.classList.toggle('hidden', !busy);
    if (els.tripStartLabel) els.tripStartLabel.textContent = busy ? 'Memproses…' : 'Mulai trip baru';
  };

  const setTripBusy = (busy) => {
    if (els.tripSubmit) {
      els.tripSubmit.disabled = busy;
      els.tripSubmit.setAttribute('aria-busy', String(busy));
    }
    els.tripSubmitSpinner?.classList.toggle('hidden', !busy);
    if (els.tripSubmitLabel) els.tripSubmitLabel.textContent = busy ? 'Menyimpan…' : 'Simpan pengaturan';
  };

  const setTripSavedAt = (date) => {
    if (els.tripSavedAt) els.tripSavedAt.textContent = date ? `Terakhir disimpan ${formatDateTimeId(date)}` : '';
  };

  /* -------------------------------------------------------------- products */
  /** The lists the admin edits, or the built-in ones before 0.15.0 is applied. */
  const categoryList = () => {
    const rows = AdminStore.get().lookups?.categories ?? [];
    return rows.length > 0
      ? rows.map((row) => ({ value: String(row.name ?? ''), label: String(row.name ?? '') }))
      : CATEGORIES.filter((item) => item.value !== 'all');
  };

  const courierList = () => {
    const rows = AdminStore.get().lookups?.couriers ?? [];
    return rows.length > 0
      ? rows.map((row) => ({ value: String(row.name ?? ''), label: String(row.name ?? '') }))
      : COURIERS;
  };

  /** Rebuilt after every catalogue change; the current choice survives if it still exists. */
  const renderCategoryOptions = () => {
    if (!els.productCategory) return;
    const list = categoryList();
    const current = els.productCategory.value;
    els.productCategory.replaceChildren(
      ...list.map((item) => {
        const option = document.createElement('option');
        option.value = item.value;
        option.textContent = item.label;
        return option;
      })
    );
    if (list.some((item) => item.value === current)) els.productCategory.value = current;
  };

  /** Fills the Produk filter menus; the current choices survive a lookup change. */
  const renderProductFilterOptions = () => {
    if (els.productsCategory) {
      const current = els.productsCategory.value || 'ALL';
      const options = [{ value: 'ALL', label: 'Semua kategori' }, ...categoryList()];
      els.productsCategory.replaceChildren(
        ...options.map((item) => {
          const option = document.createElement('option');
          option.value = item.value;
          option.textContent = item.label;
          return option;
        })
      );
      els.productsCategory.value = options.some((item) => item.value === current) ? current : 'ALL';
    }
    if (els.productsSort) {
      const current = els.productsSort.value || AdminApi.PRODUCT_SORT_DEFAULT;
      els.productsSort.replaceChildren(
        ...AdminApi.PRODUCT_SORTS.map((item) => {
          const option = document.createElement('option');
          option.value = item.id;
          option.textContent = item.label;
          return option;
        })
      );
      els.productsSort.value = AdminApi.normalizeProductSort(current);
    }
  };

  /** Mirrors the product query into the controls, so they show what is on screen. */
  const renderProductQuery = (query = {}) => {
    const search = String(query.search ?? '');
    const category = String(query.category || 'ALL');
    const availability = String(query.availability || 'ALL');
    const sort = AdminApi.normalizeProductSort(query.sort);
    if (els.productsSearch && document.activeElement !== els.productsSearch) {
      els.productsSearch.value = search;
    }
    if (els.productsCategory) els.productsCategory.value = category;
    if (els.productsAvailability) els.productsAvailability.value = availability;
    if (els.productsSort) els.productsSort.value = sort;
    els.productsFilterClear?.classList.toggle(
      'hidden',
      !search.trim()
        && category === 'ALL'
        && availability === 'ALL'
        && sort === AdminApi.PRODUCT_SORT_DEFAULT
    );
  };

  const editingId = () => editingKey;

  /** A row written before 0.12.0 has no allowance; its remainder is the best stand-in. */
  const perTripQuota = (product) =>
    Math.max(0, Math.trunc(Number(product?.quota_per_trip ?? product?.quota_available) || 0));

  const renderProductForm = (product) => {
    const editing = Boolean(product?.id);
    editingKey = editing ? String(product.id) : '';

    els.productId.value = editing ? String(product.id) : '';
    els.productFormTitle.textContent = editing ? 'Ubah Produk' : 'Tambah Produk';
    els.productSubmitLabel.textContent = editing ? 'Simpan perubahan' : 'Tambah produk';
    els.productCancel.classList.toggle('hidden', !editing);

    els.productName.value = editing ? String(product.name ?? '') : '';
    els.productDescription.value = editing ? String(product.description ?? '') : '';
    els.productCategory.value = editing ? String(product.category ?? 'Kuliner') : 'Kuliner';
    els.productStore.value = editing ? String(product.store_location ?? '') : '';
    els.productPrice.value = editing ? String(Math.trunc(Number(product.price) || 0)) : '';
    els.productFee.value = editing ? String(Math.trunc(Number(product.jastip_fee) || 0)) : '';
    // The form edits the allowance, not the remainder: saving a name change must
    // not restock the product.
    els.productQuota.value = editing ? String(perTripQuota(product)) : '';
    els.productImage.value = editing ? String(product.image_url ?? '') : '';

    if (els.productQuotaHint) {
      const left = Math.max(0, Math.trunc(Number(product?.quota_available) || 0));
      els.productQuotaHint.textContent = editing
        ? `Sisa trip ini: ${left} dari ${perTripQuota(product)}. Menaikkan kuota per trip menambah sisa, menurunkannya mengurangi sisa.`
        : 'Berapa unit yang bisa dibawa di satu trip. Kuota ini dipakai lagi setiap trip baru.';
    }

    showProductError('');
  };

  const showProductError = (message) => {
    const text = String(message ?? '').trim();
    els.productError?.classList.toggle('hidden', !text);
    if (els.productErrorText) els.productErrorText.textContent = text;
  };

  const setProductBusy = (busy) => {
    if (els.productSubmit) {
      els.productSubmit.disabled = busy;
      els.productSubmit.setAttribute('aria-busy', String(busy));
    }
    els.productSubmitSpinner?.classList.toggle('hidden', !busy);
    const editing = Boolean(editingKey);
    if (els.productSubmitLabel) {
      els.productSubmitLabel.textContent = busy
        ? 'Menyimpan…'
        : editing
          ? 'Simpan perubahan'
          : 'Tambah produk';
    }
  };

  const isArchived = (product) => Boolean(product?.archived_at);

  const buildProductRow = (product, { archived = false, trips = [] } = {}) => {
    const row = els.tplProductRow.content.firstElementChild.cloneNode(true);
    row.dataset.id = String(product.id);
    row.dataset.archived = String(archived);

    const name = String(product.name ?? '').trim() || 'Tanpa nama';
    row.querySelector('[data-name]').textContent = name;
    const meta = [product.category, product.store_location]
      .map((part) => String(part ?? '').trim())
      .filter(Boolean);
    if (archived) {
      const trip = Array.isArray(trips) ? trips.find((item) => item.id === product.trip_id) : null;
      meta.push(`Diarsipkan${trip ? ` · ${tripLabel(trip)}` : ''}`);
    }
    row.querySelector('[data-meta]').textContent = meta.join(' · ');
    row.querySelector('[data-price]').textContent = formatRupiah(product.price);
    row.querySelector('[data-fee]').textContent = formatRupiah(product.jastip_fee);

    const quota = Math.max(0, Math.trunc(Number(product.quota_available) || 0));
    const allowance = Number(product.quota_per_trip);
    const badge = row.querySelector('[data-quota]');
    if (archived) {
      badge.textContent = 'Arsip';
      badge.dataset.state = 'empty';
      badge.title = 'Produk diarsipkan; salin ke trip aktif untuk menjualnya lagi.';
    } else {
      // "left / allowance": the remainder alone cannot tell the admin whether 2
      // means "2 of 20, nearly gone" or "2 of 2, untouched".
      badge.textContent = Number.isFinite(allowance)
        ? `${quota}/${Math.max(0, Math.trunc(allowance))}`
        : String(quota);
      badge.dataset.state = quota === 0 ? 'empty' : quota <= 3 ? 'low' : 'ok';
      if (Number.isFinite(allowance)) {
        badge.title = `Sisa ${quota} dari ${Math.max(0, Math.trunc(allowance))} kuota per trip`;
      }
    }

    row.querySelector('[data-action="edit"]').classList.toggle('hidden', archived);
    row.querySelector('[data-action="copy"]').classList.toggle('hidden', !archived);
    row.querySelector('[data-action="restore"]').classList.toggle('hidden', !archived);
    row.querySelector('[data-action="edit"]').setAttribute('aria-label', `Ubah ${name}`);
    row.querySelector('[data-action="copy"]').setAttribute('aria-label', `Salin ${name} ke trip aktif`);
    row.querySelector('[data-action="restore"]').setAttribute('aria-label', `Pulihkan ${name} ke katalog aktif`);
    row.querySelector('[data-action="delete"]').setAttribute('aria-label', `Hapus ${name}`);
    return row;
  };

  const renderProducts = (products, {
    view = 'active', trips = [], total = 0, activeTotal = 0, archivedTotal = 0,
    page = 1, pageSize = 25, query = {},
  } = {}) => {
    const all = Array.isArray(products) ? products : [];
    const showArchived = view === 'archived';
    const list = all.filter((product) => isArchived(product) === showArchived);
    const activeCount = Number.isFinite(Number(activeTotal)) ? Number(activeTotal) : all.length;
    const archivedCount = Number.isFinite(Number(archivedTotal)) ? Number(archivedTotal) : 0;
    const totalCount = Number.isFinite(Number(total)) ? Number(total) : list.length;
    const filtered = Boolean(String(query.search ?? '').trim())
      || (query.category && query.category !== 'ALL')
      || (query.availability && query.availability !== 'ALL');

    if (els.productsViewActiveCount) {
      els.productsViewActiveCount.textContent = activeCount ? `(${activeCount})` : '';
    }
    if (els.productsViewArchivedCount) {
      els.productsViewArchivedCount.textContent = archivedCount ? `(${archivedCount})` : '';
    }
    els.productsViewActive?.setAttribute('aria-selected', String(!showArchived));
    els.productsViewArchived?.setAttribute('aria-selected', String(showArchived));

    if (els.productsEmpty) {
      els.productsEmpty.textContent = filtered
        ? 'Tidak ada produk yang cocok dengan filter.'
        : showArchived
          ? 'Belum ada produk di arsip.'
          : 'Belum ada produk. Tambahkan produk pertama di form atas.';
      els.productsEmpty.classList.toggle('hidden', totalCount > 0);
    }
    if (els.productsCount) {
      const totals = list.reduce((acc, item) => {
        acc.left += Math.max(0, Math.trunc(Number(item.quota_available) || 0));
        const allowance = Number(item.quota_per_trip);
        if (Number.isFinite(allowance)) {
          acc.per += Math.max(0, Math.trunc(allowance));
          acc.known = true;
        }
        return acc;
      }, { left: 0, per: 0, known: false });
      const pageLabel = totalCount > list.length
        ? `${list.length} dari ${totalCount} produk`
        : `${list.length} produk`;
      els.productsCount.textContent = list.length
        ? `${pageLabel} · ${totals.left}${totals.known ? ` dari ${totals.per}` : ''} kuota halaman ini`
        : '';
    }

    const pages = Math.max(1, Math.ceil(totalCount / Math.max(1, pageSize)));
    const current = Math.min(Math.max(1, Number(page) || 1), pages);
    if (els.productsPageInfo) {
      els.productsPageInfo.textContent = totalCount ? `Halaman ${current} dari ${pages}` : '';
    }
    if (els.productsPrev) els.productsPrev.disabled = current <= 1;
    if (els.productsNext) els.productsNext.disabled = current >= pages;

    const fragment = document.createDocumentFragment();
    list.forEach((product) => fragment.append(buildProductRow(product, { archived: showArchived, trips })));
    els.productsBody.replaceChildren(fragment);
  };

  const setProductsView = (view) => {
    const next = view === 'archived' ? 'archived' : 'active';
    els.productsViewActive?.setAttribute('aria-selected', String(next === 'active'));
    els.productsViewArchived?.setAttribute('aria-selected', String(next === 'archived'));
    return next;
  };

  /** Clones a migration note into view only when the schema is confirmed missing. */
  const setMigrationNote = (element, template, missing) => {
    if (!element) return;
    element.replaceChildren();
    element.classList.toggle('hidden', !missing);
    if (missing && template?.content) {
      element.append(template.content.cloneNode(true));
    }
  };

  /** Hides the archive/copy controls on a database that predates 0.21.0. */
  const setProductCatalogAvailable = (available, missing = false) => {
    if (els.tripStartProductsFresh) els.tripStartProductsFresh.disabled = !available;
    if (els.tripStartProductsKeep) els.tripStartProductsKeep.disabled = false;
    if (!available && els.tripStartProductsKeep) els.tripStartProductsKeep.checked = true;
    // The note is about a missing migration, so a transient read failure must
    // leave it hidden instead of telling the operator to run SQL.
    setMigrationNote(els.tripStartProductsNote, els.tplTripStartProductsNote, missing);
    els.productsCopyOpen?.classList.toggle('hidden', !available);
    setMigrationNote(els.productsCatalogNote, els.tplProductsCatalogNote, missing);
    els.productsViewActive?.closest('[role="tablist"]')?.classList.toggle('hidden', !available);
    if (!available) setProductsView('active');
  };

  /** The Trip tab warns how many products a FRESH start will archive. */
  const renderStartTripArchiveCount = (activeTotal) => {
    if (!els.tripStartArchiveCount) return;
    const active = Array.isArray(activeTotal)
      ? activeTotal.filter((product) => !isArchived(product)).length
      : Math.max(0, Math.trunc(Number(activeTotal) || 0));
    const fresh = els.tripStartProductsFresh?.checked !== false;
    els.tripStartArchiveCount.textContent = fresh && active > 0
      ? `${active} produk aktif akan diarsipkan dan hilang dari toko.`
      : '';
  };

  /* ---------------------------------------------------------------- orders */
  const nextStatus = (status) => {
    const index = ORDER_STATUS_FLOW.indexOf(status);
    return index >= 0 && index < ORDER_STATUS_FLOW.length - 1 ? ORDER_STATUS_FLOW[index + 1] : '';
  };

  /**
   * The wa.me URL for one order. The wording is the admin's: the template body
   * comes from trip_settings (or js/config.js when it was never edited) and is
   * filled with plain text, then encoded once here. Nothing in this path
   * touches innerHTML. A custom message is the exception: it opens the chat
   * with no prefilled text at all.
   * @param {object} order
   * @param {string} digits normalised phone number
   * @param {string} [templateId] defaults to the one that matches the status
   */
  const buildContactLink = (order, digits, templateId) => {
    if (templateId === CUSTOM_MESSAGE_ID) return `https://wa.me/${digits}`;

    const firstName = String(order?.customer_name ?? '').trim().split(/\s+/)[0] || 'Kak';
    const code = String(order?.order_code ?? '');
    const status = String(order?.status ?? '');
    const id = findMessageTemplate(templateId) ? templateId : messageTemplateFor(status);

    const lookup = new URL('cek.html', window.location.href);
    lookup.searchParams.set('kode', code);

    const banks = (AdminStore.get().bankAccounts ?? [])
      .filter((bank) => Number(bank?.selected_rank) > 0)
      .sort((left, right) => Number(left.selected_rank) - Number(right.selected_rank));
    const bankLabels = banks.map(formatBankAccount).filter(Boolean);

    // Additional fees are embedded on the order when 0.24.0 is applied. Before
    // that the token reads "—" rather than claiming a false Rp 0.
    const feeRows = Array.isArray(order?.order_fees) ? order.order_fees : null;
    const feesTotal = feeRows ? sumAdditionalFees(feeRows) : null;
    const totalAmount = Math.max(0, Math.trunc(Number(order?.total_amount) || 0));
    const subtotal = Math.max(0, totalAmount - (feesTotal ?? 0));
    // A settled order has collected the balance, so {{dibayar}} is the total and
    // {{sisa}} is 0 even though remaining_amount still records what was billed.
    const settledOrder = order?.settled === true || Boolean(order?.settled_at);
    const outstanding = hasOutstandingBalance(order);

    // One line per fee; the receipt link is included only when the stored URL
    // is still valid. The buyer-facing message must never carry a dead link.
    const feeBreakdown = (feeRows ?? []).map((fee) => {
      const label = String(fee?.label ?? '').trim() || 'Biaya tambahan';
      const amount = formatRupiah(fee?.amount);
      const link = feeReceiptUrl(fee);
      return link ? `- ${label}: ${amount}\n  Bukti: ${link}` : `- ${label}: ${amount}`;
    }).join('\n');

    const message = renderMessageTemplate(
      messageTemplateBody(id, AdminStore.get().messageTemplates),
      {
        nama: firstName,
        kode: code,
        total: formatRupiah(order?.total_amount),
        subtotal: formatRupiah(subtotal),
        biaya_tambahan: feeRows ? formatRupiah(feesTotal) : '—',
        rincian_biaya: feeRows ? (feeBreakdown || '—') : '—',
        dibayar: formatRupiah(settledOrder ? totalAmount : order?.dp_amount),
        sisa: formatRupiah(outstanding ? order?.remaining_amount : 0),
        akun_bank: formatBankAccounts(banks),
        akun_bank_1: bankLabels[0] ?? '',
        akun_bank_2: bankLabels[1] ?? '',
        kurir: String(order?.courier ?? '—'),
        resi: String(order?.tracking_number ?? '').trim() || '—',
        // A resi without a URL is allowed, so the default template must still
        // read as a sentence instead of "Lacak paketnya di —".
        link: String(order?.tracking_url ?? '').trim() || 'halaman cek pesanan',
        link_cek: lookup.href,
      }
    );

    // Point the customer at the lookup page, so "how far along is my order?"
    // stops arriving as a chat message. Skipped once the order is finished, and
    // skipped when the template already carries the URL.
    const finished = status === 'COMPLETED' || status === 'CANCELLED';
    const body = finished || message.includes(lookup.href)
      ? message
      : `${message}\n\nCek status kapan saja: ${lookup.href}`;

    return `https://wa.me/${digits}?text=${encodeURIComponent(body)}`;
  };

  const buildOrderRow = (order, productsById, tripsById = new Map()) => {
    const row = els.tplOrderRow.content.firstElementChild.cloneNode(true);
    row.dataset.id = String(order.id);

    row.querySelector('[data-code]').textContent = String(order.order_code ?? '—');
    row.querySelector('[data-date]').textContent = formatDateTimeId(order.created_at, { timeZone: order.trip_timezone });
    row.querySelector('[data-courier]').textContent = `Kurir: ${String(order.courier ?? '—')}`;

    // Which trip this order was placed under. Falls back to the snapshot when
    // the trips list is unavailable, so the line still means something.
    const tripEl = row.querySelector('[data-trip]');
    if (tripEl) {
      const trip = tripsById.get(String(order.trip_id ?? ''))
        ?? (order.trip_city ? { city: order.trip_city } : null);
      tripEl.textContent = trip ? tripLabel(trip) : '';
      tripEl.classList.toggle('hidden', !trip);
    }
    row.querySelector('[data-customer]').textContent = String(order.customer_name ?? '—');
    row.querySelector('[data-address]').textContent = String(order.shipping_address ?? '');

    const digits = normalizePhoneId(order.customer_wa);
    const waLink = row.querySelector('[data-wa]');
    waLink.textContent = digits ? `+${digits}` : String(order.customer_wa ?? '');
    waLink.href = digits ? `https://wa.me/${digits}` : '#';

    const items = Array.isArray(order.order_items) ? order.order_items : [];
    const pieces = items.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.quantity) || 0)), 0);
    row.querySelector('[data-items-summary]').textContent = `${items.length} produk · ${pieces} pcs`;

    const itemList = row.querySelector('[data-items]');
    const fragment = document.createDocumentFragment();
    items.forEach((item) => {
      const product = productsById.get(item.product_id);
      const li = document.createElement('li');

      const label = document.createElement('span');
      label.className = 'font-semibold text-slate-700';
      label.textContent = `${product?.name ?? 'Produk dihapus'} × ${item.quantity}`;
      li.append(label);

      const unit = Math.max(0, Math.trunc(Number(item.price_at_purchase) || 0))
        + Math.max(0, Math.trunc(Number(item.fee_at_purchase) || 0));
      const price = document.createElement('span');
      price.className = 'ml-1 text-slate-500';
      price.textContent = `(${formatRupiah(unit)}/pcs)`;
      li.append(price);

      if (item.notes) {
        const note = document.createElement('em');
        note.className = 'ml-1 block text-slate-500';
        note.textContent = `Catatan: ${item.notes}`;
        li.append(note);
      }

      fragment.append(li);
    });
    itemList.replaceChildren(fragment);

    const scheme = order.payment_scheme === 'FULL' ? 'FULL' : 'DP';

    row.querySelector('[data-total]').textContent = `Total ${formatRupiah(order.total_amount)}`;
    row.querySelector('[data-dp]').textContent =
      scheme === 'FULL'
        ? `Lunas ${formatRupiah(order.dp_amount)}`
        : `DP ${formatRupiah(order.dp_amount)}`;
    // A settled or cancelled order owes nothing, even though remaining_amount
    // still records the balance that was billed.
    const outstanding = hasOutstandingBalance(order) ? order.remaining_amount : 0;
    row.querySelector('[data-remaining]').textContent = `Sisa ${formatRupiah(outstanding)}`;

    const feeRows = Array.isArray(order.order_fees) ? order.order_fees : [];
    const feesTotal = sumAdditionalFees(feeRows);
    const feeReceipts = feeRows.filter((fee) => {
      const relation = fee.order_fee_receipts;
      const hasRelation = Array.isArray(relation) ? relation.length > 0 : Boolean(relation);
      return hasRelation || Boolean(fee.receipt);
    }).length;
    const feeLine = row.querySelector('[data-fees]');
    if (feeLine) {
      feeLine.textContent = feesTotal > 0
        ? `+ Biaya tambahan ${formatRupiah(feesTotal)}${feeReceipts > 0 ? ` · ${feeReceipts} bukti` : ''}`
        : '';
      feeLine.classList.toggle('hidden', feesTotal <= 0);
    }

    const select = row.querySelector('[data-status]');
    select.id = `order-status-${order.id}`;
    const current = ORDER_STATUS_LABELS[order.status] ? order.status : 'PENDING_DP';
    // Only targets the database will accept: forward steps plus cancellation,
    // and only the ones this database knows about (DISIAPKAN predates a
    // migration). The current status stays first so the select opens on it.
    const targets = statusTargets(current).filter((value) => availableStatuses().includes(value));
    select.replaceChildren(
      ...[current, ...targets].map((value) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = statusLabel(value, scheme);
        return option;
      })
    );
    select.value = current;
    select.dataset.previous = current;
    const final = ORDER_STATUS_TERMINAL.includes(current);
    select.disabled = final;
    select.title = final ? 'Pesanan sudah final, status tidak bisa diubah lagi.' : '';
    select.setAttribute(
      'aria-label',
      `Status pesanan ${order.order_code ?? ''}${final ? ' (sudah final)' : ''}`
    );
    row.querySelector('[data-status-label]')?.setAttribute('for', select.id);

    syncStatusAction(row, scheme);

    // Payment state is orthogonal to the workflow: a PURCHASED row can still
    // owe the DP balance. The badge is what stops an operator shipping it.
    const payBadge = row.querySelector('[data-pay-badge]');
    if (payBadge) {
      const state = paymentState(order);
      payBadge.textContent = state ? PAYMENT_STATE_LABELS[state] : '';
      payBadge.classList.toggle('hidden', !state);
      payBadge.dataset.state = state ?? '';
      payBadge.classList.remove(
        'bg-emerald-50', 'text-emerald-700', 'ring-emerald-200',
        'bg-amber-50', 'text-amber-700', 'ring-amber-200',
        'bg-slate-50', 'text-slate-600', 'ring-slate-200'
      );
      const tone = state === 'SETTLED'
        ? ['bg-emerald-50', 'text-emerald-700', 'ring-emerald-200']
        : state === 'BALANCE_DUE'
          ? ['bg-amber-50', 'text-amber-700', 'ring-amber-200']
          : ['bg-slate-50', 'text-slate-600', 'ring-slate-200'];
      payBadge.classList.add(...tone);
    }

    const settleButton = row.querySelector('[data-settle]');
    if (settleButton) {
      settleButton.classList.toggle(
        'hidden',
        !AdminApi.supportsSettlement() || paymentState(order) !== 'BALANCE_DUE'
      );
    }

    const contact = row.querySelector('[data-contact]');
    contact.href = buildContactLink(order, digits);
    contact.setAttribute('aria-label', `Hubungi ${order.customer_name ?? 'pembeli'} via WhatsApp`);

    // The picker is status-specific: the next useful template plus "Pesan
    // custom", which opens the chat without prefilled text.
    const message = row.querySelector('[data-message]');
    const messageSend = row.querySelector('[data-message-send]');
    if (message) {
      const options = messageOptionsForOrder(order);
      const elements = options.map((option) => {
        const element = document.createElement('option');
        element.value = option.id;
        element.textContent = option.label;
        return element;
      });
      message.append(...elements);
      message.value = '';
      message.disabled = !digits || options.length === 0;
      message.classList.toggle('hidden', options.length === 0);
      messageSend?.classList.toggle('hidden', options.length === 0);
      syncMessageAction(row);
    }

    const trackingNumber = String(order.tracking_number ?? '').trim();
    const trackingUrl = String(order.tracking_url ?? '').trim();
    const trackingLine = row.querySelector('[data-tracking-line]');
    if (trackingLine) {
      const parts = [trackingNumber ? `Resi ${trackingNumber}` : '', trackingUrl ? 'link tracking' : '']
        .filter(Boolean);
      trackingLine.textContent = parts.length > 0 ? parts.join(' · ') : '';
      trackingLine.classList.toggle('hidden', parts.length === 0);
    }

    // Only a shipped order has a resi to correct, and only a migrated database
    // has the column to store it in.
    const trackingButton = row.querySelector('[data-tracking]');
    if (trackingButton) {
      trackingButton.classList.toggle('hidden', order.status !== 'SHIPPED' || !AdminApi.supportsTracking());
      trackingButton.dataset.action = 'tracking';
    }

    // Contact/courier edits are offered on any non-terminal order once the RPC
    // exists. A finished order is a closed record.
    const editButton = row.querySelector('[data-edit-order]');
    if (editButton) {
      editButton.classList.toggle('hidden', final || !AdminApi.supportsOrderDetails());
    }

    // Product lines are frozen once shipped, and need the 0.23.3 RPC.
    const itemsButton = row.querySelector('[data-edit-items]');
    if (itemsButton) {
      itemsButton.classList.toggle(
        'hidden',
        final || order.status === 'SHIPPED' || !AdminApi.supportsOrderItems()
      );
    }

    // Fees move no stock, so they stay editable through SHIPPED; only a final
    // order or an un-migrated database hides the button.
    const feesButton = row.querySelector('[data-edit-fees]');
    if (feesButton) {
      feesButton.classList.toggle('hidden', final || !AdminApi.supportsOrderFees());
    }

    // Purchase receipts are documentation, so they appear from Barang Dibeli
    // onward (and stay viewable on a finished order). A cancelled order has
    // nothing to document, and the RPC refuses it anyway.
    const purchaseButton = row.querySelector('[data-purchase-receipts]');
    if (purchaseButton) {
      const purchaseStatuses = ['PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED'];
      purchaseButton.classList.toggle(
        'hidden',
        !AdminApi.supportsPurchaseReceipts() || !purchaseStatuses.includes(order.status)
      );
    }

    return row;
  };

  /**
   * Points a row's action button at the status that would be written: the
   * select's choice once the operator picks one, otherwise the next step of the
   * happy path. Nothing is written here — `applyStatus` only runs on a click.
   */
  const syncStatusAction = (row, scheme) => {
    const select = row?.querySelector('[data-status]');
    const button = row?.querySelector('[data-next]');
    if (!select || !button) return;

    const stored = select.dataset.previous ?? '';
    const pending = select.value && select.value !== stored ? select.value : '';
    const target = pending || nextStatus(stored);

    button.dataset.next = target;
    button.dataset.pending = pending ? '1' : '0';
    button.disabled = !target;
    button.textContent = target ? `${statusLabel(target, scheme)} →` : '—';
    button.title = !target
      ? 'Tidak ada langkah berikutnya'
      : pending
        ? 'Klik untuk menyimpan status pilihan.'
        : '';
  };

  /**
   * Enables a row's "Kirim" button once a message is picked. The picker only
   * stages the choice: a native select fires `change` on every arrow key, so
   * opening WhatsApp from there meant one tab per keypress.
   */
  const syncMessageAction = (row) => {
    const picker = row?.querySelector('[data-message]');
    const button = row?.querySelector('[data-message-send]');
    if (!picker || !button) return;
    const chosen = String(picker.value ?? '');
    button.disabled = !chosen || picker.disabled;
    button.title = chosen ? 'Kirim pesan ini lewat WhatsApp.' : 'Pilih pesan dulu.';
  };

  const ORDER_FILTER_ALL = 'ALL';

  /** Statuses the database in front of us actually accepts. */
  const availableStatuses = () => ORDER_STATUS_ORDER.filter(
    (value) => value !== 'DISIAPKAN' || AdminApi.supportsTracking()
  );

  const renderOrderFilterOptions = () => {
    if (!els.ordersStatus) return;
    const current = els.ordersStatus.value || ORDER_FILTER_ALL;
    // Rebuilt, not appended: this runs again after the feature probe and on
    // every refresh, and appending stacked a second copy of every option.
    const fragment = document.createDocumentFragment();
    [ORDER_FILTER_ALL, ...availableStatuses()].forEach((value) => {
      const option = document.createElement('option');
      option.value = value;
      // A filter cannot know the payment scheme of every row it will match, so
      // it uses the neutral wording rather than the DP or FULL one.
      option.textContent = value === ORDER_FILTER_ALL ? 'Semua status' : (ORDER_STATUS_SHORT[value] ?? value);
      fragment.append(option);
    });
    els.ordersStatus.replaceChildren(fragment);
    els.ordersStatus.value = availableStatuses().includes(current) || current === ORDER_FILTER_ALL
      ? current
      : ORDER_FILTER_ALL;
  };

  /**
   * The courier filter is built from COURIERS (config.js), so it can only offer a
   * label the storefront is able to write. Orders carrying a label from before
   * that menu existed will only match "Semua kurir".
   */
  const renderCourierFilterOptions = () => {
    if (!els.ordersKurir) return;
    const list = courierList();
    const current = els.ordersKurir.value || ORDER_FILTER_ALL;
    const all = document.createElement('option');
    all.value = ORDER_FILTER_ALL;
    all.textContent = 'Semua kurir';

    const fragment = document.createDocumentFragment();
    fragment.append(all);
    list.forEach((courier) => {
      const option = document.createElement('option');
      option.value = courier.value;
      option.textContent = courier.label;
      fragment.append(option);
    });

    els.ordersKurir.replaceChildren(fragment);
    els.ordersKurir.value = list.some((courier) => courier.value === current)
      ? current
      : ORDER_FILTER_ALL;
  };

  const showCourierDefaultError = (message) => {
    const text = String(message ?? '').trim();
    els.courierDefaultError?.classList.toggle('hidden', !text);
    if (els.courierDefaultError) els.courierDefaultError.textContent = text;
  };

  /** The admin's saved courier, or the empty "bawaan" option. */
  const renderCourierDefaultOptions = () => {
    if (!els.courierDefault) return;
    const list = courierList();
    const saved = String(AdminStore.get().trip?.default_courier ?? '').trim();
    const fallback = document.createElement('option');
    fallback.value = '';
    fallback.textContent = 'Otomatis (bawaan)';

    const options = list.map((courier) => {
      const option = document.createElement('option');
      option.value = courier.value;
      option.textContent = courier.label;
      return option;
    });
    els.courierDefault.replaceChildren(fallback, ...options);
    els.courierDefault.value = list.some((courier) => courier.value === saved) ? saved : '';
    els.courierDefault.disabled = !AdminApi.supportsDefaultCourier() || list.length === 0;
    els.courierDefault.classList.toggle('opacity-60', els.courierDefault.disabled);
  };

  const setCourierDefaultAvailable = (available) => {
    if (els.courierDefaultNote) {
      els.courierDefaultNote.textContent = available
        ? ''
        : 'Kolom ini belum ada di database. Jalankan supabase/migrations/0.19.0-bank-holder-courier-limits.sql.';
      els.courierDefaultNote.classList.toggle('hidden', available);
    }
    if (els.courierDefault) {
      els.courierDefault.disabled = !available || courierList().length === 0;
      els.courierDefault.classList.toggle('opacity-60', els.courierDefault.disabled);
    }
  };

  /** Built once from AdminApi.ORDER_SORTS, so the menu and the query cannot drift. */
  const renderOrderSortOptions = () => {
    if (!els.ordersSort || els.ordersSort.dataset.ready === '1') return;
    AdminApi.ORDER_SORTS.forEach((sort) => {
      const option = document.createElement('option');
      option.value = sort.value;
      option.textContent = sort.label;
      els.ordersSort.append(option);
    });
    els.ordersSort.value = AdminApi.ORDER_SORT_DEFAULT;
    els.ordersSort.dataset.ready = '1';
  };

  const tripOptionLabel = (trip) => {
    const parts = [`${tripCode(trip)} · ${tripLabel(trip)}`];
    if (trip?.is_active) parts.push('aktif');
    if (trip?.archived_at) parts.push('arsip');
    return parts.join(' · ');
  };

  /**
   * Rebuilds the trip filter. The list is one page/search from the RPC, so a
   * selected trip that is not in the new page is kept as an extra option
   * instead of silently resetting the order filter to "Semua trip".
   */
  const renderTripFilterOptions = (trips, { selected = ORDER_FILTER_ALL, selectedTrip = null } = {}) => {
    if (!els.ordersTrip) return;
    const list = Array.isArray(trips) ? trips : [];
    const previous = String(selected ?? '') || els.ordersTrip.value || ORDER_FILTER_ALL;
    // The search replaces the options, so capture the current row's label
    // before the select is rebuilt: a trip outside the new page keeps it.
    const previousLabel = previous !== ORDER_FILTER_ALL
      ? (Array.from(els.ordersTrip.options).find((option) => option.value === previous)?.textContent ?? '')
      : '';

    // `city` is what the server searches (admin_list_trips uses ilike on
    // trips.city), so the local filter narrows the same field and cannot show
    // a code match that the debounced RPC is about to erase.
    const entries = [{ value: ORDER_FILTER_ALL, label: 'Semua trip', city: '' }];
    list.forEach((trip) => {
      entries.push({
        value: String(trip?.id ?? ''),
        label: tripOptionLabel(trip),
        city: String(trip?.city ?? ''),
      });
    });
    if (previous !== ORDER_FILTER_ALL && !entries.some((entry) => entry.value === previous)
      && (selectedTrip || previousLabel)) {
      entries.push({
        value: previous,
        label: selectedTrip ? tripOptionLabel(selectedTrip) : previousLabel,
        city: String(selectedTrip?.city ?? ''),
      });
    }

    const fragment = document.createDocumentFragment();
    entries.forEach((entry) => {
      const option = document.createElement('option');
      option.value = entry.value;
      option.textContent = entry.label;
      fragment.append(option);
    });
    els.ordersTrip.replaceChildren(fragment);
    els.ordersTrip.value = entries.some((entry) => entry.value === previous) ? previous : ORDER_FILTER_ALL;
    // Local search works on every schema; only the server refresh needs 0.22.0.
    if (els.ordersTripSearch) {
      els.ordersTripSearch.disabled = Boolean(els.ordersTrip?.disabled)
        || Boolean(els.ordersTripField?.classList.contains('hidden'));
    }
    tripFilterSource = entries;
    paintTripOptionList(tripFilterSource);
  };

  /** Mirrors the select into the visible button label and list selection. */
  const syncTripFilterLabel = () => {
    const current = String(els.ordersTrip?.value || ORDER_FILTER_ALL);
    if (els.ordersTripLabel) {
      els.ordersTripLabel.textContent = els.ordersTrip?.selectedOptions?.[0]?.textContent || 'Semua trip';
    }
    Array.from(els.ordersTripOptions?.querySelectorAll('[role="option"]') ?? []).forEach((item) => {
      item.setAttribute('aria-selected', String(item.dataset.value === current));
    });
  };

  const tripFilterOptionNodes = () => Array.from(els.ordersTripOptions?.querySelectorAll('[role="option"]') ?? []);

  /** Focus stays in the search input, so the active row is a data flag. */
  const setTripFilterActive = (index) => {
    const nodes = tripFilterOptionNodes();
    tripFilterActive = nodes.length ? Math.max(0, Math.min(Number(index) || 0, nodes.length - 1)) : -1;
    nodes.forEach((node, position) => {
      node.dataset.active = String(position === tripFilterActive);
    });
    const active = nodes[tripFilterActive];
    if (active) {
      els.ordersTripSearch?.setAttribute('aria-activedescendant', active.id);
      active.scrollIntoView?.({ block: 'nearest' });
    } else {
      els.ordersTripSearch?.removeAttribute('aria-activedescendant');
    }
    return active ?? null;
  };

  const moveTripFilterActive = (delta) => {
    const nodes = tripFilterOptionNodes();
    if (!nodes.length) return null;
    const from = tripFilterActive < 0 ? 0 : tripFilterActive;
    setTripFilterActive(from + (Number(delta) || 0));
    return activeTripFilterValue();
  };

  const activeTripFilterValue = () => {
    const active = tripFilterOptionNodes()[tripFilterActive];
    return active ? String(active.dataset.value ?? '') : '';
  };

  const showTripFilterStatus = (message) => {
    const text = String(message ?? '').trim();
    if (!els.ordersTripEmpty) return;
    els.ordersTripEmpty.textContent = text || 'Tidak ada trip yang cocok.';
    els.ordersTripEmpty.classList.toggle('hidden', !text);
  };

  /** Paints one list page from the snapshot; the search filters this view only. */
  const paintTripOptionList = (options) => {
    if (!els.ordersTripOptions) return;
    const current = String(els.ordersTrip?.value || ORDER_FILTER_ALL);
    const fragment = document.createDocumentFragment();
    options.forEach((entry, index) => {
      const item = document.createElement('li');
      item.id = `orders-trip-opt-${index}`;
      item.setAttribute('role', 'option');
      item.dataset.value = entry.value;
      item.setAttribute('aria-selected', String(entry.value === current));
      item.textContent = entry.label;
      fragment.append(item);
    });
    els.ordersTripOptions.replaceChildren(fragment);
    showTripFilterStatus(options.length ? '' : 'Tidak ada trip yang cocok.');
    syncTripFilterLabel();
    const selectedIndex = options.findIndex((entry) => entry.value === current);
    setTripFilterActive(selectedIndex >= 0 ? selectedIndex : 0);
  };

  /** Local, instant narrowing; the debounced RPC refreshes the page behind it. */
  const filterTripOptionList = (term) => {
    const needle = String(term ?? '').trim().toLocaleLowerCase();
    const options = needle
      ? tripFilterSource.filter((entry) => (entry.city || entry.label).toLocaleLowerCase().includes(needle))
      : tripFilterSource;
    paintTripOptionList(options);
    return options.length;
  };

  const setTripFilterOpen = (open) => {
    const isOpen = Boolean(open);
    els.ordersTripPanel?.classList.toggle('hidden', !isOpen);
    els.ordersTripButton?.setAttribute('aria-expanded', String(isOpen));
    els.ordersTripSearch?.setAttribute('aria-expanded', String(isOpen));
    els.ordersTripCaret?.classList.toggle('rotate-180', isOpen);
    if (!isOpen) {
      tripFilterActive = -1;
      tripFilterOptionNodes().forEach((node) => { node.dataset.active = 'false'; });
      els.ordersTripSearch?.removeAttribute('aria-activedescendant');
      return;
    }
    if (els.ordersTripSearch) {
      els.ordersTripSearch.value = '';
      els.ordersTripSearch.disabled = Boolean(els.ordersTrip?.disabled);
      els.ordersTripSearch.focus({ preventScroll: true });
    }
    paintTripOptionList(tripFilterSource);
  };

  const buildTripRow = (trip) => {
    const row = els.tplTripRow.content.firstElementChild.cloneNode(true);
    row.dataset.tripId = String(trip?.id ?? '');
    row.dataset.archived = String(Boolean(trip?.archived_at));
    row.dataset.active = String(Boolean(trip?.is_active));

    row.querySelector('[data-city]').textContent = tripCode(trip);
    const meta = [tripLabel(trip)];
    if (trip?.is_active) meta.push('Aktif');
    if (trip?.archived_at) meta.push('Arsip');
    row.querySelector('[data-meta]').textContent = meta.join(' · ');
    row.querySelector('[data-orders]').textContent = Number.isFinite(Number(trip?.order_count))
      ? String(Math.max(0, Math.trunc(Number(trip.order_count))))
      : '—';
    row.querySelector('[data-products]').textContent = Number.isFinite(Number(trip?.product_count))
      ? String(Math.max(0, Math.trunc(Number(trip.product_count))))
      : '—';

    const archive = row.querySelector('[data-trip-action="archive"]');
    const restore = row.querySelector('[data-trip-action="restore"]');
    const copy = row.querySelector('[data-trip-action="copy"]');
    archive.classList.toggle('hidden', Boolean(trip?.is_active) || Boolean(trip?.archived_at));
    restore.classList.toggle('hidden', !trip?.archived_at);
    copy.classList.toggle('hidden', Boolean(trip?.is_active));
    archive.setAttribute('aria-label', `Arsipkan trip ${trip?.city ?? ''}`);
    restore.setAttribute('aria-label', `Pulihkan trip ${trip?.city ?? ''}`);
    copy.setAttribute('aria-label', `Salin produk dari trip ${trip?.city ?? ''}`);
    return row;
  };

  const renderTripsList = (trips, { total = 0, page = 1, pageSize = 10, includeArchived = false, scalingSupported = false, scalingMissing = false } = {}) => {
    if (!els.tripsBody) return;
    const list = Array.isArray(trips) ? trips : [];
    const fragment = document.createDocumentFragment();
    list.forEach((trip) => fragment.append(buildTripRow(trip)));
    els.tripsBody.replaceChildren(fragment);
    els.tripsEmpty?.classList.toggle('hidden', list.length > 0);
    // A transient trips read leaves the flag unknown; only a confirmed schema
    // miss should tell the operator to run the migration.
    setMigrationNote(els.tripsNote, els.tplTripsNote, !scalingSupported && scalingMissing);
    if (els.tripsShowArchived) {
      els.tripsShowArchived.checked = Boolean(includeArchived);
      els.tripsShowArchived.disabled = !scalingSupported;
    }
    if (els.tripsSearch) els.tripsSearch.disabled = !scalingSupported;

    const pages = scalingSupported
      ? Math.max(1, Math.ceil((Number(total) || 0) / Math.max(1, pageSize)))
      : 1;
    const current = Math.min(Math.max(1, Number(page) || 1), pages);
    if (els.tripsPageInfo) {
      els.tripsPageInfo.textContent = total
        ? (scalingSupported ? `Halaman ${current} dari ${pages} · ${total} trip` : `${total} trip`)
        : '';
    }
    if (els.tripsPrev) els.tripsPrev.disabled = !scalingSupported || current <= 1;
    if (els.tripsNext) els.tripsNext.disabled = !scalingSupported || current >= pages;
  };

  /**
   * Before 0.11.0 there is no trips table and no orders.trip_id: the filter is
   * hidden rather than shown empty, and one line says what to run.
   * @param {boolean} available
   */
  const setTripAttributionAvailable = (available) => {
    els.ordersTripField?.classList.toggle('hidden', !available);
    setMigrationNote(els.ordersTripNote, els.tplOrdersTripNote, !available);
    // The search lives inside the panel and filters locally on any schema, so
    // it is never hidden; only the server refresh needs 0.22.0.
    if (!available) setTripFilterOpen(false);
    if (els.ordersTripSearch) els.ordersTripSearch.disabled = !available;
  };

  /** Without 0.13.0 the tagline column is missing: lock just that field. */
  const setTaglineAvailable = (available) => {
    const brandingReady = AdminApi.supportsBranding();
    // setBrandingAvailable() disables the whole form on a pre-0.30.0 database,
    // so this must never re-enable one field inside it.
    const locked = !available || !brandingReady;
    if (els.brandTagline) {
      els.brandTagline.disabled = locked;
      els.brandTagline.classList.toggle('opacity-60', locked);
    }
    // Only worth naming the migration when the rest of the tab works; a
    // pre-0.30.0 database already shows the branding note.
    setMigrationNote(els.brandTaglineNote, els.tplBrandingTaglineNote, !available && brandingReady);
  };

  /** Without 0.17.0 there is nowhere to store the terms: same treatment. */
  const setTermsAvailable = (available) => {
    if (els.settingTerms) {
      els.settingTerms.disabled = !available;
      els.settingTerms.classList.toggle('opacity-60', !available);
    }
    setMigrationNote(els.settingTermsNote, els.tplSettingTermsNote, !available);
  };

  /** Without 0.14.0 the default-scheme column is not there: same treatment. */
  const setSchemeAvailable = (available) => {
    if (els.tripDefaultScheme) {
      els.tripDefaultScheme.disabled = !available;
      els.tripDefaultScheme.classList.toggle('opacity-60', !available);
    }
    setMigrationNote(els.tripSchemeNote, els.tplTripSchemeNote, !available);
  };

  /* -------------------------------------------------------------- ringkasan */
  const DASH_STATUS_STYLES = {
    PENDING_DP: 'bg-amber-50 text-amber-700',
    DP_PAID: 'bg-sky-50 text-sky-700',
    PURCHASED: 'bg-indigo-50 text-indigo-700',
    DISIAPKAN: 'bg-violet-50 text-violet-700',
    SHIPPED: 'bg-blue-50 text-blue-700',
    COMPLETED: 'bg-emerald-50 text-emerald-700',
    CANCELLED: 'bg-rose-50 text-rose-700',
  };

  const putText = (element, value) => {
    if (element) element.textContent = value == null ? '' : String(value);
  };

  const cloneDashRow = (template) => template?.content?.firstElementChild?.cloneNode(true) ?? null;

  const clearDashboard = () => {
    lastDashboardRender = null;
    putText(els.dashboardNote, '');
    els.dashBody?.classList.remove('hidden');
    [els.dashKpiDp, els.dashKpiDpAmount, els.dashKpiDue, els.dashKpiDueAmount,
      els.dashKpiOverdue, els.dashKpiOverdueHint, els.dashKpiStock, els.dashKpiStockHint]
      .forEach((element) => putText(element, '—'));
    putText(els.dashUpdated, '');
    putText(els.dashAgingHint, '');
    if (els.dashScope) els.dashScope.value = 'ALL';
    els.dashStatusList?.replaceChildren();
    els.dashAgingList?.replaceChildren();
    els.dashStockList?.replaceChildren();
    els.dashEventsList?.replaceChildren();
    els.dashAgingEmpty?.classList.add('hidden');
    els.dashStockEmpty?.classList.add('hidden');
    els.dashEventsEmpty?.classList.add('hidden');
  };

  const renderDashboard = (data, meta = {}) => {
    const supported = meta.supported !== false;
    const scope = meta.scope === 'ACTIVE' ? 'ACTIVE' : 'ALL';
    if (lastDashboardRender
        && lastDashboardRender.data === data
        && lastDashboardRender.supported === supported
        && lastDashboardRender.scope === scope) {
      return;
    }
    lastDashboardRender = { data, supported, scope };

    setMigrationNote(els.dashboardNote, els.tplDashboardNote, !supported);
    els.dashBody?.classList.toggle('hidden', !supported);
    if (els.dashScope) els.dashScope.value = scope;
    if (!supported) {
      putText(els.dashUpdated, '');
      return;
    }
    if (!data) return;

    const money = data.money ?? {};
    const aging = data.dp_aging ?? {};
    const stock = data.stock ?? {};
    const expiry = Number(data.expiry_minutes) || 0;

    putText(els.dashKpiDp, money.awaiting_dp_count ?? 0);
    putText(els.dashKpiDpAmount, `${formatRupiah(money.awaiting_dp_amount ?? 0)} belum masuk`);
    putText(els.dashKpiDue, money.balance_due_count ?? 0);
    putText(els.dashKpiDueAmount, `${formatRupiah(money.balance_due_amount ?? 0)} tersisa`);
    putText(els.dashKpiOverdue, aging.overdue_count ?? 0);
    putText(
      els.dashKpiOverdueHint,
      expiry > 0 ? `Batas ${formatDurationId(expiry)}` : 'Pengecekan otomatis dimatikan',
    );
    const outCount = Number(stock.out_of_stock_count) || 0;
    const lowCount = Number(stock.low_stock_count) || 0;
    putText(els.dashKpiStock, outCount + lowCount);
    putText(els.dashKpiStockHint, `${outCount} habis · ${lowCount} menipis`);
    putText(els.dashUpdated, data.generated_at ? `Diperbarui ${formatDateTimeId(data.generated_at, { timeZone: data.timezone })}` : '');

    if (els.dashStatusList) {
      els.dashStatusList.replaceChildren();
      ORDER_STATUS_ORDER.forEach((status) => {
        const node = cloneDashRow(els.tplDashStatusRow);
        if (!node) return;
        putText(node.querySelector('.dash-status-label'), ORDER_STATUS_LABELS[status] ?? status);
        const count = node.querySelector('.dash-status-count');
        if (count) {
          putText(count, data.status_counts?.[status] ?? 0);
          count.className = `dash-status-count badge ${DASH_STATUS_STYLES[status] ?? 'bg-slate-100 text-slate-600'}`;
        }
        els.dashStatusList.append(node);
      });
    }

    const overdue = Array.isArray(aging.overdue) ? aging.overdue : [];
    putText(
      els.dashAgingHint,
      expiry > 0
        ? `Lewat ${formatDurationId(expiry)} sejak dibuat.`
        : 'Batas DP otomatis dimatikan (pending_dp_expiry_minutes = 0).',
    );
    if (els.dashAgingList) {
      els.dashAgingList.replaceChildren();
      overdue.forEach((row) => {
        const node = cloneDashRow(els.tplDashAgingRow);
        if (!node) return;
        putText(node.querySelector('.dash-aging-code'), row.order_code);
        putText(node.querySelector('.dash-aging-age'), formatDurationId(row.age_minutes));
        putText(
          node.querySelector('.dash-aging-detail'),
          `Nilai ${formatRupiah(row.dp_amount ?? 0)} · dibuat ${formatDateTimeId(row.created_at, { withTime: false, timeZone: row.trip_timezone || data.timezone })}`,
        );
        els.dashAgingList.append(node);
      });
    }
    els.dashAgingEmpty?.classList.toggle('hidden', overdue.length > 0);

    const out = Array.isArray(stock.out_of_stock) ? stock.out_of_stock : [];
    const low = Array.isArray(stock.low_stock) ? stock.low_stock : [];
    if (els.dashStockList) {
      els.dashStockList.replaceChildren();
      [
        ...out.map((product) => ({ product, kind: 'out' })),
        ...low.map((product) => ({ product, kind: 'low' })),
      ].forEach(({ product, kind }) => {
        const node = cloneDashRow(els.tplDashStockRow);
        if (!node) return;
        putText(node.querySelector('.dash-stock-name'), `${product.name} · ${product.category}`);
        const count = node.querySelector('.dash-stock-count');
        if (count) {
          putText(count, kind === 'out' ? 'Habis' : `sisa ${product.quota_available}/${product.quota_per_trip}`);
          count.className = `dash-stock-count text-xs font-semibold ${kind === 'out' ? 'text-rose-600' : 'text-amber-600'}`;
        }
        els.dashStockList.append(node);
      });
    }
    els.dashStockEmpty?.classList.toggle('hidden', out.length + low.length > 0);

    const events = Array.isArray(data.recent_events) ? data.recent_events : [];
    if (els.dashEventsList) {
      els.dashEventsList.replaceChildren();
      events.forEach((event) => {
        const node = cloneDashRow(els.tplDashEventRow);
        if (!node) return;
        putText(node.querySelector('.dash-event-code'), event.order_code);
        const from = event.from_status
          ? (ORDER_STATUS_LABELS[event.from_status] ?? event.from_status)
          : 'Baru';
        const to = ORDER_STATUS_LABELS[event.to_status] ?? event.to_status;
        putText(node.querySelector('.dash-event-change'), `${from} → ${to} · ${event.actor ? 'Admin' : 'Sistem'}`);
        putText(node.querySelector('.dash-event-time'), formatDateTimeId(event.created_at, { timeZone: event.trip_timezone || data.timezone }));
        els.dashEventsList.append(node);
      });
    }
    els.dashEventsEmpty?.classList.toggle('hidden', events.length > 0);
  };

  /**
   * @param {object[]} orders rows on this page
   * @param {object[]} products
   * @param {{ total: number, page: number, pending: number, status: string, search: string,
   *           trip?: string, courier?: string, trips?: object[] }} meta
   */
  const renderOrders = (orders, products, meta = {}) => {
    const list = Array.isArray(orders) ? orders : [];
    const productsById = new Map((products ?? []).map((product) => [product.id, product]));
    const tripsById = new Map((meta.trips ?? []).map((trip) => [String(trip.id), trip]));

    const total = Math.max(0, Math.trunc(Number(meta.total) || 0));
    const size = Math.max(1, Math.trunc(Number(AdminApi.ORDER_PAGE_SIZE) || 25));
    const pages = Math.max(1, Math.ceil(total / size));
    const page = Math.min(Math.max(1, Math.trunc(Number(meta.page) || 1)), pages);
    const status = String(meta.status || ORDER_FILTER_ALL);
    const trip = String(meta.trip || ORDER_FILTER_ALL);
    const courier = String(meta.courier || ORDER_FILTER_ALL);
    const search = String(meta.search ?? '');
    const filtering = status !== ORDER_FILTER_ALL
      || trip !== ORDER_FILTER_ALL
      || courier !== ORDER_FILTER_ALL
      // A term that sanitises to nothing (for example "%") did not filter.
      || Boolean(sanitizeFilterTerm(search));

    const pending = Math.max(0, Math.trunc(Number(meta.pending) || 0));
    // The store notifies for unrelated changes (templates, banks, lookups). Do
    // not rebuild the rows then: it would discard a staged status or message.
    const sameRender = lastOrdersRender
      && lastOrdersRender.orders === orders
      && lastOrdersRender.products === products
      && lastOrdersRender.trips === meta.trips
      && lastOrdersRender.total === total
      && lastOrdersRender.page === page
      && lastOrdersRender.pending === pending
      && lastOrdersRender.status === status
      && lastOrdersRender.trip === trip
      && lastOrdersRender.courier === courier
      && lastOrdersRender.search === search
      && lastOrdersRender.timezone === getDisplayTimezone();
    if (sameRender) return;
    lastOrdersRender = {
      orders, products, trips: meta.trips, total, page, pending,
      status, trip, courier, search, timezone: getDisplayTimezone(),
    };

    if (els.ordersCount) {
      els.ordersCount.textContent = String(pending);
      els.ordersCount.classList.toggle('hidden', pending === 0);
      els.ordersCount.title = `${pending} pesanan menunggu pembayaran`;
    }

    if (els.ordersEmpty) {
      const empty = list.length === 0;
      els.ordersEmpty.classList.toggle('hidden', !empty);
      els.ordersEmpty.textContent = filtering
        ? 'Tidak ada pesanan yang cocok. Coba status lain atau kata kunci yang berbeda.'
        : 'Belum ada pesanan masuk.';
    }

    if (els.ordersSummary) {
      const first = total === 0 ? 0 : (page - 1) * size + 1;
      const last = Math.min(total, page * size);
      els.ordersSummary.textContent = total === 0
        ? (filtering ? 'Tidak ada pesanan yang cocok dengan filter ini.' : 'Belum ada pesanan.')
        : `Menampilkan ${first}–${last} dari ${total} pesanan${filtering ? ' (difilter)' : ''}.`;
    }

    if (els.ordersPageInfo) els.ordersPageInfo.textContent = `Halaman ${page} dari ${pages}`;
    if (els.ordersPrev) els.ordersPrev.disabled = page <= 1;
    if (els.ordersNext) els.ordersNext.disabled = page >= pages;

    const fragment = document.createDocumentFragment();
    list.forEach((order) => fragment.append(buildOrderRow(order, productsById, tripsById)));
    els.ordersBody.replaceChildren(fragment);
  };

  /** Mirrors the query into the controls, so they always show what is on screen. */
  const renderOrderQuery = (query = {}) => {
    const status = String(query.status || ORDER_FILTER_ALL);
    const search = String(query.search ?? '');
    const trip = String(query.trip || ORDER_FILTER_ALL);
    const courier = String(query.courier || ORDER_FILTER_ALL);
    const sort = AdminApi.normalizeOrderSort(query.sort);
    if (els.ordersStatus) els.ordersStatus.value = status;
    if (els.ordersTrip) els.ordersTrip.value = trip;
    syncTripFilterLabel();
    if (els.ordersKurir) els.ordersKurir.value = courier;
    if (els.ordersSort) els.ordersSort.value = sort;
    if (els.ordersSearch && document.activeElement !== els.ordersSearch) {
      els.ordersSearch.value = search;
    }
    // Reset clears every control, not just the search box: it has to appear
    // whenever any of them differs from the default.
    els.ordersSearchClear?.classList.toggle(
      'hidden',
      !search.trim()
        && status === ORDER_FILTER_ALL
        && trip === ORDER_FILTER_ALL
        && courier === ORDER_FILTER_ALL
        && sort === AdminApi.ORDER_SORT_DEFAULT
    );
  };

  const showOrdersError = (message) => {
    const text = String(message ?? '').trim();
    els.ordersError?.classList.toggle('hidden', !text);
    if (els.ordersErrorText) els.ordersErrorText.textContent = text;
  };

  const setOrdersBusy = (busy) => {
    if (els.ordersRefresh) {
      els.ordersRefresh.disabled = busy;
      els.ordersRefresh.setAttribute('aria-busy', String(busy));
    }
    // The search box stays usable mid-request: typing ahead is normal, and the
    // debounce already collapses it into one query. Paging buttons are left to
    // renderOrders(), which owns their enabled state — a second click while a
    // request runs is queued by loadOrders().
    if (els.ordersStatus) els.ordersStatus.disabled = busy;
    if (els.ordersTrip) els.ordersTrip.disabled = busy;
    if (els.ordersTripButton) els.ordersTripButton.disabled = busy;
    if (els.ordersTripSearch) els.ordersTripSearch.disabled = busy;
    if (els.ordersKurir) els.ordersKurir.disabled = busy;
    if (els.ordersSort) els.ordersSort.disabled = busy;
    els.ordersBody?.setAttribute('aria-busy', String(busy));
  };

  /** Wipes every rendered value; used on sign-out. */
  const clearSensitive = () => {
    editingKey = '';
    lastOrdersRender = null;
    els.trackingDialog?.close?.();
    els.copyDialog?.close?.();
    els.orderFeesDialog?.close?.();
    els.invoiceDialog?.close?.();
    els.invoicePreview?.replaceChildren();
    els.invoicePrint?.replaceChildren();
    els.copyList?.replaceChildren();
    showCopyError('');
    setProductsView('active');
    els.tripForm?.reset();
    els.settingsForm?.reset();
    els.productForm?.reset();
    els.productId.value = '';
    els.productFormTitle.textContent = 'Tambah Produk';
    els.productCancel.classList.add('hidden');
    els.productsBody.replaceChildren();
    els.ordersBody.replaceChildren();
    // Bank rows and the bank form are PII too: a hidden dashboard must not
    // leave account numbers in the DOM for the next session to find.
    bankRows = [];
    els.banksBody?.replaceChildren();
    els.bankForm?.reset();
    if (els.bankId) els.bankId.value = '';
    if (els.bankFormTitle) els.bankFormTitle.textContent = 'Tambah Bank';
    if (els.bankSubmitLabel) els.bankSubmitLabel.textContent = 'Tambah bank';
    els.bankCancel?.classList.add('hidden');
    if (els.banksCount) els.banksCount.textContent = '';
    els.banksEmpty?.classList.add('hidden');
    // Same rule for payment destinations: a provider label or account number
    // must not survive a sign-out in the hidden panel.
    channelRows = [];
    els.channelsBody?.replaceChildren();
    els.channelsDefault?.replaceChildren();
    els.channelForm?.reset();
    if (els.channelId) els.channelId.value = '';
    if (els.channelFormTitle) els.channelFormTitle.textContent = 'Tambah Metode Pembayaran';
    if (els.channelSubmitLabel) els.channelSubmitLabel.textContent = 'Tambah metode';
    els.channelCancel?.classList.add('hidden');
    if (els.channelsCount) els.channelsCount.textContent = '';
    els.channelsEmpty?.classList.add('hidden');
    if (els.channelQrPreview) {
      els.channelQrPreview.removeAttribute('src');
      els.channelQrPreview.classList.add('hidden');
    }
    showChannelError('');
    els.categoryList?.replaceChildren();
    els.courierList?.replaceChildren();
    if (els.categoryList) els.categoryList.dataset.stamp = '';
    if (els.courierList) els.courierList.dataset.stamp = '';
    if (els.categoriesCount) els.categoriesCount.textContent = '';
    if (els.couriersCount) els.couriersCount.textContent = '';
    els.categoriesEmpty?.classList.add('hidden');
    els.couriersEmpty?.classList.add('hidden');
    els.templatesList?.replaceChildren();
    if (els.templatesList) els.templatesList.dataset.stamp = '';
    showBankError('');
    showTemplatesError('');
    showLookupError('categories', '');
    showLookupError('couriers', '');
    showCourierDefaultError('');
    els.ordersCount?.classList.add('hidden');
    if (els.ordersCount) els.ordersCount.textContent = '';
    [els.ordersStatus, els.ordersTrip, els.ordersTripButton, els.ordersTripSearch, els.ordersKurir, els.ordersSort, els.ordersRefresh]
      .forEach((node) => { if (node) node.disabled = false; });
    if (els.ordersStatus) els.ordersStatus.value = ORDER_FILTER_ALL;
    if (els.ordersSearch) els.ordersSearch.value = '';
    if (els.ordersTrip) els.ordersTrip.value = ORDER_FILTER_ALL;
    setTripFilterOpen(false);
    tripFilterSource = [];
    els.ordersTripOptions?.replaceChildren();
    syncTripFilterLabel();
    if (els.ordersKurir) els.ordersKurir.value = ORDER_FILTER_ALL;
    if (els.ordersSort) els.ordersSort.value = AdminApi.ORDER_SORT_DEFAULT;
    els.ordersSearchClear?.classList.add('hidden');
    if (els.ordersSummary) els.ordersSummary.textContent = '';
    if (els.ordersPageInfo) els.ordersPageInfo.textContent = '';
    if (els.ordersPrev) els.ordersPrev.disabled = true;
    if (els.ordersNext) els.ordersNext.disabled = true;
    els.productsCount.textContent = '';
    els.productsEmpty?.classList.add('hidden');
    els.ordersEmpty?.classList.add('hidden');
    els.adminEmail.textContent = '';
    els.tripSavedAt.textContent = '';
    setSettingsSavedAt(null);
    showSettingsError('');
    if (els.tripStatePill) {
      els.tripStatePill.textContent = '—';
      els.tripStatePill.className = 'badge bg-slate-100 text-slate-600';
    }
    showProductError('');
    showOrdersError('');
    clearDashboard();
    selectTab('trip');
  };

  /* ---------------------------------------------------------------- toasts */
  const showToast = (message, variant = 'success') => {
    if (!els.toastRegion || !message) return;

    const toast = document.createElement('div');
    toast.className =
      'pointer-events-auto flex w-full max-w-sm translate-y-2 items-start gap-2.5 rounded-2xl bg-white px-4 py-3 text-sm font-medium text-slate-700 opacity-0 shadow-lg ring-1 ring-slate-200 transition-all duration-300';

    const icon = document.createElement('i');
    icon.className = `fa-solid ${TOAST_STYLES[variant] ?? TOAST_STYLES.info} mt-0.5`;
    icon.setAttribute('aria-hidden', 'true');

    const text = document.createElement('p');
    text.className = 'flex-1 leading-snug';
    text.textContent = message;

    toast.append(icon, text);
    els.toastRegion.append(toast);

    while (els.toastRegion.children.length > 3) els.toastRegion.firstElementChild?.remove();

    window.requestAnimationFrame(() => toast.classList.remove('translate-y-2', 'opacity-0'));
    window.setTimeout(() => {
      toast.classList.add('translate-y-2', 'opacity-0');
      window.setTimeout(() => toast.remove(), 320);
    }, 3600);
  };

  /* ------------------------------------------------------------- templates */
  /** One editor per template; the placeholder is the built-in wording. */
  const renderTemplates = (overrides) => {
    if (!els.templatesList) return;
    const map = overrides && typeof overrides === 'object' ? overrides : {};
    // Re-rendering would throw away an unsaved edit, so only rebuild when the
    // stored overrides actually changed.
    const stamp = JSON.stringify(map);
    if (els.templatesList.dataset.stamp === stamp) return;
    els.templatesList.dataset.stamp = stamp;
    const fragment = document.createDocumentFragment();

    MESSAGE_TEMPLATES.forEach((template) => {
      const card = document.createElement('div');
      card.className = 'rounded-xl border border-slate-200 p-3';

      const label = document.createElement('label');
      label.className = 'label';
      label.htmlFor = `template-${template.id}`;
      label.textContent = template.label;

      const area = document.createElement('textarea');
      area.id = `template-${template.id}`;
      area.dataset.template = template.id;
      area.rows = 3;
      area.maxLength = MESSAGE_TEMPLATE_MAX;
      area.className = 'field resize-y';
      area.placeholder = template.body;
      area.value = typeof map[template.id] === 'string' ? map[template.id] : '';
      area.disabled = !AdminApi.supportsTemplates();

      const hint = document.createElement('p');
      hint.className = 'mt-1 text-[11px] text-slate-500';
      const statuses = template.statuses.map((status) => statusLabel(status, 'DP')).join(', ');
      hint.textContent = statuses ? `Dipakai untuk status: ${statuses}` : 'Dikirim manual dari daftar pesanan.';

      card.append(label, area, hint);
      fragment.append(card);
    });

    els.templatesList.replaceChildren(fragment);
  };

  const renderTokens = () => {
    if (!els.templatesTokens) return;
    els.templatesTokens.replaceChildren(
      ...MESSAGE_TOKENS.map(({ token, label }) => {
        const li = document.createElement('li');
        const code = document.createElement('code');
        code.className = 'rounded bg-white px-1 font-mono text-[11px] text-brand-700';
        code.textContent = `{{${token}}}`;
        li.append(code, document.createTextNode(` ${label}`));
        return li;
      })
    );
  };

  const showTemplatesError = (message) => {
    if (!els.templatesError) return;
    els.templatesError.textContent = String(message ?? '');
    els.templatesError.classList.toggle('hidden', !message);
  };

  /* -------------------------------------------------------------- timezone */
  /**
   * Rebuilds one timezone menu and keeps a stored zone outside it selectable,
   * so an older IANA value is never silently rewritten by a save.
   */
  const fillTimezoneSelect = (select, selectedZone) => {
    if (!select) return;
    const zone = normalizeTimezone(selectedZone);
    const exact = TIMEZONE_OPTIONS.some((option) => option.value === zone);
    const options = exact
      ? TIMEZONE_OPTIONS
      : [{ value: zone, label: `${timezoneOffsetLabel(zone)} (${zone})` }, ...TIMEZONE_OPTIONS];
    select.replaceChildren(
      ...options.map(({ value, label }) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        return option;
      })
    );
    select.value = zone;
  };

  const renderTimezoneOptions = (selectedZone = CONFIG.TIMEZONE) => {
    fillTimezoneSelect(els.settingTimezone, selectedZone);
  };

  const renderTripTimezoneOptions = (selectedZone = getDisplayTimezone()) => {
    fillTimezoneSelect(els.tripTimezone, selectedZone);
  };

  const renderStartTripTimezoneOptions = (selectedZone = getDisplayTimezone()) => {
    fillTimezoneSelect(els.tripStartTimezone, selectedZone);
  };

  /** The Setting field is the pre-0.37 fallback, not a second source of truth. */
  const setTimezoneMode = (perTrip) => {
    els.settingTimezoneField?.classList.toggle('hidden', Boolean(perTrip));
  };

  const setTimezoneAvailable = (available) => {
    if (els.settingTimezone) els.settingTimezone.disabled = !available;
    setMigrationNote(els.settingTimezoneNote, els.tplSettingTimezoneNote, !available);
  };

  const setTripTimezoneAvailable = (available) => {
    const enabled = Boolean(available);
    if (els.tripTimezone) els.tripTimezone.disabled = !enabled;
    if (els.tripStartTimezone) els.tripStartTimezone.disabled = !enabled;
    setMigrationNote(els.tripTimezoneNote, els.tplTripTimezoneNote, !enabled);
    setMigrationNote(els.tripStartTimezoneNote, els.tplTripTimezoneNote, !enabled);
  };

  /* ----------------------------------------------------------- bank accounts */
  const showBankError = (message) => {
    const text = String(message ?? '').trim();
    els.bankError?.classList.toggle('hidden', !text);
    if (els.bankErrorText) els.bankErrorText.textContent = text;
  };

  let bankRows = [];

  const syncBankFormState = () => {
    const available = AdminApi.supportsBanks();
    const holderAvailable = AdminApi.supportsBankHolder();
    const editing = Boolean(String(els.bankId?.value ?? '').trim());
    const atLimit = bankRows.length >= BANK_ACCOUNT_LIMIT;
    const blocked = !available || (atLimit && !editing);
    [els.bankName, els.bankNumber, els.bankSubmit].forEach((node) => {
      if (node) node.disabled = blocked;
    });
    if (els.bankHolder) els.bankHolder.disabled = blocked || !holderAvailable;
    if (els.bankLimitNote) {
      const show = available && atLimit && !editing;
      els.bankLimitNote.textContent = show
        ? `Maksimal ${BANK_ACCOUNT_LIMIT} rekening bank. Hapus salah satu dulu untuk menambah rekening baru.`
        : '';
      els.bankLimitNote.classList.toggle('hidden', !show);
    }
  };

  const setBankBusy = (busy) => {
    if (els.bankSubmit) {
      els.bankSubmit.disabled = busy;
      els.bankSubmit.setAttribute('aria-busy', String(busy));
    }
    els.bankSubmitSpinner?.classList.toggle('hidden', !busy);
    if (els.bankSubmitLabel) {
      els.bankSubmitLabel.textContent = busy
        ? 'Menyimpan…'
        : (String(els.bankId?.value ?? '').trim() ? 'Simpan perubahan' : 'Tambah bank');
    }
    if (!busy) syncBankFormState();
  };

  const renderBankForm = (bank) => {
    const editing = Boolean(bank?.id);
    if (els.bankFormTitle) els.bankFormTitle.textContent = editing ? 'Ubah Bank' : 'Tambah Bank';
    if (els.bankId) els.bankId.value = editing ? String(bank.id) : '';
    if (els.bankName) els.bankName.value = editing ? String(bank.bank_name ?? '') : '';
    if (els.bankHolder) els.bankHolder.value = editing ? String(bank.account_holder_name ?? '') : '';
    if (els.bankNumber) els.bankNumber.value = editing ? String(bank.account_number ?? '') : '';
    if (els.bankSubmitLabel) els.bankSubmitLabel.textContent = editing ? 'Simpan perubahan' : 'Tambah bank';
    els.bankCancel?.classList.toggle('hidden', !editing);
    showBankError('');
    syncBankFormState();
  };

  const setBankHolderAvailable = (available) => {
    if (els.bankHolderNote) {
      els.bankHolderNote.textContent = available
        ? ''
        : 'Kolom nama nasabah belum ada. Jalankan supabase/migrations/0.19.0-bank-holder-courier-limits.sql; rekening tetap bisa diubah tanpa nama nasabah.';
      els.bankHolderNote.classList.toggle('hidden', available);
    }
    syncBankFormState();
  };

  const setBankAvailable = (available) => {
    if (els.bankNote) {
      els.bankNote.textContent = available
        ? ''
        : 'Tabel rekening bank belum ada. Jalankan supabase/migrations/0.18.0-admin-timezone-bank-accounts.sql, lalu muat ulang.';
      els.bankNote.classList.toggle('hidden', available);
    }
    if (available) {
      renderBankList(bankRows);
      return;
    }
    if (els.bankHolderNote) {
      els.bankHolderNote.textContent = '';
      els.bankHolderNote.classList.add('hidden');
    }
    [els.bankName, els.bankHolder, els.bankNumber, els.bankSubmit].forEach((node) => {
      if (node) node.disabled = true;
    });
    els.banksBody?.querySelectorAll('input, button').forEach((node) => {
      node.disabled = true;
    });
  };

  const renderBankList = (rows) => {
    if (!els.banksBody) return;
    const list = Array.isArray(rows) ? rows : [];
    bankRows = list;
    const selected = list.filter((row) => Number(row?.selected_rank) > 0);
    if (els.banksCount) {
      els.banksCount.textContent = list.length
        ? `${list.length}/${BANK_ACCOUNT_LIMIT} rekening · ${selected.length}/2 ditampilkan`
        : '';
    }
    els.banksEmpty?.classList.toggle('hidden', list.length > 0);

    const fragment = document.createDocumentFragment();
    list.forEach((bank) => {
      const row = document.createElement('tr');
      row.className = 'border-t border-slate-100 align-middle';
      row.dataset.bankId = String(bank.id ?? '');

      const name = document.createElement('td');
      name.className = 'px-3 py-3';
      const nameText = document.createElement('p');
      nameText.className = 'text-sm font-semibold text-slate-800';
      nameText.textContent = String(bank.bank_name ?? '—');
      const numberText = document.createElement('p');
      numberText.className = 'font-mono text-[11px] text-slate-500';
      numberText.textContent = String(bank.account_number ?? '');
      name.append(nameText, numberText);
      // On a 0.18.0 database the column does not exist; do not imply every
      // account is missing data the panel cannot store.
      if (AdminApi.supportsBankHolder()) {
        const holderText = document.createElement('p');
        holderText.className = 'text-[11px] text-slate-500';
        holderText.textContent = String(bank.account_holder_name ?? '').trim()
          ? `a.n. ${String(bank.account_holder_name).trim()}`
          : 'Nama nasabah belum diisi';
        name.append(holderText);
      }

      const selectedCell = document.createElement('td');
      selectedCell.className = 'px-3 py-3';
      const label = document.createElement('label');
      label.className = 'inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-600';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'h-4 w-4 accent-brand-600';
      checkbox.dataset.bankSelect = '';
      const active = Number(bank.selected_rank) > 0;
      checkbox.checked = active;
      checkbox.disabled = !AdminApi.supportsBanks();
      checkbox.setAttribute('aria-label', `Tampilkan ${String(bank.bank_name ?? 'bank')} ke pembeli`);
      const selectedText = document.createElement('span');
      selectedText.textContent = checkbox.checked ? 'Ditampilkan' : 'Disembunyikan';
      label.append(checkbox, selectedText);
      selectedCell.append(label);

      const actions = document.createElement('td');
      actions.className = 'whitespace-nowrap px-3 py-3 text-right';
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn-ghost px-3 py-1.5 text-xs';
      edit.dataset.bankAction = 'edit';
      edit.textContent = 'Ubah';
      edit.disabled = !AdminApi.supportsBanks();
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn-danger px-3 py-1.5 text-xs';
      remove.dataset.bankAction = 'delete';
      remove.textContent = 'Hapus';
      remove.disabled = !AdminApi.supportsBanks() || active;
      remove.title = active ? 'Matikan ("Disembunyikan") dulu sebelum menghapus rekening ini.' : '';
      remove.setAttribute(
        'aria-label',
        active ? 'Rekening aktif, matikan dulu sebelum menghapus' : 'Hapus rekening bank'
      );
      actions.append(edit, remove);

      row.append(name, selectedCell, actions);
      fragment.append(row);
    });

    els.banksBody.replaceChildren(fragment);
    syncBankFormState();
  };

  let channelRows = [];

  const showChannelError = (message) => {
    const text = String(message ?? '').trim();
    els.channelError?.classList.toggle('hidden', !text);
    if (els.channelError) els.channelError.textContent = text;
  };

  const channelKindOf = () => normalizePaymentChannelKind(els.channelKind?.value);
  const isQrisForm = () => channelKindOf() === PAYMENT_CHANNEL_KINDS.QRIS;

  const syncChannelFormState = () => {
    const qris = isQrisForm();
    els.channelAccountFields?.classList.toggle('hidden', qris);
    els.channelQrisFields?.classList.toggle('hidden', !qris);
    if (els.channelQrNote) {
      els.channelQrNote.textContent = qris
        ? 'Unggah gambar QRIS (JPG/PNG/WebP, maks 2 MB) atau tempel URL https:// gambar.'
        : '';
      els.channelQrNote.classList.toggle('hidden', !qris);
    }
    if (els.channelLimitNote) {
      const full = channelRows.length >= PAYMENT_CHANNEL_LIMIT;
      els.channelLimitNote.textContent = full
        ? `Maksimal ${PAYMENT_CHANNEL_LIMIT} metode pembayaran. Hapus salah satu yang tidak dipakai dulu.`
        : '';
      els.channelLimitNote.classList.toggle('hidden', !full);
    }
  };

  const setChannelBusy = (busy) => {
    if (els.channelSubmit) {
      els.channelSubmit.disabled = busy;
      els.channelSubmit.setAttribute('aria-busy', String(busy));
    }
    els.channelSubmitSpinner?.classList.toggle('hidden', !busy);
    if (els.channelSubmitLabel) {
      els.channelSubmitLabel.textContent = busy
        ? 'Menyimpan…'
        : (String(els.channelId?.value ?? '').trim() ? 'Simpan perubahan' : 'Tambah metode');
    }
    if (!busy) syncChannelFormState();
  };

  const renderChannelForm = (channel) => {
    const editing = Boolean(channel?.id);
    if (els.channelFormTitle) els.channelFormTitle.textContent = editing ? 'Ubah Metode Pembayaran' : 'Tambah Metode Pembayaran';
    if (els.channelId) els.channelId.value = editing ? String(channel.id) : '';
    if (els.channelKind) els.channelKind.value = editing ? String(channel.kind ?? 'BANK') : PAYMENT_CHANNEL_KINDS.BANK;
    if (els.channelProvider) els.channelProvider.value = editing ? String(channel.provider ?? '') : '';
    if (els.channelLabel) els.channelLabel.value = editing ? String(channel.label ?? '') : '';
    if (els.channelNumber) els.channelNumber.value = editing ? String(channel.account_number ?? '') : '';
    if (els.channelHolder) els.channelHolder.value = editing ? String(channel.account_holder_name ?? '') : '';
    if (els.channelInstructions) els.channelInstructions.value = editing ? String(channel.instructions ?? '') : '';
    if (els.channelActive) els.channelActive.checked = editing ? channel.is_active !== false : true;
    if (els.channelSort) els.channelSort.value = editing ? String(channel.sort_order ?? 0) : '0';
    if (els.channelQrUrl) els.channelQrUrl.value = editing ? String(channel.qr_image_url ?? '') : '';
    if (els.channelQrPath) els.channelQrPath.value = editing ? String(channel.qr_object_path ?? '') : '';
    if (els.channelQrFile) els.channelQrFile.value = '';
    if (els.channelQrPreview) {
      const url = safeImageUrl(els.channelQrUrl?.value);
      els.channelQrPreview.classList.toggle('hidden', !url);
      if (url) els.channelQrPreview.src = url;
      else els.channelQrPreview.removeAttribute('src');
    }
    els.channelCancel?.classList.toggle('hidden', !editing);
    showChannelError('');
    setChannelBusy(false);
  };

  const setChannelAvailable = (available) => {
    if (els.channelNote) {
      els.channelNote.textContent = available
        ? ''
        : 'Tabel metode pembayaran belum ada. Jalankan supabase/migrations/0.38.0-payment-channels.sql, lalu muat ulang.';
      els.channelNote.classList.toggle('hidden', available);
    }
    if (available) {
      renderChannelList(channelRows, AdminStore.get().trip?.default_payment_channel ?? null);
      return;
    }
    [
      els.channelKind, els.channelProvider, els.channelLabel, els.channelNumber,
      els.channelHolder, els.channelInstructions, els.channelActive, els.channelSort,
      els.channelQrFile, els.channelQrUrl, els.channelSubmit, els.channelsDefault,
    ].forEach((node) => { if (node) node.disabled = true; });
    els.channelsBody?.querySelectorAll('input, button, select').forEach((node) => { node.disabled = true; });
  };

  const renderChannelList = (rows, defaultId = null) => {
    if (!els.channelsBody) return;
    const list = Array.isArray(rows) ? rows : [];
    channelRows = list;
    if (els.channelsCount) {
      els.channelsCount.textContent = list.length
        ? `${list.length}/${PAYMENT_CHANNEL_LIMIT} metode · ${list.filter((row) => row.is_active).length} aktif`
        : '';
    }
    els.channelsEmpty?.classList.toggle('hidden', list.length > 0);

    const activeRows = list.filter((row) => row.is_active);
    if (els.channelsDefault) {
      const none = document.createElement('option');
      none.value = '';
      none.textContent = 'Tanpa default (pilih otomatis)';
      none.selected = !defaultId;
      const options = activeRows.map((row) => {
        const option = document.createElement('option');
        option.value = String(row.id);
        option.textContent = String(row.label ?? row.provider ?? 'Metode');
        option.selected = String(row.id) === String(defaultId ?? '');
        return option;
      });
      if (!activeRows.length) {
        const empty = document.createElement('option');
        empty.value = '';
        empty.textContent = 'Belum ada metode aktif';
        empty.selected = true;
        options.push(empty);
      }
      els.channelsDefault.replaceChildren(none, ...options);
      if (!activeRows.length) els.channelsDefault.value = '';
    }

    const fragment = document.createDocumentFragment();
    list.forEach((channel) => {
      const row = document.createElement('tr');
      row.className = 'border-t border-slate-100 align-middle';
      row.dataset.channelId = String(channel.id ?? '');

      const name = document.createElement('td');
      name.className = 'px-3 py-3';
      const title = document.createElement('p');
      title.className = 'text-sm font-semibold text-slate-800';
      title.textContent = String(channel.label ?? '—');
      const meta = document.createElement('p');
      meta.className = 'text-[11px] text-slate-500';
      meta.textContent = [channel.provider, normalizePaymentChannelKind(channel.kind)
        ? paymentChannelKindLabel(channel) : ''].filter(Boolean).join(' · ');
      name.append(title, meta);

      const detail = document.createElement('td');
      detail.className = 'px-3 py-3 text-xs text-slate-600';
      detail.textContent = normalizePaymentChannelKind(channel.kind) === PAYMENT_CHANNEL_KINDS.QRIS
        ? (channel.qr_image_url ? 'Gambar QRIS tersedia' : 'Gambar QRIS belum ada')
        : formatPaymentChannel(channel) || '—';

      const stateCell = document.createElement('td');
      stateCell.className = 'px-3 py-3';
      const badge = document.createElement('span');
      const active = channel.is_active === true;
      badge.className = active
        ? 'rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700'
        : 'rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-500';
      badge.textContent = active ? 'Aktif' : 'Nonaktif';
      stateCell.append(badge);
      if (String(channel.id) === String(defaultId ?? '')) {
        const def = document.createElement('span');
        def.className = 'ml-1 rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-bold text-brand-700';
        def.textContent = 'Default';
        stateCell.append(def);
      }

      const actions = document.createElement('td');
      actions.className = 'whitespace-nowrap px-3 py-3 text-right';
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn-ghost px-3 py-1.5 text-xs';
      edit.dataset.channelAction = 'edit';
      edit.textContent = 'Ubah';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'btn-ghost px-3 py-1.5 text-xs';
      toggle.dataset.channelAction = 'toggle';
      toggle.dataset.active = active ? '1' : '0';
      toggle.textContent = active ? 'Nonaktifkan' : 'Aktifkan';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn-danger px-3 py-1.5 text-xs';
      remove.dataset.channelAction = 'delete';
      remove.textContent = 'Hapus';
      remove.disabled = active;
      remove.title = active ? 'Nonaktifkan dulu sebelum menghapus.' : '';
      actions.append(edit, toggle, remove);

      row.append(name, detail, stateCell, actions);
      fragment.append(row);
    });

    els.channelsBody.replaceChildren(fragment);
    syncChannelFormState();
  };

  const setTemplatesAvailable = (available) => {
    if (els.templatesSave) els.templatesSave.disabled = !available;
    if (els.templatesNote) {
      els.templatesNote.textContent = available
        ? ''
        : 'Kolom penyimpanan template belum ada. Jalankan supabase/migrations/0.15.0-disiapkan-tracking-templates-taxonomy.sql, lalu muat ulang.';
      els.templatesNote.classList.toggle('hidden', available);
    }
    els.templatesList?.querySelectorAll('textarea').forEach((area) => {
      area.disabled = !available;
    });
  };

  /* ------------------------------------------------------- categories + couriers */
  const lookupNodes = (kind) => ({
    list: kind === 'categories' ? els.categoryList : els.courierList,
    error: kind === 'categories' ? els.categoryError : els.courierError,
    input: kind === 'categories' ? els.categoryNew : els.courierNew,
    add: kind === 'categories' ? els.categoryAdd : els.courierAdd,
    count: kind === 'categories' ? els.categoriesCount : els.couriersCount,
    empty: kind === 'categories' ? els.categoriesEmpty : els.couriersEmpty,
  });

  const defaultCourierName = () => String(AdminStore.get().trip?.default_courier ?? '').trim();
  const lookupAtLimit = (kind) => kind === 'couriers'
    && (AdminStore.get().lookups?.couriers?.length ?? 0) >= COURIER_LIMIT;

  const syncLookupControls = (kind, busy = false) => {
    const { list, input, add } = lookupNodes(kind);
    const taxonomy = AdminApi.supportsTaxonomy();
    const atLimit = lookupAtLimit(kind);
    if (input) input.disabled = busy || !taxonomy || atLimit;
    if (add) add.disabled = busy || !taxonomy || atLimit;

    const def = kind === 'couriers' ? defaultCourierName() : '';
    list?.querySelectorAll('[data-lookup-name]').forEach((node) => {
      node.disabled = busy || !taxonomy;
    });
    list?.querySelectorAll('[data-lookup-action]').forEach((node) => {
      const row = node.closest('[data-lookup-id]');
      const name = String(row?.querySelector('[data-lookup-name]')?.value ?? '').trim();
      const isDefaultDelete = kind === 'couriers'
        && node.dataset.lookupAction === 'delete'
        && Boolean(def)
        && name === def;
      node.disabled = busy || !taxonomy || isDefaultDelete;
      if (isDefaultDelete) {
        node.title = 'Kurir default checkout. Pilih kurir lain sebagai default sebelum menghapus.';
      } else {
        node.removeAttribute('title');
      }
    });

    if (kind === 'couriers' && els.courierLimitNote) {
      const show = taxonomy && atLimit;
      els.courierLimitNote.textContent = show
        ? `Maksimal ${COURIER_LIMIT} kurir. Hapus salah satu dulu untuk menambah kurir baru.`
        : '';
      els.courierLimitNote.classList.toggle('hidden', !show);
    }
  };

  /**
   * @param {'categories'|'couriers'} kind
   * @param {object[]} rows
   * @param {{ defaultCourier?: string }} [options]
   */
  const renderLookupList = (kind, rows, options = {}) => {
    const { list, count, empty } = lookupNodes(kind);
    if (!list) return;
    const items = Array.isArray(rows) ? rows : [];
    const def = kind === 'couriers' ? String(options.defaultCourier ?? '').trim() : '';
    // Same reason as the templates: a rename being typed must survive a repaint.
    const stamp = `${kind}:${def}:${JSON.stringify(items)}`;
    if (list.dataset.stamp === stamp) return;
    list.dataset.stamp = stamp;

    if (count) {
      count.textContent = items.length
        ? `${items.length}${kind === 'couriers' ? `/${COURIER_LIMIT}` : ''} ${kind === 'categories' ? 'kategori' : 'kurir'}`
        : '';
    }
    empty?.classList.toggle('hidden', items.length > 0);

    if (items.length === 0) {
      if (empty) {
        list.replaceChildren();
        syncLookupControls(kind);
        return;
      }
      const placeholder = document.createElement('li');
      placeholder.className = 'py-2 text-xs text-slate-500';
      placeholder.textContent = 'Belum ada data.';
      list.replaceChildren(placeholder);
      syncLookupControls(kind);
      return;
    }

    const fragment = document.createDocumentFragment();
    items.forEach((row) => {
      const li = document.createElement('li');
      li.className = 'flex items-center gap-2 py-2';
      li.dataset.lookupId = String(row?.id ?? '');
      li.dataset.lookupKind = kind;

      const input = document.createElement('input');
      input.type = 'text';
      input.maxLength = 40;
      input.className = 'field min-w-0 flex-1 py-1 text-sm';
      input.value = String(row?.name ?? '');
      input.setAttribute('aria-label', `Nama ${kind === 'categories' ? 'kategori' : 'kurir'}`);
      input.dataset.lookupName = '';

      const isDefault = kind === 'couriers' && Boolean(def)
        && String(row?.name ?? '').trim() === def;
      if (isDefault) {
        const badge = document.createElement('span');
        badge.className = 'shrink-0 rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand-700';
        badge.textContent = 'Default';
        badge.title = 'Kurir default checkout';
        li.append(badge);
      }

      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'btn-ghost px-2 py-1 text-[11px]';
      save.dataset.lookupAction = 'rename';
      save.textContent = 'Simpan';

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn-ghost px-2 py-1 text-[11px] text-red-600';
      remove.dataset.lookupAction = 'delete';
      remove.textContent = 'Hapus';

      li.append(input, save, remove);
      fragment.append(li);
    });

    list.replaceChildren(fragment);
    syncLookupControls(kind);
  };

  const showLookupError = (kind, message) => {
    const { error } = lookupNodes(kind);
    if (!error) return;
    error.textContent = String(message ?? '');
    error.classList.toggle('hidden', !message);
  };

  const setLookupBusy = (kind, busy) => {
    syncLookupControls(kind, busy);
  };

  const setTaxonomyAvailable = (available) => {
    [els.categoryNote, els.courierNote].forEach((note) => {
      if (!note) return;
      note.textContent = available
        ? ''
        : 'Tabel kategori dan kurir belum ada. Jalankan supabase/migrations/0.15.0-disiapkan-tracking-templates-taxonomy.sql, lalu muat ulang.';
      note.classList.toggle('hidden', available);
    });
    if (available) {
      ['categories', 'couriers'].forEach((kind) => syncLookupControls(kind));
      return;
    }
    ['categories', 'couriers'].forEach((kind) => {
      const { input, add, list } = lookupNodes(kind);
      if (input) input.disabled = true;
      if (add) add.disabled = true;
      list?.querySelectorAll('input, button').forEach((node) => {
        node.disabled = true;
      });
    });
    if (els.courierLimitNote) els.courierLimitNote.classList.add('hidden');
  };

  /* ------------------------------------------------------- tracking dialog */
  const showTrackingError = (message) => {
    if (!els.trackingError) return;
    els.trackingError.textContent = String(message ?? '');
    els.trackingError.classList.toggle('hidden', !message);
  };

  const setTrackingBusy = (busy) => {
    if (els.trackingSave) els.trackingSave.disabled = busy;
    if (els.trackingNumber) els.trackingNumber.disabled = busy;
    if (els.trackingUrl) els.trackingUrl.disabled = busy;
    if (els.trackingAllowUnpaid) els.trackingAllowUnpaid.disabled = busy;
    if (els.trackingCancel) els.trackingCancel.disabled = busy;
    els.trackingSpinner?.classList.toggle('hidden', !busy);
    if (els.trackingSaveLabel) els.trackingSaveLabel.textContent = busy ? 'Menyimpan…' : 'Simpan & kirim';
  };

  const openTrackingDialog = (order) => {
    if (!els.trackingDialog?.showModal) return false;
    if (els.trackingOrderCode) els.trackingOrderCode.textContent = String(order?.order_code ?? '');
    // "Tanpa kurir" orders have no receipt; prefill a label so the SHIPPED
    // guard (resi or URL) passes without inventing a fake tracking number.
    const manualLabel = manualCourierTrackingLabel(order?.courier);
    const storedNumber = String(order?.tracking_number ?? '');
    if (els.trackingNumber) els.trackingNumber.value = storedNumber || manualLabel;
    if (els.trackingManualHint) {
      els.trackingManualHint.textContent = manualLabel
        ? `Pesanan tanpa kurir: kolom ini diisi "${manualLabel}" supaya status Dikirim bisa disimpan. Ganti bila perlu.`
        : '';
      els.trackingManualHint.classList.toggle('hidden', !manualLabel);
    }
    if (els.trackingUrl) els.trackingUrl.value = String(order?.tracking_url ?? '');
    // Only a DP order with a balance still owed gets the override. The server
    // refuses SHIPPED in that state, so the dialog explains the two ways out:
    // settle first, or tick the audited override.
    const owes = AdminApi.supportsSettlement() && hasOutstandingBalance(order);
    if (els.trackingUnpaidBlock) els.trackingUnpaidBlock.classList.toggle('hidden', !owes);
    if (els.trackingUnpaidAmount) {
      els.trackingUnpaidAmount.textContent = owes ? formatRupiah(order?.remaining_amount) : '';
    }
    if (els.trackingAllowUnpaid) els.trackingAllowUnpaid.checked = false;
    showTrackingError('');
    setTrackingBusy(false);
    els.trackingDialog.showModal();
    window.setTimeout(() => els.trackingNumber?.focus(), 40);
    return true;
  };

  const closeTrackingDialog = () => {
    els.trackingDialog?.close?.();
  };

  const trackingValues = () => ({
    tracking_number: String(els.trackingNumber?.value ?? '').trim(),
    tracking_url: String(els.trackingUrl?.value ?? '').trim(),
    allow_unpaid: els.trackingAllowUnpaid?.checked === true,
  });

  /* --------------------------------------------------- settle dialog */
  const showSettleError = (message) => {
    if (!els.settleError) return;
    els.settleError.textContent = String(message ?? '');
    els.settleError.classList.toggle('hidden', !message);
  };

  const setSettleBusy = (busy) => {
    if (els.settleSave) els.settleSave.disabled = busy;
    if (els.settleCancel) els.settleCancel.disabled = busy;
    els.settleSpinner?.classList.toggle('hidden', !busy);
    if (els.settleSaveLabel) els.settleSaveLabel.textContent = busy ? 'Menyimpan…' : 'Tandai lunas';
  };

  const openSettleDialog = (order) => {
    if (!els.settleDialog?.showModal) return false;
    if (els.settleCode) els.settleCode.textContent = String(order?.order_code ?? '');
    if (els.settleAmount) els.settleAmount.textContent = formatRupiah(order?.remaining_amount);
    showSettleError('');
    setSettleBusy(false);
    els.settleDialog.showModal();
    return true;
  };

  const closeSettleDialog = () => {
    els.settleDialog?.close?.();
  };

  /* --------------------------------------------------- order edit dialog */
  const showOrderEditError = (message) => {
    if (!els.orderEditError) return;
    els.orderEditError.textContent = String(message ?? '');
    els.orderEditError.classList.toggle('hidden', !message);
  };

  const setOrderEditBusy = (busy) => {
    if (els.orderEditSave) els.orderEditSave.disabled = busy;
    if (els.orderEditWa) els.orderEditWa.disabled = busy;
    if (els.orderEditAddress) els.orderEditAddress.disabled = busy;
    if (els.orderEditCourier) els.orderEditCourier.disabled = busy;
    if (els.orderEditCancel) els.orderEditCancel.disabled = busy;
    els.orderEditSpinner?.classList.toggle('hidden', !busy);
    if (els.orderEditSaveLabel) els.orderEditSaveLabel.textContent = busy ? 'Menyimpan…' : 'Simpan';
  };

  /**
   * The courier menu follows the Kurir tab. A legacy free-text label that is no
   * longer in the table stays selectable, so opening the dialog and saving an
   * address change cannot silently rewrite the courier.
   */
  const renderOrderEditCouriers = (current) => {
    if (!els.orderEditCourier) return;
    const list = courierList();
    const values = list.map((item) => item.value);
    const options = list.map((item) => {
      const option = document.createElement('option');
      option.value = item.value;
      option.textContent = item.label;
      return option;
    });
    const chosen = String(current ?? '').trim();
    if (chosen && !values.includes(chosen)) {
      const legacy = document.createElement('option');
      legacy.value = chosen;
      legacy.textContent = `${chosen} (data lama)`;
      options.unshift(legacy);
    }
    els.orderEditCourier.replaceChildren(...options);
    els.orderEditCourier.value = chosen || (options[0]?.value ?? '');
  };

  const openOrderEditDialog = (order) => {
    if (!els.orderEditDialog?.showModal) return false;
    if (els.orderEditCode) els.orderEditCode.textContent = String(order?.order_code ?? '');
    if (els.orderEditWa) els.orderEditWa.value = String(order?.customer_wa ?? '');
    if (els.orderEditAddress) els.orderEditAddress.value = String(order?.shipping_address ?? '');
    renderOrderEditCouriers(order?.courier);
    renderOrderScheme(order);
    showOrderEditError('');
    setOrderEditBusy(false);
    els.orderEditDialog.showModal();
    window.setTimeout(() => els.orderEditWa?.focus(), 40);
    return true;
  };

  const closeOrderEditDialog = () => {
    els.orderEditDialog?.close?.();
  };

  const orderEditValues = () => ({
    customer_wa: String(els.orderEditWa?.value ?? '').trim(),
    shipping_address: String(els.orderEditAddress?.value ?? '').trim(),
    courier: String(els.orderEditCourier?.value ?? '').trim(),
  });

  const showOrderSchemeError = (message) => {
    if (!els.orderSchemeError) return;
    els.orderSchemeError.textContent = String(message ?? '');
    els.orderSchemeError.classList.toggle('hidden', !message);
  };

  const setOrderSchemeBusy = (busy) => {
    const editable = els.orderScheme && !els.orderScheme.dataset.locked;
    if (els.orderSchemeSave) els.orderSchemeSave.disabled = busy || !editable;
    if (els.orderScheme) els.orderScheme.disabled = busy || !editable;
    if (els.orderSchemeSave) els.orderSchemeSave.textContent = busy ? 'Menyimpan…' : 'Simpan skema';
  };

  /** DP/FULL is only editable while PENDING_DP; after that the deposit is history. */
  const renderOrderScheme = (order) => {
    if (!els.orderScheme) return;
    const current = order?.payment_scheme === PAYMENT.FULL ? PAYMENT.FULL : PAYMENT.DP;
    const supported = AdminApi.supportsOrderScheme();
    const editable = supported && order?.status === 'PENDING_DP';
    const options = [
      { value: PAYMENT.DP, label: 'DP 50%' },
      { value: PAYMENT.FULL, label: 'Lunas 100%' },
    ].map((item) => {
      const option = document.createElement('option');
      option.value = item.value;
      option.textContent = item.label;
      return option;
    });
    els.orderScheme.replaceChildren(...options);
    els.orderScheme.value = current;
    els.orderScheme.dataset.locked = editable ? '' : '1';
    els.orderScheme.disabled = !editable;
    if (els.orderSchemeSave) els.orderSchemeSave.disabled = !editable;
    if (els.orderSchemeNote) {
      els.orderSchemeNote.textContent = !supported
        ? 'Fitur ini belum ada di database. Jalankan supabase/migrations/0.23.2-order-scheme-edit.sql.'
        : editable
          ? 'DP 50% atau lunas 100%. Mengubah skema menghitung ulang tagihan dan sisa.'
          : 'Skema pembayaran terkunci setelah pembayaran pertama.';
    }
    showOrderSchemeError('');
  };

  const orderSchemeValue = () => String(els.orderScheme?.value ?? '');

  /* --------------------------------------------------- order items dialog */
  const showOrderItemsError = (message) => {
    if (!els.orderItemsError) return;
    els.orderItemsError.textContent = String(message ?? '');
    els.orderItemsError.classList.toggle('hidden', !message);
  };

  const setOrderItemsBusy = (busy) => {
    if (els.orderItemsSave) {
      els.orderItemsSave.disabled = busy || els.orderItemsSave.dataset.blocked === '1';
    }
    if (els.orderItemsCancel) els.orderItemsCancel.disabled = busy;
    if (els.orderItemsAdd) els.orderItemsAdd.disabled = busy || !els.orderItemsAddProduct?.value;
    if (els.orderItemsAddProduct) els.orderItemsAddProduct.disabled = busy;
    if (els.orderItemsAddQty) els.orderItemsAddQty.disabled = busy;
    els.orderItemsList?.querySelectorAll('input, button').forEach((control) => {
      control.disabled = busy;
    });
    els.orderItemsSpinner?.classList.toggle('hidden', !busy);
    if (els.orderItemsSaveLabel) {
      els.orderItemsSaveLabel.textContent = busy ? 'Menyimpan…' : 'Simpan produk';
    }
  };

  const itemsLineRow = (line) => {
    const row = document.createElement('div');
    row.className = 'rounded-xl border border-slate-200 p-3';
    row.dataset.line = line.product_id;

    const top = document.createElement('div');
    top.className = 'flex items-start justify-between gap-2';
    const name = document.createElement('p');
    name.className = 'text-sm font-bold text-slate-800';
    name.textContent = line.name || 'Produk';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'rounded-lg px-2 py-1 text-[11px] font-bold text-rose-600 transition hover:bg-rose-50';
    remove.dataset.removeItem = '';
    remove.textContent = 'Hapus';
    top.append(name, remove);

    const controls = document.createElement('div');
    controls.className = 'mt-2 flex items-center gap-2';
    const qty = document.createElement('input');
    qty.type = 'number';
    qty.min = '1';
    qty.max = '999';
    qty.value = String(line.quantity);
    qty.className = 'field field-qty';
    qty.dataset.lineQty = '';
    qty.setAttribute('aria-label', `Jumlah ${line.name || 'produk'}`);
    const notes = document.createElement('input');
    notes.type = 'text';
    notes.maxLength = 200;
    notes.value = String(line.notes ?? '');
    notes.placeholder = 'Catatan (opsional)';
    notes.className = 'field flex-1';
    notes.dataset.lineNotes = '';
    notes.setAttribute('aria-label', `Catatan ${line.name || 'produk'}`);
    controls.append(qty, notes);

    const price = document.createElement('p');
    price.className = 'mt-1 text-[11px] text-slate-500';
    price.textContent = `${formatRupiah(line.price + line.fee)} / item`;

    row.append(top, controls, price);
    return row;
  };

  const renderOrderItemsLines = (lines) => {
    if (!els.orderItemsList) return;
    els.orderItemsList.replaceChildren(...lines.map(itemsLineRow));
    els.orderItemsEmpty?.classList.toggle('hidden', lines.length > 0);
  };

  const renderOrderItemsAddMenu = (products, lines, note = '') => {
    if (!els.orderItemsAddProduct) return;
    const used = new Set(lines.map((line) => line.product_id));
    const options = products
      .filter((product) => !used.has(product.id))
      .map((product) => {
        const option = document.createElement('option');
        option.value = product.id;
        option.textContent = `${product.name} — ${formatRupiah(product.price + product.fee)}`;
        return option;
      });
    if (options.length === 0) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = note || 'Tidak ada produk lain';
      options.push(option);
    }
    els.orderItemsAddProduct.replaceChildren(...options);
    if (els.orderItemsAdd) els.orderItemsAdd.disabled = !options[0]?.value;
  };

  /** Mirrors submit_jastip_order(): the panel preview must match the RPC. */
  const renderOrderItemsTotals = (order, lines) => {
    const total = lines.reduce(
      (sum, line) => sum + Math.max(0, line.quantity) * (line.price + line.fee),
      0
    );
    const pending = order?.status === 'PENDING_DP';
    const paid = pending ? calcAmountDue(total, order?.payment_scheme) : Number(order?.dp_amount ?? 0);
    const remaining = total - paid;
    if (els.orderItemsTotal) els.orderItemsTotal.textContent = formatRupiah(total);
    if (els.orderItemsDp) els.orderItemsDp.textContent = formatRupiah(paid);
    if (els.orderItemsRemaining) els.orderItemsRemaining.textContent = formatRupiah(Math.max(0, remaining));
    if (els.orderItemsHint) {
      els.orderItemsHint.textContent = pending
        ? `Tagihan dihitung ulang dari total baru (${order?.payment_scheme === PAYMENT.FULL ? 'lunas' : 'DP 50%'}).`
        : remaining < 0
          ? 'Total baru lebih kecil dari pembayaran yang sudah diterima. Kurangi lagi tidak bisa.'
          : 'Pembayaran yang sudah diterima tetap; sisa menyesuaikan total baru.';
      els.orderItemsHint.classList.toggle('text-rose-600', remaining < 0);
    }
    if (els.orderItemsSave) {
      els.orderItemsSave.dataset.blocked = remaining < 0 || lines.length === 0 ? '1' : '';
      els.orderItemsSave.disabled = els.orderItemsSave.dataset.blocked === '1';
    }
  };

  const openOrderItemsDialog = (order, lines) => {
    if (!els.orderItemsDialog?.showModal) return false;
    if (els.orderItemsCode) els.orderItemsCode.textContent = String(order?.order_code ?? '');
    renderOrderItemsLines(lines);
    renderOrderItemsAddMenu([], lines, 'Memuat produk…');
    renderOrderItemsTotals(order, lines);
    showOrderItemsError('');
    setOrderItemsBusy(false);
    els.orderItemsDialog.showModal();
    return true;
  };

  const closeOrderItemsDialog = () => {
    els.orderItemsDialog?.close?.();
  };

  /** 0.24.0 is an RPC, so the note is driven by the probe, not a column read. */
  const setOrderFeesAvailable = (available) => {
    setMigrationNote(els.ordersFeesNote, els.tplOrderFeesNote, !available);
  };

  /** 0.26.0 receipt controls are hidden until the RPC probe confirms them. */
  let feeReceiptsAvailable = false;
  const setFeeReceiptsAvailable = (available) => {
    feeReceiptsAvailable = Boolean(available);
    setMigrationNote(els.orderFeesReceiptNote, els.tplOrderFeesReceiptNote, !feeReceiptsAvailable);
  };

  /* ---------------------------------------------------- order fees dialog */
  const showOrderFeesError = (message) => {
    if (!els.orderFeesError) return;
    els.orderFeesError.textContent = String(message ?? '');
    els.orderFeesError.classList.toggle('hidden', !message);
  };

  const setOrderFeesBusy = (busy) => {
    if (els.orderFeesSave) {
      els.orderFeesSave.disabled = busy || els.orderFeesSave.dataset.blocked === '1';
    }
    if (els.orderFeesCancel) els.orderFeesCancel.disabled = busy;
    if (els.orderFeesAdd) els.orderFeesAdd.disabled = busy;
    els.orderFeesList?.querySelectorAll('input, button').forEach((control) => {
      control.disabled = busy || control.dataset.blocked === '1';
    });
    els.orderFeesSpinner?.classList.toggle('hidden', !busy);
    if (els.orderFeesSaveLabel) {
      els.orderFeesSaveLabel.textContent = busy ? 'Menyimpan…' : 'Simpan biaya';
    }
  };

  const RECEIPT_ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';

  const receiptFileError = (file) => {
    if (!file) return 'Berkas bukti tidak ditemukan.';
    if (!AdminApi.RECEIPT_MIME.includes(file.type)) {
      return 'Tipe berkas bukti harus JPEG, PNG, WebP, atau PDF.';
    }
    if (file.size < 1 || file.size > AdminApi.RECEIPT_MAX_BYTES) {
      return 'Ukuran berkas bukti maksimal 5 MB.';
    }
    return '';
  };

  const feeReceiptLabel = (receipt) => {
    const mime = String(receipt?.mime_type ?? '');
    const kind = mime === 'application/pdf' ? 'PDF'
      : mime === 'image/png' ? 'PNG'
        : mime === 'image/webp' ? 'WebP'
          : 'JPEG';
    const size = Math.max(0, Math.trunc(Number(receipt?.byte_size) || 0));
    const sizeText = size >= 1024 * 1024
      ? `${(size / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.max(1, Math.round(size / 1024))} KB`;
    return `${kind} · ${sizeText}`;
  };

  const feeReceiptCard = (line, row, index) => {
    if (!feeReceiptsAvailable) return null;
    const receipt = line?.receipt && typeof line.receipt === 'object' ? line.receipt : null;
    const wrap = document.createElement('div');
    wrap.className = 'mt-2 rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-2';

    if (receipt) {
      const info = document.createElement('div');
      info.className = 'flex items-center justify-between gap-2';
      const meta = document.createElement('p');
      meta.className = 'min-w-0 truncate text-[11px] font-medium text-slate-600';
      const originalMeta = `Bukti: ${feeReceiptLabel(receipt)}`;
      meta.textContent = line?.file ? `Bukti baru: ${line.file.name}` : originalMeta;
      const actions = document.createElement('div');
      actions.className = 'flex shrink-0 items-center gap-1';

      const view = document.createElement('button');
      view.type = 'button';
      view.className = 'rounded-lg px-1.5 py-1 text-[10px] font-bold text-brand-700 transition hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50';
      view.dataset.feeReceiptView = '';
      view.textContent = 'Lihat';
      const liveUrl = feeReceiptUrl({ receipt });
      view.dataset.blocked = liveUrl ? '' : '1';
      view.disabled = !liveUrl;
      view.title = liveUrl ? '' : 'Tautan kedaluwarsa — klik Perbarui.';

      const refresh = document.createElement('button');
      refresh.type = 'button';
      refresh.className = 'rounded-lg px-1.5 py-1 text-[10px] font-bold text-slate-600 transition hover:bg-slate-100';
      refresh.dataset.feeReceiptRefresh = '';
      refresh.textContent = 'Perbarui';

      const replace = document.createElement('label');
      replace.className = 'cursor-pointer rounded-lg px-2 py-1 text-[11px] font-bold text-slate-600 transition hover:bg-slate-100';
      replace.textContent = 'Ganti';
      const file = document.createElement('input');
      file.type = 'file';
      file.className = 'sr-only';
      file.accept = RECEIPT_ACCEPT;
      file.dataset.feeFile = '';
      file.setAttribute('aria-label', `Ganti bukti biaya ${index + 1}`);
      replace.append(file);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'rounded-lg px-2 py-1 text-[11px] font-bold text-rose-600 transition hover:bg-rose-50';
      remove.dataset.feeReceiptRemove = '';
      remove.textContent = 'Hapus';

      actions.append(view, refresh, replace, remove);
      info.append(meta, actions);

      const removedNote = document.createElement('p');
      removedNote.className = 'mt-1 hidden text-[11px] font-medium text-rose-600';
      removedNote.dataset.feeReceiptRemoved = '';
      removedNote.textContent = 'Bukti akan dihapus saat disimpan. ';
      const undo = document.createElement('button');
      undo.type = 'button';
      undo.className = 'font-bold underline';
      undo.textContent = 'Batal';
      undo.addEventListener('click', () => {
        row.dataset.removeReceipt = '0';
        row.dataset.dropFile = '1';
        meta.textContent = originalMeta;
        info.classList.remove('hidden');
        removedNote.classList.add('hidden');
      });
      removedNote.append(undo);

      remove.addEventListener('click', () => {
        row.dataset.removeReceipt = '1';
        row.dataset.dropFile = '1';
        file.value = '';
        meta.textContent = originalMeta;
        info.classList.add('hidden');
        removedNote.classList.remove('hidden');
      });
      file.addEventListener('change', () => {
        const selected = file.files?.[0];
        if (!selected) return;
        const error = receiptFileError(selected);
        if (error) {
          file.value = '';
          AdminUI.showOrderFeesError(error);
          return;
        }
        AdminUI.showOrderFeesError('');
        row.dataset.removeReceipt = '0';
        row.dataset.dropFile = '0';
        removedNote.classList.add('hidden');
        meta.textContent = `Bukti baru: ${selected.name}`;
      });

      wrap.append(info, removedNote);
    } else {
      const file = document.createElement('input');
      file.type = 'file';
      file.className = 'block w-full text-[11px] text-slate-500 file:mr-2 file:rounded-lg file:border-0 file:bg-slate-200 file:px-2 file:py-1 file:text-[11px] file:font-bold file:text-slate-700';
      file.accept = RECEIPT_ACCEPT;
      file.dataset.feeFile = '';
      file.setAttribute('aria-label', `Unggah bukti biaya ${index + 1}`);
      const hint = document.createElement('p');
      hint.className = 'mt-1 text-[10px] text-slate-500';
      hint.textContent = line?.file
        ? `Dipilih: ${line.file.name}`
        : 'Bukti opsional · JPEG/PNG/WebP/PDF · maks 5 MB';
      file.addEventListener('change', () => {
        const selected = file.files?.[0];
        if (!selected) return;
        const error = receiptFileError(selected);
        if (error) {
          file.value = '';
          AdminUI.showOrderFeesError(error);
          return;
        }
        AdminUI.showOrderFeesError('');
        hint.textContent = `Dipilih: ${selected.name}`;
      });
      wrap.append(file, hint);
    }

    return wrap;
  };

  const feesLineRow = (line, index) => {
    const row = document.createElement('div');
    row.className = 'rounded-xl border border-slate-200 p-3';
    row.dataset.feeRow = String(index);
    row.dataset.feeId = String(line.id ?? '');
    row.dataset.removeReceipt = '0';
    row.dataset.dropFile = '0';

    const top = document.createElement('div');
    top.className = 'flex items-center gap-2';
    const label = document.createElement('input');
    label.type = 'text';
    label.maxLength = 60;
    label.value = String(line.label ?? '');
    label.placeholder = 'Keterangan (mis. Biaya parkir)';
    label.className = 'field flex-1';
    label.dataset.feeLabel = '';
    label.setAttribute('aria-label', `Keterangan biaya ${index + 1}`);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'rounded-lg px-2 py-1 text-[11px] font-bold text-rose-600 transition hover:bg-rose-50';
    remove.dataset.removeFee = '';
    remove.textContent = 'Hapus';
    top.append(label, remove);

    const bottom = document.createElement('div');
    bottom.className = 'mt-2 flex items-center gap-2';
    const prefix = document.createElement('span');
    prefix.className = 'text-xs font-semibold text-slate-500';
    prefix.textContent = 'Rp';
    const amount = document.createElement('input');
    amount.type = 'number';
    amount.min = '1';
    amount.max = '50000000';
    amount.step = '1';
    amount.value = String(line.amount ?? '');
    amount.className = 'field';
    amount.dataset.feeAmount = '';
    amount.setAttribute('aria-label', `Nominal biaya ${index + 1}`);
    bottom.append(prefix, amount);

    row.append(top, bottom);
    const receiptCard = feeReceiptCard(line, row, index);
    if (receiptCard) row.append(receiptCard);
    return row;
  };

  const renderOrderFeesLines = (lines) => {
    if (!els.orderFeesList) return;
    els.orderFeesList.replaceChildren(...lines.map(feesLineRow));
    els.orderFeesEmpty?.classList.toggle('hidden', lines.length > 0);
  };

  /** Mirrors admin_set_order_fees(): the preview must match the RPC. */
  const renderOrderFeesTotals = (order, lines) => {
    const itemsTotal = (Array.isArray(order?.order_items) ? order.order_items : []).reduce(
      (sum, item) => sum
        + Math.max(0, Math.trunc(Number(item.quantity) || 0))
        * (Math.max(0, Math.trunc(Number(item.price_at_purchase) || 0))
          + Math.max(0, Math.trunc(Number(item.fee_at_purchase) || 0))),
      0
    );
    const feesTotal = sumAdditionalFees(lines);
    const total = itemsTotal + feesTotal;
    const pending = order?.status === 'PENDING_DP';
    const paid = pending ? calcAmountDue(total, order?.payment_scheme) : Number(order?.dp_amount ?? 0);
    const remaining = total - paid;

    if (els.orderFeesItems) els.orderFeesItems.textContent = formatRupiah(itemsTotal);
    if (els.orderFeesAdditional) els.orderFeesAdditional.textContent = formatRupiah(feesTotal);
    if (els.orderFeesGrand) els.orderFeesGrand.textContent = formatRupiah(total);
    if (els.orderFeesDp) els.orderFeesDp.textContent = formatRupiah(paid);
    if (els.orderFeesRemaining) els.orderFeesRemaining.textContent = formatRupiah(Math.max(0, remaining));
    if (els.orderFeesHint) {
      els.orderFeesHint.textContent = pending
        ? `Tagihan dihitung ulang dari total baru (${order?.payment_scheme === PAYMENT.FULL ? 'lunas' : 'DP 50%'}).`
        : remaining < 0
          ? 'Total baru lebih kecil dari pembayaran yang sudah diterima. Kurangi lagi tidak bisa.'
          : 'Pembayaran yang sudah diterima tetap; sisa menyesuaikan total baru.';
      els.orderFeesHint.classList.toggle('text-rose-600', remaining < 0);
    }
    if (els.orderFeesSave) {
      els.orderFeesSave.dataset.blocked = remaining < 0 ? '1' : '';
      els.orderFeesSave.disabled = els.orderFeesSave.dataset.blocked === '1';
    }
  };

  const orderFeesValues = (previousLines = []) => {
    const lines = [];
    els.orderFeesList?.querySelectorAll('[data-fee-row]').forEach((row) => {
      const id = String(row.dataset.feeId ?? '');
      const previous = previousLines.find((line) => String(line.id) === id);
      const removeReceipt = row.dataset.removeReceipt === '1';
      const dropFile = row.dataset.dropFile === '1';
      // Rebuilding the list replaces the file input, which cannot be
      // repopulated. Keep a file staged before the rebuild.
      const file = (removeReceipt || dropFile)
        ? null
        : (row.querySelector('[data-fee-file]')?.files?.[0] ?? previous?.file ?? null);
      lines.push({
        id,
        label: String(row.querySelector('[data-fee-label]')?.value ?? '').trim(),
        amount: String(row.querySelector('[data-fee-amount]')?.value ?? '').trim(),
        file,
        removeReceipt,
        receipt: previous?.receipt ?? null,
      });
    });
    return lines;
  };

  const openOrderFeesDialog = (order, lines) => {
    if (!els.orderFeesDialog?.showModal) return false;
    if (els.orderFeesCode) els.orderFeesCode.textContent = String(order?.order_code ?? '');
    renderOrderFeesLines(lines);
    renderOrderFeesTotals(order, lines);
    showOrderFeesError('');
    setOrderFeesBusy(false);
    els.orderFeesDialog.showModal();
    return true;
  };

  const closeOrderFeesDialog = () => {
    els.orderFeesDialog?.close?.();
  };

  /* --------------------------------------------------------- invoice dialog */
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
   * The printed sheet and the on-screen preview are the same tree. Built with
   * createElement/textContent only — an invoice carries customer data, so it
   * must never pass through innerHTML.
   */
  const buildInvoiceNode = (summary) => {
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
      invoiceEl('p', '', summary.createdAt ? formatDateTimeId(summary.createdAt, { timeZone: summary.timeZone }) : ''),
      invoiceEl('p', '', summary.tripCity ? `Trip ${summary.tripCity}` : '')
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

    if (summary.includeCustomer) {
      const customer = invoiceEl('div', 'mt-3 rounded-xl bg-slate-50 p-3 text-[11px] leading-snug text-slate-600');
      if (summary.customerName) customer.append(invoiceEl('p', 'font-bold text-slate-800', summary.customerName));
      if (summary.customerWa) customer.append(invoiceEl('p', '', `WA ${summary.customerWa}`));
      if (summary.shippingAddress) customer.append(invoiceEl('p', '', summary.shippingAddress));
      if (summary.courier) customer.append(invoiceEl('p', '', `Kurir ${summary.courier}`));
      sheet.append(customer);
    }

    const table = invoiceEl('table', 'mt-4 w-full border-collapse text-[11px]');
    const thead = invoiceEl('thead');
    const headRow = invoiceEl('tr', 'border-b border-slate-200 text-left text-slate-500');
    ['Produk', 'Qty', 'Harga', 'Jastip', 'Total'].forEach((heading) => {
      headRow.append(invoiceEl('th', 'py-1.5 pr-2 font-bold', heading));
    });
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
      summary.feeLines.forEach((fee) => {
        fees.append(invoiceRow(fee.label, formatRupiah(fee.amount)));
      });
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
    if (summary.settled && summary.settledAt) {
      totals.append(invoiceRow('Lunas pada', formatDateTimeId(summary.settledAt, { timeZone: summary.timeZone })));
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

  const renderInvoice = (summary) => {
    if (els.invoiceCode) els.invoiceCode.textContent = String(summary?.code ?? '');
    els.invoicePreview?.replaceChildren(buildInvoiceNode(summary));
    els.invoicePrint?.replaceChildren(buildInvoiceNode(summary));
  };

  /* ---------------------------------------------- purchase receipts dialog */
  /** 0.27.0 purchase receipts: hidden until the RPC probe confirms them. */
  let purchaseReceiptsAvailable = false;
  const setPurchaseReceiptsAvailable = (available) => {
    purchaseReceiptsAvailable = Boolean(available);
    setMigrationNote(els.ordersPurchaseNote, els.tplOrderPurchaseNote, !purchaseReceiptsAvailable);
  };

  const showPurchaseError = (message) => {
    if (!els.orderPurchaseError) return;
    els.orderPurchaseError.textContent = String(message ?? '');
    els.orderPurchaseError.classList.toggle('hidden', !message);
  };

  const setPurchaseBusy = (busy) => {
    if (els.orderPurchaseFile) els.orderPurchaseFile.disabled = busy;
    if (els.orderPurchaseAddLabel) {
      els.orderPurchaseAddLabel.classList.toggle('pointer-events-none', busy);
      els.orderPurchaseAddLabel.classList.toggle('opacity-50', busy);
    }
    els.orderPurchaseList?.querySelectorAll('button').forEach((control) => {
      control.disabled = busy || control.dataset.blocked === '1';
    });
  };

  const purchaseReceiptButton = (label, className, dataKey) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `rounded-lg px-2 py-1 text-[11px] font-bold transition hover:bg-white ${className}`;
    button.textContent = label;
    button.dataset[dataKey] = '';
    return button;
  };

  const buildPurchaseReceiptRow = (receipt, index) => {
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-2';
    row.dataset.purchaseId = String(receipt?.id ?? '');

    const meta = document.createElement('p');
    meta.className = 'min-w-0 truncate text-[11px] font-medium text-slate-600';
    meta.textContent = `Bukti ${index + 1}: ${feeReceiptLabel(receipt)}`;

    const actions = document.createElement('div');
    actions.className = 'flex shrink-0 items-center gap-1';

    const view = purchaseReceiptButton('Lihat', 'text-brand-700', 'purchaseView');
    const liveUrl = feeReceiptUrl({ receipt });
    view.dataset.blocked = liveUrl ? '' : '1';
    view.disabled = !liveUrl;
    view.title = liveUrl ? '' : 'Tautan kedaluwarsa — klik Perbarui.';

    const refresh = purchaseReceiptButton('Perbarui', 'text-slate-600', 'purchaseRefresh');
    const remove = purchaseReceiptButton('Hapus', 'text-rose-600', 'purchaseRemove');

    actions.append(view, refresh, remove);
    row.append(meta, actions);
    return row;
  };

  const renderPurchaseReceipts = (receipts) => {
    const list = Array.isArray(receipts) ? receipts : [];
    els.orderPurchaseEmpty?.classList.toggle('hidden', list.length > 0);
    if (els.orderPurchaseList) {
      els.orderPurchaseList.replaceChildren(
        ...list.map((receipt, index) => buildPurchaseReceiptRow(receipt, index))
      );
    }
    const atLimit = list.length >= AdminApi.PURCHASE_RECEIPT_LIMIT;
    if (els.orderPurchaseAddLabel) els.orderPurchaseAddLabel.classList.toggle('hidden', atLimit);
  };

  const openPurchaseDialog = (order) => {
    if (!els.orderPurchaseDialog?.showModal) return false;
    if (els.orderPurchaseCode) els.orderPurchaseCode.textContent = String(order?.order_code ?? '');
    showPurchaseError('');
    renderPurchaseReceipts([]);
    els.orderPurchaseDialog.showModal();
    return true;
  };

  const closePurchaseDialog = () => els.orderPurchaseDialog?.close?.();

  const openInvoiceDialog = (summary) => {
    if (!els.invoiceDialog?.showModal) return false;
    renderInvoice(summary);
    els.invoiceDialog.showModal();
    return true;
  };

  const closeInvoiceDialog = () => {
    els.invoiceDialog?.close?.();
  };

  const printInvoice = () => {
    if (!els.invoicePrint || els.invoicePrint.childElementCount === 0) return;
    const body = document.body;
    body.classList.add('printing-invoice');
    const cleanup = () => body.classList.remove('printing-invoice');
    window.addEventListener('afterprint', cleanup, { once: true });
    window.print();
    // Safari does not always fire afterprint when print is cancelled.
    window.setTimeout(cleanup, 1000);
  };

  /* ------------------------------------------------------------- copy dialog */
  const showCopyError = (message) => {
    if (!els.copyError) return;
    els.copyError.textContent = String(message ?? '');
    els.copyError.classList.toggle('hidden', !message);
  };

  const setCopyBusy = (busy) => {
    if (els.copySubmit) els.copySubmit.disabled = busy;
    if (els.copyTrip) els.copyTrip.disabled = busy;
    if (els.copyTripSearch) els.copyTripSearch.disabled = busy || !AdminApi.supportsTripScaling();
    if (els.copyAll) els.copyAll.disabled = busy;
    if (els.copyCancel) els.copyCancel.disabled = busy;
    els.copySpinner?.classList.toggle('hidden', !busy);
    if (els.copySubmitLabel && busy) els.copySubmitLabel.textContent = 'Menyalin…';
  };

  const copySourceProducts = (products, sourceTripId) => {
    const list = Array.isArray(products) ? products : [];
    return list.filter((product) => String(product.trip_id ?? '') === String(sourceTripId ?? ''));
  };

  const syncCopySubmit = () => {
    if (!els.copySubmit) return;
    const checked = els.copyList
      ? els.copyList.querySelectorAll('[data-copy-check]:checked').length
      : 0;
    if (els.copySubmitLabel) {
      els.copySubmitLabel.textContent = checked > 0 ? `Salin ${checked} produk` : 'Salin produk';
    }
    els.copySubmit.disabled = checked === 0 || !AdminApi.supportsProductCatalog();
  };

  const renderCopyProducts = (products, sourceTripId) => {
    if (!els.copyList) return [];
    const list = copySourceProducts(products, sourceTripId);
    const fragment = document.createDocumentFragment();

    list.forEach((product) => {
      const row = document.createElement('div');
      row.className = 'flex items-start gap-3 rounded-xl border border-slate-200 p-3';
      row.dataset.copyProduct = String(product.id);

      const check = document.createElement('input');
      check.type = 'checkbox';
      check.id = `copy-product-${product.id}`;
      check.className = 'mt-0.5 h-4 w-4 shrink-0 accent-brand-600';
      check.dataset.copyCheck = '1';

      const body = document.createElement('label');
      body.htmlFor = check.id;
      body.className = 'min-w-0 flex-1 cursor-pointer';
      const name = document.createElement('span');
      name.className = 'block text-sm font-semibold text-slate-800';
      name.textContent = String(product.name ?? '').trim() || 'Tanpa nama';
      const meta = document.createElement('span');
      meta.className = 'block text-[11px] text-slate-500';
      const sourceQuota = Math.max(0, Math.trunc(Number(product.quota_per_trip) || 0));
      meta.textContent = `${formatRupiah(product.price)} · kuota trip lalu ${sourceQuota}`;
      body.append(name, meta);

      const quotaWrap = document.createElement('span');
      quotaWrap.className = 'w-24 shrink-0';
      const quotaLabel = document.createElement('span');
      quotaLabel.className = 'block text-[10px] font-semibold uppercase tracking-wide text-slate-400';
      quotaLabel.textContent = 'Kuota';
      const quota = document.createElement('input');
      quota.type = 'number';
      quota.min = '0';
      quota.max = '1000000';
      quota.step = '1';
      quota.inputMode = 'numeric';
      quota.className = 'field mt-0.5 px-2 py-1 text-right text-sm';
      quota.value = String(sourceQuota);
      quota.dataset.copyQuota = '1';
      quotaWrap.append(quotaLabel, quota);

      row.append(check, body, quotaWrap);
      fragment.append(row);
    });

    els.copyList.replaceChildren(fragment);
    els.copyEmpty?.classList.toggle('hidden', list.length > 0);
    if (els.copyAll) {
      els.copyAll.checked = false;
      els.copyAll.disabled = list.length === 0;
    }
    syncCopySubmit();
    return list;
  };

  const renderCopyTrips = (trips, { selected = '', hasUnattributed = false } = {}) => {
    if (!els.copyTrip) return '';
    const list = Array.isArray(trips) ? trips : [];
    const previous = String(selected ?? '') || els.copyTrip.value || '';
    const fragment = document.createDocumentFragment();

    // The active trip is the destination, not a source: duplicating inside one
    // trip is the product form's job, and the button says "from another trip".
    list.filter((trip) => !trip?.is_active).forEach((trip) => {
      const option = document.createElement('option');
      option.value = String(trip?.id ?? '');
      option.textContent = `${tripCode(trip)} · ${tripLabel(trip)}${trip?.archived_at ? ' · arsip' : ''}`;
      fragment.append(option);
    });

    if (hasUnattributed) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'Tanpa trip';
      fragment.append(option);
    }
    els.copyTrip.replaceChildren(fragment);
    const values = Array.from(els.copyTrip.options).map((option) => option.value);
    els.copyTrip.value = values.includes(previous) ? previous : (values[0] ?? '');
    if (els.copyTripSearch) els.copyTripSearch.disabled = !AdminApi.supportsTripScaling();
    return els.copyTrip.value;
  };

  const openCopyDialog = ({ trips = [], products = [], tripId = '', productId = '', hasUnattributed = false } = {}) => {
    if (!els.copyDialog?.showModal) return false;
    if (!AdminApi.supportsProductCatalog()) {
      showCopyError('Migrasi 0.21.0 belum dijalankan, jadi salin produk belum aktif.');
      return false;
    }
    const source = renderCopyTrips(trips, { selected: tripId, hasUnattributed });
    renderCopyProducts(products, source);

    if (productId) {
      const row = Array.from(els.copyList?.querySelectorAll('[data-copy-product]') ?? [])
        .find((node) => node.dataset.copyProduct === productId);
      const check = row?.querySelector('[data-copy-check]');
      if (check) check.checked = true;
    }

    showCopyError('');
    setCopyBusy(false);
    syncCopySubmit();
    els.copyDialog.showModal();
    return true;
  };

  const closeCopyDialog = () => {
    els.copyDialog?.close?.();
  };

  const setCopyAll = (checked) => {
    els.copyList?.querySelectorAll('[data-copy-check]').forEach((check) => {
      check.checked = Boolean(checked);
    });
    syncCopySubmit();
  };

  const copyValues = () => {
    const sourceTripId = String(els.copyTrip?.value ?? '');
    const items = [];
    els.copyList?.querySelectorAll('[data-copy-product]').forEach((row) => {
      const check = row.querySelector('[data-copy-check]');
      if (!check?.checked) return;
      items.push({
        product_id: String(row.dataset.copyProduct ?? ''),
        quota: String(row.querySelector('[data-copy-quota]')?.value ?? '').trim(),
      });
    });
    return { sourceTripId, items };
  };

  return {
    els,
    cacheElements,
    showPhase,
    selectTab,
    setLoginBusy,
    showLoginError,
    setSessionEmail,
    fillTripForm,
    fillSettingsForm,
    fillBrandingForm,
    renderBrandingPreview,
    selectedBrandingTheme,
    setBrandingTheme,
    setBrandingAvailable,
    showBrandingError,
    setBrandingBusy,
    setBrandingSavedAt,
    showSettingsError,
    setSettingsBusy,
    setSettingsSavedAt,
    renderTripState,
    syncCloseHint,
    setTripBusy,
    setStartTripBusy,
    setTripSavedAt,
    categoryList,
    courierList,
    renderCategoryOptions,
    renderProductFilterOptions,
    renderProductQuery,
    renderProductForm,
    showProductError,
    setProductBusy,
    renderProducts,
    setProductCatalogAvailable,
    setProductsView,
    renderStartTripArchiveCount,
    renderTripsList,
    renderDashboard,
    renderOrders,
    buildContactLink,
    renderTemplates,
    renderTokens,
    setTemplatesAvailable,
    showTemplatesError,
    renderTimezoneOptions,
    renderTripTimezoneOptions,
    renderStartTripTimezoneOptions,
    setTimezoneAvailable,
    setTripTimezoneAvailable,
    setTimezoneMode,
    showBankError,
    setBankBusy,
    renderBankForm,
    setBankAvailable,
    setBankHolderAvailable,
    renderBankList,
    showChannelError,
    setChannelBusy,
    renderChannelForm,
    setChannelAvailable,
    renderChannelList,
    syncChannelFormState,
    renderLookupList,
    showLookupError,
    setLookupBusy,
    setTaxonomyAvailable,
    openTrackingDialog,
    closeTrackingDialog,
    trackingValues,
    setTrackingBusy,
    showTrackingError,
    openSettleDialog,
    closeSettleDialog,
    setSettleBusy,
    showSettleError,
    openOrderEditDialog,
    closeOrderEditDialog,
    orderEditValues,
    setOrderEditBusy,
    showOrderEditError,
    renderOrderScheme,
    orderSchemeValue,
    setOrderSchemeBusy,
    showOrderSchemeError,
    openOrderItemsDialog,
    closeOrderItemsDialog,
    renderOrderItemsLines,
    renderOrderItemsAddMenu,
    renderOrderItemsTotals,
    setOrderItemsBusy,
    showOrderItemsError,
    setOrderFeesAvailable,
    setFeeReceiptsAvailable,
    setPurchaseReceiptsAvailable,
    openPurchaseDialog,
    closePurchaseDialog,
    renderPurchaseReceipts,
    setPurchaseBusy,
    showPurchaseError,
    openOrderFeesDialog,
    closeOrderFeesDialog,
    renderOrderFeesLines,
    renderOrderFeesTotals,
    setOrderFeesBusy,
    showOrderFeesError,
    orderFeesValues,
    openInvoiceDialog,
    closeInvoiceDialog,
    printInvoice,
    openCopyDialog,
    closeCopyDialog,
    copyValues,
    setCopyBusy,
    showCopyError,
    setCopyAll,
    syncCopySubmit,
    renderCopyProducts,
    renderCopyTrips,
    renderCourierFilterOptions,
    renderCourierDefaultOptions,
    setCourierDefaultAvailable,
    showCourierDefaultError,
    renderOrderSortOptions,
    renderOrderFilterOptions,
    renderTripFilterOptions,
    filterTripOptionList,
    setTripFilterOpen,
    setTripFilterActive,
    moveTripFilterActive,
    activeTripFilterValue,
    showTripFilterStatus,
    setTripAttributionAvailable,
    setTaglineAvailable,
    setTermsAvailable,
    setSchemeAvailable,
    renderOrderQuery,
    syncStatusAction,
    syncMessageAction,
    showOrdersError,
    setOrdersBusy,
    clearSensitive,
    showToast,
    editingId,
  };
})();

/* ==========================================================================
 * 4. APP (auth flow + wiring)
 * ==========================================================================*/
const AdminApp = (() => {
  const { els } = AdminUI;
  const busy = {
    login: false, trip: false, startTrip: false, settings: false, branding: false,
    product: false, copy: false, orders: false, bank: false, defaultCourier: false,
    channel: false,
  };
  let authSubscription = null;
  let ordersReloadQueued = false;
  let ordersRevision = 0;
  let dashboardRequestId = 0;
  const trackingRequest = { orderId: '', control: null };
  const settleRequest = { orderId: '' };
  const orderEditRequest = { orderId: '' };
  const itemsRequest = { orderId: '', order: null, lines: [], products: [] };
  const feesRequest = { orderId: '', order: null, lines: [], removed: [] };
  const purchaseRequest = { orderId: '', order: null, receipts: [] };
  const invoiceRequest = { order: null, summary: null };

  const orderQueryKey = (query = {}) => [
    query.status ?? 'ALL',
    query.search ?? '',
    query.trip ?? 'ALL',
    query.courier ?? 'ALL',
    query.sort ?? '',
    query.page ?? 1,
  ].join('\u0001');

  const productQueryKey = (query = {}) => [
    query.search ?? '',
    query.category ?? 'ALL',
    query.availability ?? 'ALL',
    AdminApi.normalizeProductSort(query.sort),
  ].join('\u0001');

  /* ------------------------------------------------------------ rendering */
  const render = (state) => {
    if (!state.session) return; // signed out: nothing to paint
    AdminUI.setSessionEmail(state.session.user?.email);
    AdminUI.renderDashboard(state.dashboard, {
      supported: state.dashboardSupported,
      scope: state.dashboardScope,
    });
    AdminUI.renderProducts(state.products, {
      view: state.productsView,
      trips: state.productTrips,
      total: state.productsTotal,
      activeTotal: state.productsActiveTotal,
      archivedTotal: state.productsArchivedTotal,
      page: state.productsPage,
      pageSize: AdminApi.PRODUCT_PAGE_SIZE,
      query: state.productsQuery,
    });
    AdminUI.renderProductQuery(state.productsQuery);
    AdminUI.renderStartTripArchiveCount(state.productsActiveTotal);
    AdminUI.renderTripsList(state.trips, {
      total: state.tripsTotal,
      page: state.tripsQuery.page,
      pageSize: AdminApi.TRIP_PAGE_SIZE,
      includeArchived: state.tripsQuery.includeArchived,
      scalingSupported: state.tripScalingSupported || AdminApi.supportsTripScaling(),
      scalingMissing: AdminApi.tripScalingMissing(),
    });
    AdminUI.renderBankList(state.bankAccounts);
    AdminUI.renderCourierDefaultOptions();
    AdminUI.renderLookupList('couriers', state.lookups.couriers, {
      defaultCourier: state.trip?.default_courier,
    });
    AdminUI.renderOrders(state.orders, state.orderProducts, {
      total: state.ordersTotal,
      page: state.ordersQuery.page,
      pending: state.ordersPending,
      status: state.ordersQuery.status,
      search: state.ordersQuery.search,
      trip: state.ordersQuery.trip,
      courier: state.ordersQuery.courier,
      trips: state.tripOptions,
    });

    const current = state.editingId ? state.products.find((product) => product.id === state.editingId) : null;
    if ((current?.id ?? '') !== AdminUI.editingId()) AdminUI.renderProductForm(current);
  };

  /* ---------------------------------------------------------------- errors */
  const mapAuthError = (error) => {
    const message = String(error?.message ?? '');
    if (/invalid login credentials/i.test(message)) return 'Email atau kata sandi salah.';
    if (/email not confirmed/i.test(message)) {
      return 'Email belum dikonfirmasi. Buka tautan konfirmasi di inbox, atau matikan "Confirm email" di Supabase.';
    }
    if (/rate limit|too many requests/i.test(message)) return 'Terlalu banyak percobaan masuk. Tunggu sebentar lalu coba lagi.';
    if (/failed to fetch|network/i.test(message)) return 'Tidak bisa menghubungi server. Periksa koneksi internet.';
    return message || 'Gagal masuk. Coba lagi.';
  };

  const mapDbError = (error) => {
    const code = String(error?.code ?? '');
    const message = String(error?.message ?? '');
    if (/bucket not found/i.test(message)) {
      return 'Bucket bukti belum dibuat. Jalankan 0.26.1-order-receipts-storage.sql.';
    }
    if (/object not found/i.test(message)) {
      return 'Berkas bukti tidak ditemukan. Unggah ulang bukti.';
    }
    if (/payload too large|maximum allowed size|exceeded.*size/i.test(message)) {
      return 'Ukuran berkas maksimal 5 MB.';
    }
    if (/mime type|content type/i.test(message)) {
      return 'Tipe berkas harus JPEG, PNG, WebP, atau PDF.';
    }
    if (code === '23503') {
      return 'Produk sudah dipakai di pesanan sehingga tidak bisa dihapus. Set kuotanya ke 0 atau biarkan diarsipkan agar tidak tampil di toko.';
    }
    if (code === '23505') return 'Nama sudah ada. Gunakan nama lain.';
    if (code === '23514') return 'Data ditolak aturan database. Periksa kembali isian (harga/kuota tidak boleh negatif).';
    if (code === '42501' || /permission denied|row-level security/i.test(message)) {
      return 'Akses ditolak. Sesi admin mungkin sudah berakhir — masuk ulang.';
    }
    if (code === 'PGRST116') return 'Data tidak ditemukan. Muat ulang halaman.';
    if (code === 'PGRST204' || code === '42703') {
      return 'Skema database belum diperbarui. Jalankan ulang supabase/schema.sql lalu muat ulang halaman.';
    }
    if (code === 'PGRST202') {
      return 'Fungsi database belum diperbarui. Jalankan ulang supabase/schema.sql di Supabase.';
    }
    if (error?.hint === 'BANK_NOT_FOUND') return 'Rekening bank sudah tidak ada. Muat ulang halaman.';
    if (error?.hint === 'BANK_LIMIT_REACHED') return 'Maksimal 5 rekening bank. Hapus salah satu dulu.';
    if (error?.hint === 'BANK_ACTIVE') return 'Rekening ini sedang ditampilkan. Matikan dulu sebelum menghapusnya.';
    if (error?.hint === 'COURIER_LIMIT_REACHED') return 'Maksimal 10 kurir. Hapus salah satu dulu.';
    if (error?.hint === 'COURIER_NOT_FOUND') return 'Kurir tidak ada di daftar kurir. Tambahkan dulu di tab Kurir.';
    if (error?.hint === 'PAYMENT_CHANNEL_NOT_FOUND') return 'Metode pembayaran sudah tidak ada. Muat ulang halaman.';
    if (error?.hint === 'PAYMENT_CHANNEL_INACTIVE') return 'Metode pembayaran sudah tidak aktif. Pilih yang aktif di checkout.';
    if (error?.hint === 'PAYMENT_DEFAULT_INACTIVE') return 'Aktifkan metode ini dulu sebelum menjadikannya default.';
    if (error?.hint === 'CHANNEL_LIMIT_REACHED') return `Maksimal ${PAYMENT_CHANNEL_LIMIT} metode pembayaran. Hapus salah satu dulu.`;
    if (error?.hint === 'QRIS_ACTIVE_CONFLICT') return 'Hanya satu QRIS yang boleh aktif. Nonaktifkan QRIS lain dulu.';
    if (error?.hint === 'ORDER_FINAL') return 'Pesanan yang sudah selesai atau dibatalkan tidak bisa diubah.';
    if (error?.hint === 'SCHEME_LOCKED') return 'Skema pembayaran terkunci setelah pembayaran pertama.';
    if (error?.hint === 'TRIP_ARCHIVED') return 'Pesanan dari trip yang sudah diarsipkan tidak bisa diubah.';
    if (error?.hint === 'ORDER_LOCKED') return 'Pesanan yang sudah dikirim tidak bisa diubah produknya.';
    if (error?.hint === 'TOTAL_BELOW_DEPOSIT') return 'Total baru lebih kecil dari DP yang sudah dibayar.';
    if (error?.hint === 'PRODUCT_OTHER_TRIP') return 'Produk bukan bagian dari trip pesanan ini.';
    if (error?.hint === 'PRODUCT_NOT_FOUND') return 'Produk tidak ditemukan atau sudah diarsipkan.';
    if (error?.hint === 'OUT_OF_STOCK') return message || 'Stok produk tidak mencukupi.';
    if (error?.hint === 'ORDER_NOT_FOUND') return 'Pesanan sudah tidak ada. Muat ulang daftar pesanan.';
    if (error?.hint === 'FEE_NOT_FOUND') return 'Biaya tambahan sudah tidak ada. Muat ulang daftar pesanan.';
    if (error?.hint === 'BALANCE_OUTSTANDING') {
      return 'Sisa pelunasan belum lunas. Tandai lunas dulu, atau centang "Kirim tanpa pelunasan".';
    }
    if (error?.hint === 'PAYMENT_PENDING') return 'Pesanan belum menerima pembayaran pertama, belum ada sisa yang bisa dilunasi.';
    if (error?.hint === 'ORDER_SETTLED') return 'Pesanan sudah lunas; nominalnya tidak bisa diubah lagi.';
    if (code === 'P0002') return 'Pesanan sudah tidak ada. Muat ulang daftar pesanan.';
    if (code === 'P0003') {
      return message || 'Stok produk ini sudah habis, pesanan tidak bisa diaktifkan lagi.';
    }
    if (/failed to fetch|network/i.test(message)) return 'Koneksi ke server gagal. Periksa internet lalu coba lagi.';
    return message || 'Terjadi kesalahan. Coba lagi.';
  };

  /* ------------------------------------------------------------------ data */
  const loadDashboard = async ({ silent = false } = {}) => {
    const session = AdminStore.get().session;
    if (!session) return;
    const requestId = ++dashboardRequestId;
    const readRevision = ordersRevision;
    const scope = AdminStore.get().dashboardScope;
    const activeTripId = AdminStore.get().dashboard?.active_trip?.id
      ?? (AdminStore.get().trips ?? []).find((item) => item.is_active)?.id
      ?? null;
    const tripId = scope === 'ACTIVE' ? activeTripId : null;
    try {
      const result = await AdminApi.fetchDashboard({ tripId });
      if (!session || AdminStore.get().session !== session || requestId !== dashboardRequestId) return;
      AdminStore.set({
        dashboard: result.supported === false ? null : result.data,
        dashboardSupported: result.supported !== false,
        dashboardLoadedAt: Date.now(),
        dashboardRevision: readRevision,
      });
    } catch (error) {
      console.error('[Admin] dashboard read failed', error);
      if (!silent) AdminUI.showToast('Ringkasan gagal dimuat. Coba lagi.', 'error');
    }
  };

  const loadAll = async () => {
    const loadedQueryKey = orderQueryKey(AdminStore.get().ordersQuery);
    const session = AdminStore.get().session;
    const view = AdminStore.get().productsView;
    const productPage = Math.max(1, AdminStore.get().productsPage);
    const tripsQuery = AdminStore.get().tripsQuery;
    const productsQuery = AdminStore.get().productsQuery ?? {};
    const loadedProductKey = [view, productPage, productQueryKey(productsQuery)].join('\u0001');
    const productOffset = (productPage - 1) * AdminApi.PRODUCT_PAGE_SIZE;
    const tripOffset = (Math.max(1, tripsQuery.page) - 1) * AdminApi.TRIP_PAGE_SIZE;

    // Ringkasan follows the scope the tab is showing. On the first load the
    // active trip id is not known yet, so 'ACTIVE' falls back to all trips
    // until a dashboard answer carries active_trip.
    const dashboardScope = AdminStore.get().dashboardScope;
    const dashboardActiveTripId = AdminStore.get().dashboard?.active_trip?.id
      ?? (AdminStore.get().trips ?? []).find((item) => item.is_active)?.id
      ?? null;
    const dashboardTripId = dashboardScope === 'ACTIVE' ? dashboardActiveTripId : null;
    // A later refresh (or another full load) supersedes this snapshot; capture
    // both the request and the order revision it was read against.
    const dashboardRequest = ++dashboardRequestId;
    const dashboardReadRevision = ordersRevision;

    // The capability probe runs alongside the reads so the first paint already
    // knows whether this database can store Disiapkan, tracking and templates.
    const [probe, tripResult, productsResult, countsResult, ordersResult, tripsResult, tripOptionsResult, banksResult, channelsResult, dashboardResult] = await Promise.allSettled([
      AdminApi.probeFeatures(),
      AdminApi.fetchTrip(),
      AdminApi.fetchProducts({ ...productsQuery, archived: view === 'archived', limit: AdminApi.PRODUCT_PAGE_SIZE, offset: productOffset }),
      AdminApi.countProducts(),
      AdminApi.fetchOrders(AdminStore.get().ordersQuery),
      AdminApi.fetchTrips({ search: tripsQuery.search, limit: AdminApi.TRIP_PAGE_SIZE, offset: tripOffset, includeArchived: tripsQuery.includeArchived }),
      AdminApi.fetchTrips({ limit: AdminApi.TRIP_OPTION_LIMIT, includeArchived: true }),
      AdminApi.fetchBankAccounts(),
      AdminApi.fetchPaymentChannels(),
      AdminApi.fetchDashboard({ tripId: dashboardTripId }),
    ]);
    // Signed out (or replaced by another session) while the reads were running:
    // never paint the old admin's data into the next view.
    if (!session || AdminStore.get().session !== session) return;
    const features = probe.status === 'fulfilled'
      ? probe.value
      : { tracking: false, templates: false, taxonomy: false, banks: false, tripTimezone: false, orderTimezone: false };

    const trip = tripResult.status === 'fulfilled' ? tripResult.value : null;
    const orders =
      ordersResult.status === 'fulfilled'
        ? ordersResult.value
        : { rows: [], total: 0, pending: 0, attribution: true, orderProducts: [] };
    const products = productsResult.status === 'fulfilled'
      ? productsResult.value
      : { rows: [], total: 0 };
    const counts = countsResult.status === 'fulfilled'
      ? countsResult.value
      : { active: 0, archived: 0 };
    const trips = tripsResult.status === 'fulfilled'
      ? tripsResult.value
      : { rows: [], total: 0, scaling: false };
    const tripOptions = tripOptionsResult.status === 'fulfilled'
      ? tripOptionsResult.value
      : { rows: [], total: 0, scaling: false };
    const activeTrip = [...trips.rows, ...tripOptions.rows].find((item) => item?.is_active) ?? null;
    // The active trip is the display authority from 0.37.0. Fall back to the
    // setting mirror when the trips reads failed or the project is older.
    const tripZone = activeTrip?.timezone || trip?.admin_timezone;
    const tripForForm = trip ? { ...trip, timezone: tripZone } : null;
    setDisplayTimezone(tripZone);
    // The orders select is the authority: a failed trips read must not claim
    // 0.11.0 is missing when the columns answered.
    const attribution = orders.attribution !== false;
    const bankAccounts = banksResult.status === 'fulfilled' ? banksResult.value : [];
    const paymentChannels = channelsResult.status === 'fulfilled' ? channelsResult.value : [];
    const paymentChannelsSupported = channelsResult.status === 'fulfilled';
    const activeTotal = countsResult.status === 'fulfilled'
      ? counts.active
      : products.rows.filter((product) => !product.archived_at).length;
    const archivedTotal = countsResult.status === 'fulfilled'
      ? counts.archived
      : products.rows.filter((product) => product.archived_at).length;

    // A rejected dashboard read is a blip, not a missing function: leave the
    // tri-state alone so the migration note cannot appear because of it.
    const dashboardOutcome = dashboardResult.status === 'fulfilled' ? dashboardResult.value : null;
    const dashboardState = dashboardOutcome && dashboardRequest === dashboardRequestId
      ? {
        dashboard: dashboardOutcome.supported === false ? null : dashboardOutcome.data,
        dashboardSupported: dashboardOutcome.supported !== false,
        dashboardLoadedAt: Date.now(),
        dashboardRevision: dashboardReadRevision,
      }
      : {};

    const productTrips = products.rows.length
      ? await AdminApi.fetchTripsByIds(products.rows.map((product) => product.trip_id)).catch(() => [])
      : [];
    if (!session || AdminStore.get().session !== session) return;

    // A filter changed while the first read was running: its rows belong to a
    // query the controls no longer show, so leave that slice to the newer load.
    const orderState = orderQueryKey(AdminStore.get().ordersQuery) === loadedQueryKey
      ? { orders: orders.rows, ordersTotal: orders.total, ordersPending: orders.pending, orderProducts: orders.orderProducts ?? [] }
      : {};
    const currentProductKey = [
      AdminStore.get().productsView,
      Math.max(1, AdminStore.get().productsPage),
      productQueryKey(AdminStore.get().productsQuery),
    ].join('\u0001');
    const productState = currentProductKey === loadedProductKey
      ? { products: products.rows, productsTotal: products.total, productTrips }
      : {};

    AdminStore.set({
      trip: tripForForm,
      settingsLoaded: tripResult.status === 'fulfilled',
      trips: attribution ? trips.rows : [],
      tripsTotal: attribution ? trips.total : 0,
      tripScalingSupported: Boolean(trips.scaling || tripOptions.scaling),
      tripOptions: attribution ? tripOptions.rows : [],
      productsActiveTotal: activeTotal,
      productsArchivedTotal: archivedTotal,
      ...productState,
      ...orderState,
      ...dashboardState,
      bankAccounts,
      paymentChannels,
      loaded: true,
    });

    // Starting a trip replaces the active id in the same load, but the dashboard
    // call above had to use the id known before the read. Rescope once with the
    // fresh id so "Trip aktif" does not show the previous trip for one refresh.
    const activeDashboardId = dashboardState.dashboard?.active_trip?.id ?? null;
    if (AdminStore.get().dashboardScope === 'ACTIVE'
        && activeDashboardId
        && activeDashboardId !== dashboardTripId) {
      loadDashboard();
    }

    if (tripForForm) {
      AdminUI.fillTripForm(tripForForm);
      AdminUI.fillSettingsForm(tripForForm);
    }
    AdminUI.renderStartTripTimezoneOptions(tripForForm?.timezone || getDisplayTimezone());
    AdminUI.fillBrandingForm(tripForForm);
    AdminUI.setTaglineAvailable(AdminApi.supportsTagline());
    AdminUI.setTermsAvailable(AdminApi.supportsTerms());
    AdminUI.setTimezoneAvailable(AdminApi.supportsTimezone());
    AdminUI.setTripTimezoneAvailable(AdminApi.supportsTripTimezone());
    AdminUI.setTimezoneMode(AdminApi.supportsTripTimezone());
    AdminUI.setSchemeAvailable(AdminApi.supportsScheme());
    AdminUI.setCourierDefaultAvailable(AdminApi.supportsDefaultCourier());
    AdminUI.renderCourierDefaultOptions();
    AdminUI.setTripAttributionAvailable(attribution);
    AdminUI.setOrderFeesAvailable(AdminApi.supportsOrderFees());
    AdminUI.setFeeReceiptsAvailable(AdminApi.supportsFeeReceipts());
    AdminUI.setPurchaseReceiptsAvailable(AdminApi.supportsPurchaseReceipts());
    AdminUI.setProductCatalogAvailable(AdminApi.supportsProductCatalog(), AdminApi.productCatalogMissing());
    AdminUI.renderStartTripArchiveCount(activeTotal);
    if (attribution) {
      const selected = AdminStore.get().ordersQuery.trip;
      AdminUI.renderTripFilterOptions(tripOptions.rows, {
        selected,
        selectedTrip: tripOptions.rows.find((item) => item.id === selected) ?? null,
      });
    }

    // The probe may have withdrawn Disiapkan from the menus, so repaint them.
    AdminUI.renderOrderFilterOptions();
    AdminUI.setTemplatesAvailable(features.templates);
    AdminUI.setTaxonomyAvailable(features.taxonomy);
    AdminUI.setBankAvailable(features.banks);
    if (features.banks) AdminUI.setBankHolderAvailable(AdminApi.supportsBankHolder());
    AdminUI.renderBankList(bankAccounts);
    AdminUI.setChannelAvailable(paymentChannelsSupported);
    AdminUI.renderChannelList(paymentChannels, tripForForm?.default_payment_channel ?? null);

    if (features.templates) {
      try {
        const templates = await AdminApi.fetchMessageTemplates();
        if (AdminStore.get().session !== session) return;
        AdminStore.set({ messageTemplates: templates, templatesLoaded: true });
      } catch (error) {
        if (AdminStore.get().session !== session) return;
        AdminStore.set({ templatesLoaded: false });
        console.warn('[Admin] message_templates unreadable', error);
        AdminUI.showTemplatesError(
          'Template tersimpan gagal dimuat. Muat ulang halaman sebelum menyimpan, agar template lama tidak tertimpa.'
        );
      }
    }
    AdminUI.renderTemplates(AdminStore.get().messageTemplates);

    if (features.taxonomy) {
      await refreshLookups();
    } else {
      AdminUI.renderLookupList('categories', []);
      AdminUI.renderLookupList('couriers', []);
    }

    if (orderQueryKey(AdminStore.get().ordersQuery) === loadedQueryKey) {
      AdminUI.showOrdersError(
        ordersResult.status === 'rejected' ? mapDbError(ordersResult.reason) : ''
      );
    }

    if (tripResult.status === 'rejected') {
      AdminUI.showToast(`Pengaturan trip gagal dimuat: ${mapDbError(tripResult.reason)}`, 'error');
    }
    if (productsResult.status === 'rejected') {
      AdminUI.showToast(`Produk gagal dimuat: ${mapDbError(productsResult.reason)}`, 'error');
    }
    if (tripsResult.status === 'rejected' && !AdminApi.isMissingSchema(tripsResult.reason)) {
      AdminUI.showToast(`Daftar trip gagal dimuat: ${mapDbError(tripsResult.reason)}`, 'error');
    }
    if (countsResult.status === 'rejected') {
      console.warn('[Admin] product counts failed', countsResult.reason);
    }
  };

  /**
   * One page of orders for the current status/search/page.
   * A filter or page change that lands while a request is in flight is queued,
   * not dropped: otherwise the controls would show a query the table never ran.
   */
  const loadOrders = async ({ quiet = false } = {}) => {
    const session = AdminStore.get().session;
    if (!session) return false;
    if (busy.orders) {
      ordersReloadQueued = true;
      return false;
    }
    busy.orders = true;
    AdminUI.setOrdersBusy(true);
    if (!quiet) AdminUI.showOrdersError('');

    try {
      let query = AdminStore.get().ordersQuery;
      let requestedKey = orderQueryKey(query);
      const revision = ordersRevision;
      let result = await AdminApi.fetchOrders(query);
      if (!session || AdminStore.get().session !== session) return false;

      // A newer filter/page owns the screen now; let the queued load paint it.
      if (orderQueryKey(AdminStore.get().ordersQuery) !== requestedKey) {
        ordersReloadQueued = true;
        return false;
      }

      // A page can fall off the end: cancelling an order while the last page is
      // open, or keeping a page number after a filter that matches less. Step
      // back once instead of showing an empty list under "Halaman 4 dari 2".
      const pages = Math.max(1, Math.ceil(result.total / AdminApi.ORDER_PAGE_SIZE));
      if (result.rows.length === 0 && result.total > 0 && query.page > pages) {
        query = { ...query, page: pages };
        AdminStore.set({ ordersQuery: query });
        requestedKey = orderQueryKey(query);
        result = await AdminApi.fetchOrders(query);
        if (!session || AdminStore.get().session !== session) return false;
        if (orderQueryKey(AdminStore.get().ordersQuery) !== requestedKey) {
          ordersReloadQueued = true;
          return false;
        }
      }

      // A status or resi change landed while this request was running; its
      // payload is older than the local row. Re-read instead of overwriting.
      if (revision !== ordersRevision) {
        ordersReloadQueued = true;
        return false;
      }

      AdminStore.set({
        orders: result.rows,
        ordersTotal: result.total,
        ordersPending: result.pending,
        orderProducts: result.orderProducts ?? [],
      });
      return true;
    } catch (error) {
      console.error('[Admin] load orders failed', error);
      AdminUI.showOrdersError(mapDbError(error));
      return false;
    } finally {
      busy.orders = false;
      AdminUI.setOrdersBusy(false);
      if (ordersReloadQueued) {
        ordersReloadQueued = false;
        if (AdminStore.get().session) loadOrders({ quiet: true });
      }
    }
  };

  /** Reads the controls and reloads from page 1: a filter change makes the old page number meaningless. */
  const applyOrderFilters = () => {
    const status = String(els.ordersStatus?.value || 'ALL');
    const trip = String(els.ordersTrip?.value || 'ALL');
    const courier = String(els.ordersKurir?.value || 'ALL');
    const sort = AdminApi.normalizeOrderSort(els.ordersSort?.value);
    const search = String(els.ordersSearch?.value ?? '').trim();
    AdminUI.renderOrderQuery({ status, search, trip, courier, sort });
    AdminStore.set({ ordersQuery: { status, search, trip, courier, sort, page: 1 } });
    loadOrders();
  };

  /** Re-reads the Trips page and the order-filter options. Follow-up work: never throws. */
  const refreshTrips = async () => {
    const session = AdminStore.get().session;
    if (!session) return [];
    try {
      const query = AdminStore.get().tripsQuery;
      const offset = (Math.max(1, query.page) - 1) * AdminApi.TRIP_PAGE_SIZE;
      const [list, options] = await Promise.all([
        AdminApi.fetchTrips({
          search: query.search,
          limit: AdminApi.TRIP_PAGE_SIZE,
          offset,
          includeArchived: query.includeArchived,
        }),
        AdminApi.fetchTrips({ limit: AdminApi.TRIP_OPTION_LIMIT, includeArchived: true }),
      ]);
      if (AdminStore.get().session !== session) return [];
      const scalingSupported = Boolean(list.scaling || options.scaling);
      AdminStore.set({
        trips: list.rows,
        tripsTotal: list.total,
        tripOptions: options.rows,
        tripScalingSupported: scalingSupported,
      });
      const selected = AdminStore.get().ordersQuery.trip;
      AdminUI.renderTripFilterOptions(options.rows, {
        selected,
        selectedTrip: options.rows.find((item) => item.id === selected) ?? null,
      });
      AdminUI.setTripAttributionAvailable(true);
      return list.rows;
    } catch (error) {
      if (AdminStore.get().session !== session) return [];
      if (!AdminApi.isMissingSchema(error)) console.error('[Admin] refresh trips failed', error);
      return [];
    }
  };

  const loadTrips = async () => {
    const session = AdminStore.get().session;
    if (!session) return;
    const query = AdminStore.get().tripsQuery;
    const offset = (Math.max(1, query.page) - 1) * AdminApi.TRIP_PAGE_SIZE;
    try {
      const list = await AdminApi.fetchTrips({
        search: query.search,
        limit: AdminApi.TRIP_PAGE_SIZE,
        offset,
        includeArchived: query.includeArchived,
      });
      if (AdminStore.get().session !== session) return;
      AdminStore.set({
        trips: list.rows,
        tripsTotal: list.total,
        tripScalingSupported: Boolean(list.scaling),
      });
    } catch (error) {
      if (AdminStore.get().session !== session) return;
      if (!AdminApi.isMissingSchema(error)) {
        AdminUI.showToast(`Daftar trip gagal dimuat: ${mapDbError(error)}`, 'error');
      }
    }
  };

  const queueTripSearch = debounce((term) => {
    const query = AdminStore.get().tripsQuery;
    AdminStore.set({ tripsQuery: { ...query, search: String(term ?? '').trim(), page: 1 } });
    loadTrips();
  }, 300);

  const toggleTripsArchived = (checked) => {
    const query = AdminStore.get().tripsQuery;
    AdminStore.set({ tripsQuery: { ...query, includeArchived: Boolean(checked), page: 1 } });
    loadTrips();
  };

  const goToTripsPage = (delta) => {
    const { tripsQuery, tripsTotal } = AdminStore.get();
    const pages = Math.max(1, Math.ceil(tripsTotal / AdminApi.TRIP_PAGE_SIZE));
    const page = Math.min(Math.max(1, tripsQuery.page + delta), pages);
    if (page === tripsQuery.page) return;
    AdminStore.set({ tripsQuery: { ...tripsQuery, page } });
    loadTrips();
  };

  const handleTripArchive = async (tripId, archived, button) => {
    if (!tripId || button?.disabled) return;
    if (button) {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
    }
    try {
      await AdminApi.setTripArchived(tripId, archived);
      await loadTrips();
      await refreshTrips();
      AdminUI.showToast(archived ? 'Trip diarsipkan.' : 'Trip dipulihkan.', 'success');
    } catch (error) {
      console.error('[Admin] setTripArchived failed', error);
      const code = String(error?.code ?? '');
      AdminUI.showToast(
        code === '22023' || error?.hint === 'TRIP_ACTIVE'
          ? 'Trip aktif tidak bisa diarsipkan. Mulai trip baru untuk mengarsipkannya.'
          : mapDbError(error),
        'error'
      );
    } finally {
      if (button?.isConnected) {
        button.disabled = false;
        button.removeAttribute('aria-busy');
      }
    }
  };

  const goToOrdersPage = (delta) => {
    const { ordersQuery, ordersTotal } = AdminStore.get();
    const pages = Math.max(1, Math.ceil(ordersTotal / AdminApi.ORDER_PAGE_SIZE));
    const page = Math.min(Math.max(1, ordersQuery.page + delta), pages);
    if (page === ordersQuery.page) return;
    AdminStore.set({ ordersQuery: { ...ordersQuery, page } });
    loadOrders();
  };

  /** Typing should cost one request, not one per key. */
  const queueOrderSearch = debounce(applyOrderFilters, 300);

  const tripFilterSelected = () => String(els.ordersTrip?.value || 'ALL');

  /** Restores the unfiltered page of options; used on open and on close. */
  const restoreTripFilterOptions = () => {
    const selected = tripFilterSelected();
    const options = AdminStore.get().tripOptions ?? [];
    AdminUI.renderTripFilterOptions(options, {
      selected,
      selectedTrip: options.find((item) => item.id === selected) ?? null,
    });
  };

  const openTripFilter = () => {
    if (!els.ordersTripButton || els.ordersTripButton.disabled) return;
    restoreTripFilterOptions();
    AdminUI.setTripFilterOpen(true);
  };

  const closeTripFilter = ({ restore = true, focusButton = false } = {}) => {
    if (els.ordersTripPanel?.classList.contains('hidden')) return;
    queueTripFilterSearch.cancel();
    // Drop the narrowed view so the next open starts from the full page.
    if (restore) restoreTripFilterOptions();
    AdminUI.setTripFilterOpen(false);
    if (focusButton) els.ordersTripButton?.focus({ preventScroll: true });
  };

  /** The change listener on the hidden select is the one write path. */
  const selectTripFilterValue = (value) => {
    const select = els.ordersTrip;
    if (!select) return;
    const next = String(value ?? '');
    const changed = Boolean(next) && select.value !== next;
    closeTripFilter({ restore: false, focusButton: true });
    if (!changed) {
      AdminUI.syncTripFilterLabel();
      return;
    }
    select.value = next;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  };

  /**
   * The trip filter is a search over one page of trips, not the whole table.
   * The store keeps the unfiltered page, so closing the panel restores it.
   */
  const queueTripFilterSearch = debounce(async (term) => {
    const session = AdminStore.get().session;
    if (!session) return;
    // Pre-0.22 has no server search; the local filter has already run.
    if (AdminApi.tripScalingMissing()) return;
    try {
      if (!(els.ordersTripOptions?.children.length)) AdminUI.showTripFilterStatus('Mencari…');
      const { rows } = await AdminApi.fetchTrips({
        search: String(term ?? '').trim(),
        limit: AdminApi.TRIP_OPTION_LIMIT,
        includeArchived: true,
      });
      if (AdminStore.get().session !== session) return;
      // Closed while the request ran: closeTripFilter() already restored the
      // full page, so a late response must not narrow it again.
      if (els.ordersTripPanel?.classList.contains('hidden')) return;
      const selected = tripFilterSelected();
      // Keep the current filter visible when the search no longer matches it.
      const selectedTrip = rows.find((item) => item.id === selected)
        ?? (AdminStore.get().tripOptions ?? []).find((item) => item.id === selected)
        ?? null;
      AdminUI.renderTripFilterOptions(rows, {
        selected,
        selectedTrip,
      });
      // The operator may have typed again while the request ran.
      AdminUI.filterTripOptionList(els.ordersTripSearch?.value ?? '');
    } catch (error) {
      if (AdminStore.get().session !== session) return;
      if (!AdminApi.isMissingSchema(error)) console.error('[Admin] trip filter search failed', error);
      if (!(els.ordersTripOptions?.children.length)) AdminUI.showTripFilterStatus('Gagal memuat trip.');
    }
  }, 300);

  /**
   * Reflects a status change in the loaded page. When a status filter is on and
   * the order no longer matches it, the row leaves — otherwise the list would
   * show a "menunggu bayar" row under that very filter, and the totals would
   * stay wrong until the next reload.
   */
  const applyStatusLocally = (orderId, nextStatus) => {
    const { orders, ordersQuery, ordersTotal, ordersPending } = AdminStore.get();
    const previous = orders.find((order) => order.id === orderId);
    let rows = orders.map((order) => (order.id === orderId ? { ...order, status: nextStatus } : order));
    let total = ordersTotal;
    let removed = false;

    if (ordersQuery.status !== 'ALL' && nextStatus !== ordersQuery.status) {
      rows = rows.filter((order) => order.id !== orderId);
      total = Math.max(0, total - 1);
      removed = true;
    }

    const pendingDelta =
      (nextStatus === 'PENDING_DP' ? 1 : 0) - (previous?.status === 'PENDING_DP' ? 1 : 0);

    ordersRevision += 1;
    AdminStore.set({
      orders: rows,
      ordersTotal: total,
      ordersPending: Math.max(0, ordersPending + pendingDelta),
    });
    return { removed, remaining: rows.length, total };
  };

  /** Keeps a row's resi line in step without refetching the page. */
  const applyTrackingLocally = (orderId, result) => {
    const orders = AdminStore.get().orders.map((order) => (
      order.id === orderId
        ? {
          ...order,
          tracking_number: result?.tracking_number ?? order.tracking_number,
          tracking_url: result?.tracking_url ?? order.tracking_url,
        }
        : order
    ));
    ordersRevision += 1;
    AdminStore.set({ orders });
  };

  /** Reflects a Tandai Lunas write in the loaded page (badge + button). */
  const applySettlementLocally = (orderId, result) => {
    const orders = AdminStore.get().orders.map((order) => (
      order.id === orderId
        ? {
          ...order,
          settled_at: result?.settled_at ?? order.settled_at,
          settled_by: result?.settled_by ?? order.settled_by,
        }
        : order
    ));
    ordersRevision += 1;
    AdminStore.set({ orders });
  };

  /** Reflects a contact/courier edit in the loaded page. */
  const applyDetailsLocally = (orderId, result) => {
    const orders = AdminStore.get().orders.map((order) => (
      order.id === orderId
        ? {
          ...order,
          customer_wa: result?.customer_wa ?? order.customer_wa,
          shipping_address: result?.shipping_address ?? order.shipping_address,
          courier: result?.courier ?? order.courier,
        }
        : order
    ));
    ordersRevision += 1;
    AdminStore.set({ orders });
  };

  /** Reflects a DP/FULL switch in the loaded page; labels and totals follow. */
  const applySchemeLocally = (orderId, result) => {
    const orders = AdminStore.get().orders.map((order) => (
      order.id === orderId
        ? {
          ...order,
          payment_scheme: result?.payment_scheme ?? order.payment_scheme,
          dp_amount: result?.dp_amount ?? order.dp_amount,
          remaining_amount: result?.remaining_amount ?? order.remaining_amount,
        }
        : order
    ));
    ordersRevision += 1;
    AdminStore.set({ orders });
  };

  /** Reflects an item edit in the loaded page, including new product names. */
  const applyItemsLocally = (orderId, result, lines) => {
    const orders = AdminStore.get().orders.map((order) => (
      order.id === orderId
        ? {
          ...order,
          total_amount: result?.total_amount ?? order.total_amount,
          dp_amount: result?.dp_amount ?? order.dp_amount,
          remaining_amount: result?.remaining_amount ?? order.remaining_amount,
          order_items: Array.isArray(result?.items)
            ? result.items.map((item) => ({
              product_id: item.product_id,
              quantity: item.quantity,
              notes: item.notes,
              price_at_purchase: item.price_at_purchase,
              fee_at_purchase: item.fee_at_purchase,
            }))
            : order.order_items,
        }
        : order
    ));
    const known = new Map((AdminStore.get().orderProducts ?? []).map((product) => [String(product.id), product]));
    lines.forEach((line) => {
      if (!known.has(line.product_id)) known.set(line.product_id, { id: line.product_id, name: line.name });
    });
    ordersRevision += 1;
    AdminStore.set({ orders, orderProducts: [...known.values()] });
  };

  /** The RPC returns `receipt`; the order select embeds `order_fee_receipts`. */
  const normalizeFeeRow = (fee) => {
    const relation = fee?.order_fee_receipts;
    const receipt = fee?.receipt
      ?? (Array.isArray(relation) ? relation[0] : relation);
    const next = { ...fee, order_fee_receipts: receipt ? [receipt] : [] };
    delete next.receipt;
    return next;
  };

  /** Reflects a fee edit in the loaded page. Fees do not touch product names. */
  const applyFeesLocally = (orderId, result) => {
    const orders = AdminStore.get().orders.map((order) => (
      order.id === orderId
        ? {
          ...order,
          total_amount: result?.total_amount ?? order.total_amount,
          dp_amount: result?.dp_amount ?? order.dp_amount,
          remaining_amount: result?.remaining_amount ?? order.remaining_amount,
          order_fees: Array.isArray(result?.fees)
            ? result.fees.map(normalizeFeeRow)
            : order.order_fees,
        }
        : order
    ));
    ordersRevision += 1;
    AdminStore.set({ orders });
  };

  /** Reflects one receipt upload/removal without rebuilding the whole page. */
  const applyFeeReceiptLocally = (orderId, feeId, receipt) => {
    const orders = AdminStore.get().orders.map((order) => {
      if (order.id !== orderId) return order;
      const fees = (Array.isArray(order.order_fees) ? order.order_fees : []).map((fee) => (
        String(fee.id) === String(feeId)
          ? normalizeFeeRow({ ...fee, order_fee_receipts: receipt ? [receipt] : [], receipt: null })
          : fee
      ));
      return { ...order, order_fees: fees };
    });
    ordersRevision += 1;
    AdminStore.set({ orders });
  };

  /* ------------------------------------------------------------------ auth */
  /**
   * Fails closed. An unreachable or missing is_admin() is "not an admin", never
   * "assume allowed" — the panel must not reopen the hole it exists to close.
   */
  const requireAdmin = async (session) => {
    let granted = false;
    try {
      granted = await AdminApi.isAdmin();
    } catch (error) {
      const code = String(error?.code ?? '');
      if (code === 'PGRST202' || code === '42883') {
        throw new Error('Skema database belum diperbarui. Jalankan ulang supabase/schema.sql.');
      }
      throw error;
    }

    if (!granted) {
      await AdminApi.signOut().catch((error) => console.error('[Admin] sign-out failed', error));
      throw new Error('Akun ini tidak terdaftar sebagai admin.');
    }
    return session;
  };

  const enterDashboard = async (session) => {
    AdminStore.set({ session });
    AdminUI.showPhase('app');
    await loadAll();
    // A pre-0.35 project has no admin_dashboard(); land on a tab that works.
    AdminUI.selectTab(AdminStore.get().dashboardSupported === false ? 'pesanan' : 'ringkasan');
  };

  const handleLogin = async (event) => {
    event.preventDefault();
    if (busy.login) return;

    const email = String(els.loginEmail.value ?? '').trim().toLowerCase();
    const password = String(els.loginPassword.value ?? '');

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      AdminUI.showLoginError('Format email tidak valid.');
      els.loginEmail.focus();
      return;
    }
    if (password.length < 6) {
      AdminUI.showLoginError('Kata sandi minimal 6 karakter.');
      els.loginPassword.focus();
      return;
    }

    busy.login = true;
    AdminUI.showLoginError('');
    AdminUI.setLoginBusy(true);

    try {
      const session = await AdminApi.signIn(email, password);
      if (!session) throw new Error('Sesi tidak terbentuk. Coba lagi.');
      await requireAdmin(session);
      els.loginForm.reset();
      await enterDashboard(session);
      AdminUI.showToast('Berhasil masuk. Selamat bekerja!', 'success');
    } catch (error) {
      console.error('[Admin] sign-in failed', error);
      AdminUI.showLoginError(mapAuthError(error));
    } finally {
      busy.login = false;
      AdminUI.setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await AdminApi.signOut();
    } catch (error) {
      console.error('[Admin] sign-out failed', error);
    }
    authSubscription?.unsubscribe?.();
    trackingRequest.orderId = '';
    trackingRequest.control = null;
    orderEditRequest.orderId = '';
    AdminUI.closeOrderEditDialog();
    itemsRequest.orderId = '';
    itemsRequest.order = null;
    AdminUI.closeOrderItemsDialog();
    ordersReloadQueued = false;
    ordersRevision = 0;
    dashboardRequestId += 1;
    AdminStore.reset();
    AdminUI.clearSensitive();
    AdminUI.showLoginError('');
    AdminUI.showPhase('auth');
    AdminUI.showToast('Kamu sudah keluar dari panel.', 'info');
  };

  const boot = async () => {
    AdminUI.cacheElements();
    AdminUI.renderCategoryOptions();
    AdminUI.renderProductFilterOptions();
    AdminUI.renderOrderFilterOptions();
    AdminUI.renderCourierFilterOptions();
    AdminUI.renderOrderSortOptions();
    AdminUI.renderOrderQuery(AdminStore.get().ordersQuery);
    AdminUI.renderTokens();
    AdminUI.renderTimezoneOptions();
    AdminUI.renderTripTimezoneOptions();
    AdminUI.renderStartTripTimezoneOptions();
    AdminUI.selectTab('trip');
    bindEvents();
    AdminStore.subscribe(render);

    // The schedule closes the PO on its own, so a panel left open has to follow.
    els.tripClose?.addEventListener('input', AdminUI.syncCloseHint);
    els.tripTimezone?.addEventListener('change', AdminUI.syncCloseHint);
    window.setInterval(() => AdminUI.renderTripState(AdminStore.get().trip), 15_000);

    if (!isConfigReady()) {
      AdminUI.showPhase('config');
      return;
    }

    try {
      const session = await AdminApi.getSession();
      if (session) {
        try {
          await requireAdmin(session);
          await enterDashboard(session);
        } catch (error) {
          console.error('[Admin] stored session rejected', error);
          AdminUI.showPhase('auth');
          AdminUI.showLoginError(mapAuthError(error));
        }
      } else {
        AdminUI.showPhase('auth');
      }
    } catch (error) {
      console.error('[Admin] session check failed', error);
      AdminUI.showPhase('auth');
      AdminUI.showLoginError('Gagal memeriksa sesi. Periksa koneksi lalu coba lagi.');
    }

    // Supabase warns against awaiting Supabase calls inside this callback,
    // so the handler only reacts to a lost session.
    authSubscription = AdminApi.onAuthChange((event, session) => {
      window.setTimeout(() => {
        if (event === 'SIGNED_OUT' || !session) {
          trackingRequest.orderId = '';
          trackingRequest.control = null;
          settleRequest.orderId = '';
          AdminUI.closeSettleDialog();
          orderEditRequest.orderId = '';
          AdminUI.closeOrderEditDialog();
          itemsRequest.orderId = '';
          itemsRequest.order = null;
          AdminUI.closeOrderItemsDialog();
          ordersReloadQueued = false;
          ordersRevision = 0;
          dashboardRequestId += 1;
          AdminStore.reset();
          AdminUI.clearSensitive();
          AdminUI.showPhase('auth');
        }
      }, 0);
    });
  };

  /* ------------------------------------------------------------------ trip */
  const readTripForm = () => {
    const city = String(els.tripCity.value ?? '').trim();
    const expiryRaw = String(els.tripExpiry.value ?? '').trim();
    const closeRaw = String(els.tripClose.value ?? '').trim();
    const arrival = String(els.tripArrival.value ?? '').trim();
    const scheme = normalizePaymentScheme(els.tripDefaultScheme?.value);
    const timezone = String(els.tripTimezone?.value ?? '').trim() || getDisplayTimezone();

    if (city.length < 1 || city.length > 80) {
      return { ok: false, message: 'Lokasi wajib diisi, maksimal 80 karakter.', focus: els.tripCity };
    }
    const expiry = Number(expiryRaw);
    if (!expiryRaw || !Number.isInteger(expiry) || expiry < 0 || expiry > 20160) {
      return { ok: false, message: 'Batas bayar DP harus angka bulat 0–20160 menit.', focus: els.tripExpiry };
    }
    if (AdminApi.supportsTripTimezone() && !isValidTimezone(timezone)) {
      return { ok: false, message: 'Zona waktu trip tidak dikenal. Pilih zona dari daftar.', focus: els.tripTimezone };
    }
    const closeIso = closeRaw ? fromZonedDateTimeInput(closeRaw, timezone) : null;
    if (closeRaw && !closeIso) {
      return { ok: false, message: 'Tanggal tutup PO tidak valid di zona waktu trip.', focus: els.tripClose };
    }
    if (arrival.length > 120) {
      return { ok: false, message: 'Estimasi tiba maksimal 120 karakter.', focus: els.tripArrival };
    }

    return {
      ok: true,
      patch: {
        destination_city: city,
        pending_dp_expiry_minutes: expiry,
        close_date: closeIso,
        arrival_estimate: arrival || null,
        default_payment_scheme: scheme,
        timezone,
        is_open: Boolean(els.tripOpen.checked),
      },
    };
  };

  const handleTripSubmit = async (event) => {
    event.preventDefault();
    if (busy.trip) return;
    if (!AdminStore.get().settingsLoaded) {
      AdminUI.showToast('Pengaturan trip belum berhasil dimuat. Muat ulang halaman dulu.', 'error');
      return;
    }

    const values = readTripForm();
    if (!values.ok) {
      AdminUI.showToast(values.message, 'error');
      values.focus?.focus();
      return;
    }

    busy.trip = true;
    AdminUI.setTripBusy(true);

    try {
      const saved = await AdminApi.saveTrip(values.patch);
      setDisplayTimezone(saved?.timezone || saved?.admin_timezone);
      AdminStore.set({ trip: saved });
      AdminUI.fillTripForm(saved);
      AdminUI.renderStartTripTimezoneOptions(saved?.timezone || saved?.admin_timezone);
      AdminUI.setTripSavedAt(new Date());
      AdminUI.showToast('Pengaturan trip disimpan.', 'success');
      // The city or the close date may have changed the filter's labels.
      refreshTrips();
    } catch (error) {
      console.error('[Admin] saveTrip failed', error);
      AdminUI.showToast(mapDbError(error), 'error');
    } finally {
      busy.trip = false;
      AdminUI.setTripBusy(false);
    }
  };

  /* ---------------------------------------------------------------- settings */
  const readSettingsForm = () => {
    const wa = String(els.settingWa?.value ?? '').trim();
    const timezoneRaw = String(els.settingTimezone?.value ?? '').trim();
    const terms = String(els.settingTerms?.value ?? '').trim();

    if (wa && !isValidWaNumber(wa)) {
      return { ok: false, message: 'Nomor WhatsApp admin tidak valid (contoh: 08123456789).', focus: els.settingWa };
    }
    if (AdminApi.supportsTimezone() && timezoneRaw && !isValidTimezone(timezoneRaw)) {
      return { ok: false, message: 'Zona waktu tidak dikenal. Pilih zona dari daftar.', focus: els.settingTimezone };
    }
    if (AdminApi.supportsTerms() && terms.length > 5000) {
      return { ok: false, message: 'Syarat & Ketentuan maksimal 5000 karakter.', focus: els.settingTerms };
    }

    return {
      ok: true,
      patch: {
        admin_whatsapp: wa ? normalizePhoneId(wa) : null,
        admin_timezone: normalizeTimezone(timezoneRaw),
        terms_text: terms || null,
      },
    };
  };

  const handleSettingsSubmit = async (event) => {
    event.preventDefault();
    if (busy.settings) return;
    if (!AdminStore.get().settingsLoaded) {
      AdminUI.showSettingsError(
        'Pengaturan toko belum berhasil dimuat. Muat ulang halaman sebelum menyimpan, agar nilai lama tidak tertimpa.'
      );
      return;
    }

    const values = readSettingsForm();
    if (!values.ok) {
      AdminUI.showSettingsError(values.message);
      values.focus?.focus();
      return;
    }

    busy.settings = true;
    AdminUI.setSettingsBusy(true);
    AdminUI.showSettingsError('');

    try {
      const saved = await AdminApi.saveSettings(values.patch);
      const currentZone = AdminStore.get().trip?.timezone;
      const next = saved
        ? { ...saved, timezone: AdminApi.supportsTripTimezone() ? (currentZone || saved.admin_timezone) : saved.admin_timezone }
        : saved;
      setDisplayTimezone(next?.timezone || next?.admin_timezone);
      AdminStore.set({ trip: next });
      // The trip form's datetime-local value is interpreted in the display
      // timezone, so it has to be repainted when that zone changes.
      AdminUI.fillTripForm(next);
      AdminUI.fillSettingsForm(next);
      // Trip labels in the Pesanan filter carry formatted dates too.
      const selected = AdminStore.get().ordersQuery.trip;
      const options = AdminStore.get().tripOptions;
      AdminUI.renderTripFilterOptions(options, {
        selected,
        selectedTrip: options.find((item) => item.id === selected) ?? null,
      });
      AdminUI.setSettingsSavedAt(new Date());
      AdminUI.showToast('Pengaturan toko disimpan.', 'success');
    } catch (error) {
      console.error('[Admin] saveSettings failed', error);
      AdminUI.showSettingsError(mapDbError(error));
    } finally {
      busy.settings = false;
      AdminUI.setSettingsBusy(false);
    }
  };

  /* -------------------------------------------------------------- branding */
  const readBrandingForm = () => {
    const value = (el) => String(el?.value ?? '').trim();
    const siteName = value(els.brandSiteName);
    const subtitle = value(els.brandHeaderSubtitle);
    const titleTemplate = value(els.brandTitleTemplate);
    const description = value(els.brandMetaDescription);
    const keywords = value(els.brandMetaKeywords);
    const headerIcon = value(els.brandHeaderIcon);
    const logoUrl = value(els.brandLogoUrl);
    const bannerIcon = value(els.brandBannerIcon);
    const bannerLabel = value(els.brandBannerLabel);
    const footerBrand = value(els.brandFooterBrand);
    const tagline = String(els.brandTagline?.value ?? '').trim();
    const invoiceNote = String(els.brandInvoiceNote?.value ?? '').trim();
    const theme = AdminUI.selectedBrandingTheme();

    const over = (label, text, max, focus) => (
      text.length > max ? { message: `${label} maksimal ${max} karakter.`, focus } : null
    );
    const tooLong = [
      over('Nama situs', siteName, BRANDING_LIMITS.site_name, els.brandSiteName),
      over('Baris kedua header', subtitle, BRANDING_LIMITS.header_subtitle, els.brandHeaderSubtitle),
      over('Template judul', titleTemplate, BRANDING_LIMITS.title_template, els.brandTitleTemplate),
      over('Meta description', description, BRANDING_LIMITS.meta_description, els.brandMetaDescription),
      over('Meta keywords', keywords, BRANDING_LIMITS.meta_keywords, els.brandMetaKeywords),
      over('Label banner', bannerLabel, BRANDING_LIMITS.banner_label, els.brandBannerLabel),
      over('Teks brand footer', footerBrand, BRANDING_LIMITS.footer_brand, els.brandFooterBrand),
      over('Teks footer', tagline, 200, els.brandTagline),
      over('Catatan invoice', invoiceNote, BRANDING_LIMITS.invoice_note, els.brandInvoiceNote),
    ].find(Boolean);
    if (tooLong) return { ok: false, ...tooLong };

    if (logoUrl && !safeImageUrl(logoUrl)) {
      return { ok: false, message: 'URL logo harus berupa alamat http(s) yang valid.', focus: els.brandLogoUrl };
    }

    // An unusable icon class is not an error: normalizeBranding() drops it and
    // the preview already shows the default, so the save cannot keep junk.
    const patch = {
      site_name: siteName,
      header_subtitle: subtitle,
      title_template: titleTemplate,
      meta_description: description,
      meta_keywords: keywords,
      header_icon: sanitizeFaClass(headerIcon),
      logo_url: logoUrl,
      banner_icon: sanitizeFaClass(bannerIcon),
      banner_label: bannerLabel,
      footer_brand: footerBrand,
      invoice_note: invoiceNote,
      theme,
    };
    // Only when the column exists: a pre-0.13.0 database would reject the whole
    // update, and the field is locked in that case anyway.
    if (AdminApi.supportsTagline()) patch.footer_tagline = tagline || null;

    return { ok: true, patch };
  };

  /** Live preview from raw inputs; normalizeBranding() keeps junk from breaking it. */
  const brandingPreviewFromForm = () => ({
    ...normalizeBranding({
      site_name: els.brandSiteName?.value,
      header_subtitle: els.brandHeaderSubtitle?.value,
      title_template: els.brandTitleTemplate?.value,
      meta_description: els.brandMetaDescription?.value,
      meta_keywords: els.brandMetaKeywords?.value,
      header_icon: els.brandHeaderIcon?.value,
      logo_url: els.brandLogoUrl?.value,
      banner_icon: els.brandBannerIcon?.value,
      banner_label: els.brandBannerLabel?.value,
      footer_brand: els.brandFooterBrand?.value,
      invoice_note: els.brandInvoiceNote?.value,
      theme: AdminUI.selectedBrandingTheme(),
    }),
    tagline: els.brandTagline?.value ?? '',
  });

  const handleBrandingSubmit = async (event) => {
    event.preventDefault();
    if (busy.branding) return;
    if (!AdminApi.supportsBranding()) return;
    if (!AdminStore.get().settingsLoaded) {
      AdminUI.showBrandingError(
        'Pengaturan toko belum berhasil dimuat. Muat ulang halaman sebelum menyimpan, agar nilai lama tidak tertimpa.'
      );
      return;
    }

    const values = readBrandingForm();
    if (!values.ok) {
      AdminUI.showBrandingError(values.message);
      values.focus?.focus();
      return;
    }

    busy.branding = true;
    AdminUI.setBrandingBusy(true);
    AdminUI.showBrandingError('');

    try {
      const saved = await AdminApi.saveBranding(values.patch);
      AdminStore.set({ trip: saved });
      AdminUI.fillBrandingForm(saved);
      AdminUI.setBrandingSavedAt(new Date());
      AdminUI.showToast('Tampilan toko disimpan.', 'success');
    } catch (error) {
      console.error('[Admin] saveBranding failed', error);
      AdminUI.showBrandingError(mapDbError(error));
    } finally {
      busy.branding = false;
      AdminUI.setBrandingBusy(false);
    }
  };

  /* --------------------------------------------------- default courier */
  const handleDefaultCourierChange = async () => {
    if (!AdminApi.supportsDefaultCourier() || busy.defaultCourier) return;
    if (!AdminStore.get().settingsLoaded) {
      AdminUI.showCourierDefaultError('Pengaturan toko belum berhasil dimuat. Muat ulang halaman dulu.');
      return;
    }
    const select = els.courierDefault;
    const value = String(select?.value ?? '').trim();
    const previous = String(AdminStore.get().trip?.default_courier ?? '').trim();
    if (value === previous) return;

    busy.defaultCourier = true;
    AdminUI.showCourierDefaultError('');
    if (select) select.disabled = true;

    try {
      const saved = await AdminApi.saveDefaultCourier(value || null);
      AdminStore.set({ trip: saved });
      // Only the default select changed; do not repaint the whole Trip form and
      // discard edits the admin has not saved yet.
      AdminUI.renderCourierDefaultOptions();
      AdminUI.showToast(
        value ? `Kurir default checkout: ${value}.` : 'Kurir default checkout mengikuti bawaan.',
        'success'
      );
    } catch (error) {
      console.error('[Admin] saveDefaultCourier failed', error);
      AdminUI.showCourierDefaultError(error?.code === '23503'
        ? 'Kurir belum ada di tabel kurir. Tambahkan dulu di tab Kurir, lalu pilih lagi.'
        : mapDbError(error));
      AdminUI.renderCourierDefaultOptions();
    } finally {
      busy.defaultCourier = false;
      AdminUI.setCourierDefaultAvailable(AdminApi.supportsDefaultCourier());
    }
  };

  /* ------------------------------------------------------- new trip (0.11.0) */
  const armStartTrip = () => {
    const button = els.tripStartSubmit;
    if (!button) return;
    button.dataset.armed = '1';
    if (els.tripStartLabel) els.tripStartLabel.textContent = 'Yakin? Klik lagi';
    window.setTimeout(() => {
      if (button.isConnected && button.dataset.armed === '1') {
        button.dataset.armed = '';
        if (els.tripStartLabel) els.tripStartLabel.textContent = 'Mulai trip baru';
      }
    }, 4000);
  };

  /**
   * Opens the next trip: the current one is archived and closed, a new one takes
   * over. Orders keep the trip they were placed under, which is the point.
   */
  const handleStartTrip = async (event) => {
    event.preventDefault();
    if (busy.startTrip) return;

    const session = AdminStore.get().session;
    if (!session) return;
    const city = String(els.tripStartCity?.value ?? '').trim();
    const closeRaw = String(els.tripStartClose?.value ?? '').trim();
    const eta = String(els.tripStartArrival?.value ?? '').trim();
    const timezone = String(els.tripStartTimezone?.value ?? '').trim() || getDisplayTimezone();
    const mode = document.querySelector('input[name="trip-start-products"]:checked')?.value === 'KEEP'
      ? 'KEEP'
      : 'FRESH';

    if (city.length < 1 || city.length > 80) {
      AdminUI.showToast('Lokasi trip baru wajib diisi, maksimal 80 karakter.', 'error');
      els.tripStartCity?.focus();
      return;
    }
    if (AdminApi.supportsTripTimezone() && !isValidTimezone(timezone)) {
      AdminUI.showToast('Zona waktu trip tidak dikenal. Pilih zona dari daftar.', 'error');
      els.tripStartTimezone?.focus();
      return;
    }
    const closeIso = closeRaw ? fromZonedDateTimeInput(closeRaw, timezone) : null;
    if (closeRaw && !closeIso) {
      AdminUI.showToast('Tanggal tutup PO tidak valid di zona waktu trip.', 'error');
      els.tripStartClose?.focus();
      return;
    }
    if (eta.length > 120) {
      AdminUI.showToast('Estimasi tiba maksimal 120 karakter.', 'error');
      els.tripStartArrival?.focus();
      return;
    }

    // This closes the trip that is currently taking orders: two clicks, like
    // deleting a product.
    if (els.tripStartSubmit?.dataset.armed !== '1') {
      armStartTrip();
      return;
    }
    els.tripStartSubmit.dataset.armed = '';

    busy.startTrip = true;
    AdminUI.setStartTripBusy(true);

    try {
      const started = await AdminApi.startTrip({
        city,
        close_date: closeIso,
        arrival_estimate: eta || null,
        product_mode: mode,
        timezone,
      });
      if (AdminStore.get().session !== session) return;

      // A new trip is the newest row: show page 1 with no search so the admin
      // sees it, and put the Produk tab back on the active catalogue.
      AdminStore.set({
        productsView: 'active',
        productsPage: 1,
        productsQuery: { search: '', category: 'ALL', availability: 'ALL', sort: 'NEWEST' },
        tripsQuery: { search: '', includeArchived: false, page: 1 },
      });
      await refreshTrips();
      // FRESH archived the old catalogue; KEEP restocked it. Either way the
      // Produk tab is one trip out of date until this read lands.
      await refreshProductQuotas();
      const mirror = await AdminApi.fetchTrip().catch(() => null);
      if (AdminStore.get().session !== session) return;
      const tripZone = started?.timezone || timezone || mirror?.admin_timezone;
      const nextTrip = mirror ? { ...mirror, timezone: tripZone } : null;
      setDisplayTimezone(tripZone);
      AdminStore.set({
        trip: nextTrip,
        settingsLoaded: Boolean(nextTrip),
        ordersQuery: { ...AdminStore.get().ordersQuery, trip: 'ALL', page: 1 },
      });
      if (nextTrip) AdminUI.fillTripForm(nextTrip);
      els.tripStartForm?.reset();
      AdminUI.renderStartTripTimezoneOptions(tripZone);
      // form.reset() restores the markup default (FRESH); re-apply the
      // capability so an older database lands back on KEEP.
      AdminUI.setProductCatalogAvailable(AdminApi.supportsProductCatalog(), AdminApi.productCatalogMissing());
      AdminUI.renderStartTripArchiveCount(AdminStore.get().productsActiveTotal);
      AdminUI.renderOrderQuery(AdminStore.get().ordersQuery);
      const archived = Math.max(0, Math.trunc(Number(started?.archived) || 0));
      const restocked = Math.max(0, Math.trunc(Number(started?.restocked) || 0));
      const outcome = started?.product_mode === 'KEEP'
        ? `${restocked} produk diisi ulang ke kuota per trip`
        : `${archived} produk diarsipkan`;
      AdminUI.showToast(
        `Trip ${started?.city ?? city} dibuka. ${outcome}; pesanan lama tetap di trip sebelumnya.`,
        'success'
      );
      await loadOrders({ quiet: true });
    } catch (error) {
      console.error('[Admin] startTrip failed', error);
      AdminUI.showToast(mapDbError(error), 'error');
    } finally {
      busy.startTrip = false;
      AdminUI.setStartTripBusy(false);
    }
  };

  /* ------------------------------------------------------- product archive */
  const handleProductsView = (view) => {
    if (AdminStore.get().editingId) cancelEditProduct();
    AdminStore.set({ productsView: AdminUI.setProductsView(view), productsPage: 1 });
    loadProducts();
  };

  const openCopy = async ({ tripId = '', productId = '' } = {}) => {
    if (!AdminApi.supportsProductCatalog()) {
      AdminUI.showToast('Migrasi 0.21.0 belum dijalankan, jadi salin produk belum aktif.', 'error');
      return;
    }
    const session = AdminStore.get().session;
    if (!session) return;
    try {
      const options = await AdminApi.fetchTrips({ limit: AdminApi.TRIP_OPTION_LIMIT, includeArchived: true });
      if (AdminStore.get().session !== session) return;
      let trips = options.rows;
      if (tripId && !trips.some((trip) => trip.id === tripId)) {
        const extra = await AdminApi.fetchTripsByIds([tripId]);
        trips = [...extra, ...trips];
      }
      // The active trip is the destination; a product row from it still opens
      // the dialog, but the source falls back to the newest non-active trip.
      const source = tripId && trips.some((trip) => trip.id === tripId && !trip.is_active)
        ? tripId
        : (trips.find((trip) => !trip.is_active)?.id ?? '');
      const products = source ? await AdminApi.fetchProductsByTrip(source) : [];
      if (AdminStore.get().session !== session) return;
      AdminUI.openCopyDialog({ trips, products, tripId: source, productId, hasUnattributed: false });
    } catch (error) {
      console.error('[Admin] open copy failed', error);
      AdminUI.showToast(`Gagal memuat trip sumber: ${mapDbError(error)}`, 'error');
    }
  };

  const handleCopyTripChange = async () => {
    const session = AdminStore.get().session;
    if (!session) return;
    const source = String(AdminUI.els.copyTrip?.value ?? '');
    AdminUI.showCopyError('');
    try {
      const products = source ? await AdminApi.fetchProductsByTrip(source) : [];
      if (AdminStore.get().session !== session) return;
      AdminUI.renderCopyProducts(products, source);
    } catch (error) {
      console.error('[Admin] copy source products failed', error);
      AdminUI.showCopyError(mapDbError(error));
      AdminUI.renderCopyProducts([], source);
    }
  };

  const queueCopyTripSearch = debounce(async (term) => {
    const session = AdminStore.get().session;
    if (!session) return;
    try {
      const { rows } = await AdminApi.fetchTrips({
        search: String(term ?? '').trim(),
        limit: AdminApi.TRIP_OPTION_LIMIT,
        includeArchived: true,
      });
      if (AdminStore.get().session !== session) return;
      const previous = AdminUI.els.copyTrip?.value ?? '';
      const selected = AdminUI.renderCopyTrips(rows, { selected: previous, hasUnattributed: false });
      if (selected !== previous) await handleCopyTripChange();
    } catch (error) {
      if (AdminStore.get().session !== session) return;
      if (!AdminApi.isMissingSchema(error)) AdminUI.showCopyError(mapDbError(error));
    }
  }, 300);

  const handleCopySubmit = async (event) => {
    event.preventDefault();
    if (busy.copy) return;

    const session = AdminStore.get().session;
    if (!session) return;

    const values = AdminUI.copyValues();
    if (values.items.length === 0) {
      AdminUI.showCopyError('Pilih minimal satu produk untuk disalin.');
      return;
    }

    const items = [];
    for (const item of values.items) {
      const raw = String(item.quota ?? '').trim();
      const quota = Number(raw);
      if (!raw || !Number.isFinite(quota) || quota < 0 || quota > 1000000) {
        AdminUI.showCopyError('Kuota setiap produk harus bilangan bulat 0-1000000.');
        return;
      }
      items.push({ product_id: item.product_id, quota: Math.trunc(quota) });
    }

    busy.copy = true;
    AdminUI.showCopyError('');
    AdminUI.setCopyBusy(true);

    try {
      const result = await AdminApi.copyProducts(values.sourceTripId, items);
      if (AdminStore.get().session !== session) return;
      const copied = Math.max(0, Math.trunc(Number(result?.copied) || 0));
      AdminUI.closeCopyDialog();
      AdminStore.set({ productsView: 'active', productsPage: 1 });
      AdminUI.setProductsView('active');
      await refreshProductQuotas();
      AdminUI.showToast(`${copied} produk disalin ke trip aktif.`, 'success');
    } catch (error) {
      console.error('[Admin] copy products failed', error);
      const code = String(error?.code ?? '');
      AdminUI.showCopyError(
        code === 'P0002'
          ? 'Produk sumber sudah tidak ada. Muat ulang halaman lalu coba lagi.'
          : code === 'P0005'
            ? 'Belum ada trip aktif. Mulai trip dulu sebelum menyalin produk.'
            : mapDbError(error)
      );
    } finally {
      busy.copy = false;
      AdminUI.setCopyBusy(false);
      AdminUI.syncCopySubmit();
    }
  };

  /* -------------------------------------------------------------- products */
  const readProductForm = () => {
    const name = String(els.productName.value ?? '').trim();
    const description = String(els.productDescription.value ?? '').trim();
    const category = String(els.productCategory.value ?? '');
    const store = String(els.productStore.value ?? '').trim();
    const imageUrl = String(els.productImage.value ?? '').trim();
    const priceRaw = String(els.productPrice.value ?? '').trim();
    const feeRaw = String(els.productFee.value ?? '').trim();
    const quotaRaw = String(els.productQuota.value ?? '').trim();
    const price = Number(priceRaw);
    const fee = Number(feeRaw);
    const quota = Number(quotaRaw);

    if (name.length < 1 || name.length > 120) {
      return { ok: false, message: 'Nama produk wajib diisi, maksimal 120 karakter.', focus: els.productName };
    }
    if (description.length > 500) {
      return { ok: false, message: 'Deskripsi maksimal 500 karakter.', focus: els.productDescription };
    }
    // The admin can add categories in the Kategori tab, so validate against the
    // live list, not the built-in fallback.
    if (!AdminUI.categoryList().some((item) => item.value === category)) {
      return { ok: false, message: 'Pilih kategori produk.', focus: els.productCategory };
    }
    if (!priceRaw || !Number.isFinite(price) || price < 0) {
      return { ok: false, message: 'Harga barang wajib diisi, angka ≥ 0.', focus: els.productPrice };
    }
    if (!feeRaw || !Number.isFinite(fee) || fee < 0) {
      return { ok: false, message: 'Jastip fee wajib diisi, angka ≥ 0.', focus: els.productFee };
    }
    if (!quotaRaw || !Number.isFinite(quota) || quota < 0) {
      return { ok: false, message: 'Kuota per trip wajib diisi, angka ≥ 0.', focus: els.productQuota };
    }
    if (imageUrl && !safeImageUrl(imageUrl)) {
      return { ok: false, message: 'URL gambar harus diawali http:// atau https://.', focus: els.productImage };
    }

    return {
      ok: true,
      row: {
        name,
        description: description || null,
        category,
        store_location: store || null,
        price: Math.trunc(price),
        jastip_fee: Math.trunc(fee),
        quota_per_trip: Math.trunc(quota),
        image_url: imageUrl || null,
      },
    };
  };

  const handleProductSubmit = async (event) => {
    event.preventDefault();
    if (busy.product) return;

    const values = readProductForm();
    if (!values.ok) {
      AdminUI.showProductError(values.message);
      values.focus?.focus();
      return;
    }

    const editingId = String(els.productId.value ?? '');
    const previous = editingId
      ? AdminStore.get().products.find((item) => item.id === editingId) ?? null
      : null;
    if (editingId && !previous) {
      // Without the row on screen there is no remainder to adjust from, and
      // guessing one would silently restock or empty the product.
      AdminUI.showProductError('Produk ini tidak ada di daftar. Muat ulang halaman lalu coba lagi.');
      refreshProductQuotas();
      return;
    }

    busy.product = true;
    AdminUI.showProductError('');
    AdminUI.setProductBusy(true);

    try {
      let saved;
      if (editingId) {
        // The allowance is what the admin edits; the remainder follows the
        // difference, so an unrelated edit changes neither number.
        saved = await AdminApi.updateProduct(
          editingId,
          {
            ...values.row,
            quota_available: quotaAvailableForCapacity(
              previous.quota_available,
              previous.quota_per_trip,
              values.row.quota_per_trip
            ),
          },
          Number(previous.quota_per_trip)
        );
      } else {
        saved = await AdminApi.createProduct({
          ...values.row,
          quota_available: values.row.quota_per_trip,
        });
      }

      AdminStore.set({ editingId: null, ...(editingId ? {} : { productsPage: 1 }) });
      AdminUI.renderProductForm(null);
      AdminUI.showToast(editingId ? 'Produk diperbarui.' : 'Produk ditambahkan.', 'success');
      await loadProducts();
      els.productName.focus();
    } catch (error) {
      console.error('[Admin] save product failed', error);
      // The allowance moved under us, so the remainder we computed is stale.
      if (error?.code === 'KUOTA_BERUBAH') await refreshProductQuotas();
      AdminUI.showProductError(mapDbError(error));
    } finally {
      busy.product = false;
      AdminUI.setProductBusy(false);
    }
  };

  const startEditProduct = (productId) => {
    const product = AdminStore.get().products.find((item) => item.id === productId);
    if (!product) {
      AdminUI.showToast('Produk tidak ditemukan. Muat ulang halaman.', 'error');
      return;
    }
    AdminStore.set({ editingId: product.id });
    AdminUI.renderProductForm(product);
    AdminUI.selectTab('produk');
    els.productForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.setTimeout(() => els.productName.focus(), 220);
  };

  const cancelEditProduct = () => {
    AdminStore.set({ editingId: null });
    AdminUI.renderProductForm(null);
  };

  /* Two-step inline confirmation: a blocking window.confirm() cannot be styled,
     is easy to dismiss by accident, and freezes the page on mobile. */
  const resetDeleteButton = (button) => {
    delete button.dataset.armed;
    button.textContent = 'Hapus';
    button.classList.remove('!border-rose-600', '!bg-rose-600', '!text-white');
    button.setAttribute('aria-label', 'Hapus produk');
  };

  const armDeleteButton = (button) => {
    button.dataset.armed = '1';
    button.textContent = 'Yakin?';
    button.classList.add('!border-rose-600', '!bg-rose-600', '!text-white');
    button.setAttribute('aria-label', 'Klik lagi untuk menghapus permanen');
    window.setTimeout(() => {
      if (button.isConnected && button.dataset.armed === '1') resetDeleteButton(button);
    }, 4000);
  };

  const deleteProduct = async (productId, button) => {
    if (button?.disabled) return;
    if (button) {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
    }

    try {
      await AdminApi.deleteProduct(productId);
      AdminStore.set({
        editingId: AdminStore.get().editingId === productId ? null : AdminStore.get().editingId,
      });
      if (AdminUI.editingId() === productId) AdminUI.renderProductForm(null);
      AdminUI.showToast('Produk dihapus.', 'info');
      await loadProducts();
    } catch (error) {
      console.error('[Admin] deleteProduct failed', error);
      AdminUI.showToast(mapDbError(error), 'error');
      if (button?.isConnected) {
        resetDeleteButton(button);
        button.disabled = false;
        button.removeAttribute('aria-busy');
      }
    }
  };

  const restoreProduct = async (productId, button) => {
    if (button?.disabled) return;
    if (button) {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
    }

    try {
      const product = await AdminApi.restoreProduct(productId);
      if (!product) throw new Error('Produk tidak ditemukan.');
      AdminUI.showToast('Produk dipulihkan ke katalog aktif.', 'success');
      await loadProducts();
    } catch (error) {
      console.error('[Admin] restoreProduct failed', error);
      AdminUI.showToast(mapDbError(error), 'error');
      if (button?.isConnected) {
        button.disabled = false;
        button.removeAttribute('aria-busy');
      }
    }
  };

  /* ---------------------------------------------------------------- orders */
  /* Quota is compensated inside the RPC; re-read it so the product tab stops
     showing the pre-cancel numbers. Failures are non-fatal. */
  let productsRequestId = 0;
  const loadProducts = async () => {
    const session = AdminStore.get().session;
    if (!session) return;
    const view = AdminStore.get().productsView;
    const page = Math.max(1, AdminStore.get().productsPage);
    const query = AdminStore.get().productsQuery;
    const requestId = ++productsRequestId;
    const offset = (page - 1) * AdminApi.PRODUCT_PAGE_SIZE;
    try {
      const [products, counts] = await Promise.all([
        AdminApi.fetchProducts({
          archived: view === 'archived',
          limit: AdminApi.PRODUCT_PAGE_SIZE,
          offset,
          search: query.search,
          category: query.category,
          availability: query.availability,
          sort: query.sort,
        }),
        AdminApi.countProducts(),
      ]);
      if (requestId !== productsRequestId || AdminStore.get().session !== session) return;
      // A page can fall off the end after a delete or a filter change.
      if (products.rows.length === 0 && page > 1) {
        const last = Math.max(1, Math.ceil(products.total / AdminApi.PRODUCT_PAGE_SIZE));
        if (last !== page) {
          AdminStore.set({ productsPage: last });
          return loadProducts();
        }
      }
      const productTrips = products.rows.length
        ? await AdminApi.fetchTripsByIds(products.rows.map((product) => product.trip_id)).catch(() => [])
        : [];
      if (requestId !== productsRequestId || AdminStore.get().session !== session) return;
      AdminStore.set({
        products: products.rows,
        productsTotal: products.total,
        productsActiveTotal: counts.active,
        productsArchivedTotal: counts.archived,
        productTrips,
      });
      AdminUI.setProductCatalogAvailable(AdminApi.supportsProductCatalog(), AdminApi.productCatalogMissing());
      AdminUI.renderStartTripArchiveCount(counts.active);
    } catch (error) {
      if (AdminStore.get().session !== session) return;
      console.error('[Admin] product page failed', error);
      AdminUI.showToast(`Produk gagal dimuat: ${mapDbError(error)}`, 'error');
    }
  };

  const goToProductsPage = (delta) => {
    const { productsPage, productsTotal } = AdminStore.get();
    const pages = Math.max(1, Math.ceil(productsTotal / AdminApi.PRODUCT_PAGE_SIZE));
    const page = Math.min(Math.max(1, productsPage + delta), pages);
    if (page === productsPage) return;
    if (AdminStore.get().editingId) cancelEditProduct();
    AdminStore.set({ productsPage: page });
    loadProducts();
  };

  const refreshProductQuotas = () => loadProducts();

  /** Reads the Produk controls, mirrors them back and re-reads page 1. */
  const applyProductFilters = () => {
    const search = String(els.productsSearch?.value ?? '').trim();
    const category = String(els.productsCategory?.value || 'ALL');
    const availability = String(els.productsAvailability?.value || 'ALL');
    const sort = AdminApi.normalizeProductSort(els.productsSort?.value);
    AdminUI.renderProductQuery({ search, category, availability, sort });
    if (AdminStore.get().editingId) cancelEditProduct();
    AdminStore.set({
      productsQuery: { search, category, availability, sort },
      productsPage: 1,
    });
    loadProducts();
  };

  const queueProductSearch = debounce(applyProductFilters, 300);

  /** @returns {Promise<boolean>} true when the database accepted the change. */
  const applyStatus = async (orderId, status, control, tracking = null) => {
    if (!orderId || !status) return false;

    // Dikirim without a resi is the one transition the database refuses, so ask
    // before writing instead of letting the RPC answer with an error.
    if (status === 'SHIPPED' && !tracking) {
      const order = AdminStore.get().orders.find((item) => item.id === orderId);
      if (!AdminApi.supportsTracking()) {
        AdminUI.showToast('Fitur resi belum tersedia. Jalankan migration 0.15.0 dulu.', 'error');
        return false;
      }
      trackingRequest.orderId = orderId;
      trackingRequest.control = control ?? null;
      AdminUI.openTrackingDialog(order);
      return false;
    }

    if (control) control.disabled = true;

    const session = AdminStore.get().session;
    if (!session) {
      if (control) control.disabled = false;
      return false;
    }
    const order = AdminStore.get().orders.find((item) => item.id === orderId);
    const previous = order?.status ?? '';
    const scheme = order?.payment_scheme === 'FULL' ? 'FULL' : 'DP';
    const releasesStock = previous !== 'CANCELLED' && status === 'CANCELLED';

    try {
      const result = await AdminApi.setOrderStatus(orderId, status, tracking ?? {});
      if (AdminStore.get().session !== session) return false;
      const nextStatusValue = result?.status ?? status;
      const local = applyStatusLocally(orderId, nextStatusValue);
      if (result?.tracking_number || result?.tracking_url) applyTrackingLocally(orderId, result);
      // The removed row was the last one on this filtered page. Fetch the page
      // again so the next matching order fills it instead of leaving a summary
      // that promises rows the table no longer has.
      if (local.removed && local.remaining === 0 && local.total > 0) {
        loadOrders({ quiet: true });
      }

      if (result?.changed === false) {
        AdminUI.showToast('Status pesanan sudah sama, tidak ada yang berubah.', 'info');
      } else if (previous === 'SHIPPED' && nextStatusValue === 'SHIPPED') {
        AdminUI.showToast('Data resi diperbarui.', 'success');
      } else {
        const note = releasesStock ? ' Stok sudah dikembalikan.' : '';
        AdminUI.showToast(`Status diubah ke "${statusLabel(nextStatusValue, scheme)}".${note}`, 'success');
      }

      if (previous === 'CANCELLED' || nextStatusValue === 'CANCELLED') refreshProductQuotas();
      return true;
    } catch (error) {
      console.error('[Admin] setOrderStatus failed', error);
      AdminUI.showToast(mapDbError(error), 'error');
      if (control) control.disabled = false;
      return false;
    }
  };

  const handleOrdersRefresh = async () => {
    if (busy.orders) return;
    AdminUI.showOrdersError('');

    // Cancelling an order moves stock, so a refresh has to bring the product
    // list along; otherwise the quota column keeps showing pre-cancel numbers.
    await refreshProductQuotas();

    const ok = await loadOrders({ quiet: true });
    if (ok) AdminUI.showToast('Pesanan dan stok dimuat ulang.', 'success');
  };

  /* --------------------------------------------------------------- events */
  /* ------------------------------------------------- templates + catalogue */
  const saveTemplates = async () => {
    if (!AdminApi.supportsTemplates()) return;
    if (!AdminStore.get().templatesLoaded) {
      AdminUI.showTemplatesError(
        'Template tersimpan belum berhasil dimuat. Muat ulang halaman sebelum menyimpan.'
      );
      return;
    }
    const areas = Array.from(els.templatesList?.querySelectorAll('[data-template]') ?? []);
    const overrides = {};

    for (const area of areas) {
      const body = String(area.value ?? '').trim();
      const template = findMessageTemplate(area.dataset.template);
      if (body.length > MESSAGE_TEMPLATE_MAX) {
        AdminUI.showTemplatesError(`Template "${template?.label ?? ''}" maksimal ${MESSAGE_TEMPLATE_MAX} karakter.`);
        return;
      }
      // The renderer leaves an unknown {{token}} in the message as typed, so it
      // would reach the customer. Refuse the save instead.
      const unknown = unknownMessageTokens(body);
      if (unknown.length > 0) {
        AdminUI.showTemplatesError(
          `Template "${template?.label ?? ''}" memakai placeholder yang tidak dikenal: ${unknown.map((token) => `{{${token}}}`).join(', ')}.`
        );
        area.focus();
        return;
      }
      // Blank means "use the default", so it is stored as no override at all.
      if (body) overrides[area.dataset.template] = body;
    }

    AdminUI.showTemplatesError('');
    if (els.templatesSave) els.templatesSave.disabled = true;
    if (els.templatesSaveLabel) els.templatesSaveLabel.textContent = 'Menyimpan…';

    try {
      await AdminApi.saveMessageTemplates(overrides);
      AdminStore.set({ messageTemplates: overrides, templatesLoaded: true });
      AdminUI.showToast('Template pesan disimpan.', 'success');
    } catch (error) {
      console.error('[Admin] saveMessageTemplates failed', error);
      AdminUI.showTemplatesError(mapDbError(error));
    } finally {
      if (els.templatesSave) els.templatesSave.disabled = false;
      if (els.templatesSaveLabel) els.templatesSaveLabel.textContent = 'Simpan template';
    }
  };

  /* ------------------------------------------------------------ bank accounts */
  const refreshBanks = async () => {
    if (!AdminApi.supportsBanks()) return;
    const session = AdminStore.get().session;
    if (!session) return;
    try {
      const rows = await AdminApi.fetchBankAccounts();
      if (AdminStore.get().session !== session) return;
      AdminStore.set({ bankAccounts: rows });
      AdminUI.setBankHolderAvailable(AdminApi.supportsBankHolder());
      AdminUI.renderBankList(rows);
    } catch (error) {
      if (AdminStore.get().session !== session) return;
      console.error('[Admin] fetchBankAccounts failed', error);
      AdminUI.showBankError(mapDbError(error));
    }
  };

  const readBankForm = () => {
    const name = String(els.bankName?.value ?? '').trim();
    const holder = String(els.bankHolder?.value ?? '').trim();
    const number = String(els.bankNumber?.value ?? '').trim();
    const holderRequired = AdminApi.supportsBankHolder();
    if (name.length < 1 || name.length > 60) {
      return { ok: false, message: 'Nama bank harus 1-60 karakter.', focus: els.bankName };
    }
    if (holderRequired && (holder.length < 1 || holder.length > 80)) {
      return { ok: false, message: 'Nama nasabah harus 1-80 karakter.', focus: els.bankHolder };
    }
    if (number.length < 4 || number.length > 40) {
      return { ok: false, message: 'Nomor rekening harus 4-40 karakter.', focus: els.bankNumber };
    }
    return {
      ok: true,
      patch: {
        bank_name: name,
        account_number: number,
        ...(holderRequired ? { account_holder_name: holder } : {}),
      },
    };
  };

  const handleBankSubmit = async (event) => {
    event.preventDefault();
    if (!AdminApi.supportsBanks() || busy.bank) return;

    const values = readBankForm();
    if (!values.ok) {
      AdminUI.showBankError(values.message);
      values.focus?.focus();
      return;
    }

    const id = String(els.bankId?.value ?? '').trim();
    if (!id && AdminStore.get().bankAccounts.length >= BANK_ACCOUNT_LIMIT) {
      AdminUI.showBankError(`Maksimal ${BANK_ACCOUNT_LIMIT} rekening bank. Hapus salah satu dulu.`);
      return;
    }
    busy.bank = true;
    AdminUI.setBankBusy(true);
    AdminUI.showBankError('');

    try {
      if (id) await AdminApi.updateBankAccount(id, values.patch);
      else await AdminApi.createBankAccount(values.patch);
      AdminStore.set({ editingBankId: null });
      AdminUI.renderBankForm(null);
      await refreshBanks();
      AdminUI.showToast(id ? 'Rekening bank diperbarui.' : 'Rekening bank ditambahkan.', 'success');
    } catch (error) {
      console.error('[Admin] save bank failed', error);
      AdminUI.showBankError(mapDbError(error));
    } finally {
      busy.bank = false;
      AdminUI.setBankBusy(false);
    }
  };

  const startEditBank = (bankId) => {
    const bank = AdminStore.get().bankAccounts.find((item) => item.id === bankId);
    if (!bank) {
      AdminUI.showToast('Rekening bank tidak ditemukan. Muat ulang halaman.', 'error');
      return;
    }
    AdminStore.set({ editingBankId: bank.id });
    AdminUI.renderBankForm(bank);
    AdminUI.selectTab('bank');
    els.bankForm?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.setTimeout(() => els.bankName?.focus(), 220);
  };

  const cancelEditBank = () => {
    AdminStore.set({ editingBankId: null });
    AdminUI.renderBankForm(null);
  };

  const resetBankDeleteButton = (button) => {
    delete button.dataset.armed;
    button.textContent = 'Hapus';
    button.classList.remove('!border-rose-600', '!bg-rose-600', '!text-white');
    button.setAttribute('aria-label', 'Hapus rekening bank');
  };

  const armBankDeleteButton = (button) => {
    button.dataset.armed = '1';
    button.textContent = 'Yakin?';
    button.classList.add('!border-rose-600', '!bg-rose-600', '!text-white');
    button.setAttribute('aria-label', 'Klik lagi untuk menghapus rekening bank');
    window.setTimeout(() => {
      if (button.isConnected && button.dataset.armed === '1') resetBankDeleteButton(button);
    }, 4000);
  };

  const deleteBank = async (bankId, button) => {
    const bank = AdminStore.get().bankAccounts.find((item) => item.id === bankId);
    if (Number(bank?.selected_rank) > 0) {
      AdminUI.showBankError('Rekening ini sedang ditampilkan. Matikan dulu sebelum menghapusnya.');
      return;
    }
    if (button?.disabled) return;
    if (button) {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
    }
    try {
      await AdminApi.deleteBankAccount(bankId);
      if (AdminStore.get().editingBankId === bankId) {
        AdminStore.set({ editingBankId: null });
        AdminUI.renderBankForm(null);
      }
      await refreshBanks();
      AdminUI.showToast('Rekening bank dihapus.', 'success');
    } catch (error) {
      console.error('[Admin] deleteBankAccount failed', error);
      AdminUI.showBankError(mapDbError(error));
      if (button) {
        button.disabled = false;
        resetBankDeleteButton(button);
      }
    }
  };

  const handleBankSelection = async (checkbox) => {
    const bankId = checkbox.closest('[data-bank-id]')?.dataset.bankId;
    if (!bankId || !AdminApi.supportsBanks()) return;

    const selected = AdminStore.get().bankAccounts
      .filter((bank) => Number(bank.selected_rank) > 0)
      .sort((left, right) => Number(left.selected_rank) - Number(right.selected_rank))
      .map((bank) => bank.id);
    let ids = selected.filter((id) => id !== bankId);
    if (checkbox.checked) ids = [...ids, bankId];

    if (ids.length > 2) {
      checkbox.checked = false;
      AdminUI.showBankError('Maksimal 2 rekening bank yang bisa ditampilkan. Matikan salah satu dulu.');
      return;
    }

    // One request at a time: two quick ticks would each send the old selection
    // plus their own id, and the slower answer would overwrite the other.
    const setBoxesDisabled = (disabled) => {
      els.banksBody?.querySelectorAll('[data-bank-select]').forEach((node) => {
        node.disabled = disabled;
      });
    };
    const session = AdminStore.get().session;
    if (!session) return;
    setBoxesDisabled(true);
    try {
      const rows = await AdminApi.saveBankSelection(ids);
      if (AdminStore.get().session !== session) return;
      AdminStore.set({ bankAccounts: rows });
      AdminUI.renderBankList(rows);
      AdminUI.showBankError('');
      AdminUI.showToast(ids.length ? 'Pilihan rekening bank disimpan.' : 'Tidak ada rekening yang ditampilkan.', 'success');
    } catch (error) {
      if (AdminStore.get().session !== session) return;
      console.error('[Admin] saveBankSelection failed', error);
      checkbox.checked = !checkbox.checked;
      AdminUI.showBankError(mapDbError(error));
    } finally {
      setBoxesDisabled(!AdminApi.supportsBanks());
    }
  };

  /* ------------------------------------------------------ payment channels */
  const refreshChannels = async () => {
    const session = AdminStore.get().session;
    if (!session) return;
    try {
      const rows = await AdminApi.fetchPaymentChannels();
      if (AdminStore.get().session !== session) return;
      AdminStore.set({ paymentChannels: rows });
      AdminUI.setChannelAvailable(true);
      AdminUI.renderChannelList(rows, AdminStore.get().trip?.default_payment_channel ?? null);
    } catch (error) {
      if (AdminStore.get().session !== session) return;
      console.error('[Admin] fetchPaymentChannels failed', error);
      AdminUI.setChannelAvailable(false);
    }
  };

  const readChannelForm = () => {
    const kind = normalizePaymentChannelKind(els.channelKind?.value);
    const provider = String(els.channelProvider?.value ?? '').replace(/\s+/g, ' ').trim();
    const label = String(els.channelLabel?.value ?? '').replace(/\s+/g, ' ').trim();
    const number = String(els.channelNumber?.value ?? '').replace(/\s+/g, ' ').trim();
    const holder = String(els.channelHolder?.value ?? '').replace(/\s+/g, ' ').trim();
    const instructions = String(els.channelInstructions?.value ?? '').trim();
    const sortRaw = String(els.channelSort?.value ?? '').trim();
    const sortOrder = sortRaw === '' ? 0 : Number(sortRaw);
    const qris = kind === PAYMENT_CHANNEL_KINDS.QRIS;
    const qrUrl = qris ? String(els.channelQrUrl?.value ?? '').trim() : '';
    const qrPath = qris ? String(els.channelQrPath?.value ?? '').trim() : '';

    if (!kind) {
      return { ok: false, message: 'Pilih jenis metode pembayaran.', focus: els.channelKind };
    }
    if (provider.length < 1 || provider.length > 60) {
      return { ok: false, message: 'Nama penyedia harus 1-60 karakter.', focus: els.channelProvider };
    }
    if (label.length < 1 || label.length > 80) {
      return { ok: false, message: 'Label metode harus 1-80 karakter.', focus: els.channelLabel };
    }
    if (qris) {
      if (!safeImageUrl(qrUrl)) {
        return { ok: false, message: 'QRIS wajib punya gambar https://. Unggah file atau tempel URL.', focus: els.channelQrUrl };
      }
    } else {
      if (number.length < 4 || number.length > 40) {
        return { ok: false, message: 'Nomor rekening/tujuan harus 4-40 karakter.', focus: els.channelNumber };
      }
      if (holder.length < 1 || holder.length > 80) {
        return { ok: false, message: 'Nama pemilik harus 1-80 karakter.', focus: els.channelHolder };
      }
    }
    if (instructions.length > 500) {
      return { ok: false, message: 'Instruksi maksimal 500 karakter.', focus: els.channelInstructions };
    }
    if (!Number.isFinite(sortOrder) || sortOrder < 0 || sortOrder > 9999) {
      return { ok: false, message: 'Urutan harus 0-9999.', focus: els.channelSort };
    }

    return {
      ok: true,
      patch: {
        ...(String(els.channelId?.value ?? '').trim() ? { id: String(els.channelId.value).trim() } : {}),
        kind,
        provider,
        label,
        account_number: qris ? null : number,
        account_holder_name: qris ? null : holder,
        qr_object_path: qris ? (qrPath || null) : null,
        qr_image_url: qris ? qrUrl : null,
        instructions: instructions || null,
        is_active: Boolean(els.channelActive?.checked),
        sort_order: Math.trunc(sortOrder),
      },
    };
  };

  const handleChannelSubmit = async (event) => {
    event.preventDefault();
    if (busy.channel) return;

    const values = readChannelForm();
    if (!values.ok) {
      AdminUI.showChannelError(values.message);
      values.focus?.focus();
      return;
    }

    const id = String(els.channelId?.value ?? '').trim();
    if (!id && AdminStore.get().paymentChannels.length >= PAYMENT_CHANNEL_LIMIT) {
      AdminUI.showChannelError(`Maksimal ${PAYMENT_CHANNEL_LIMIT} metode pembayaran. Hapus salah satu dulu.`);
      return;
    }
    const previous = id
      ? AdminStore.get().paymentChannels.find((item) => String(item.id) === id)
      : null;

    busy.channel = true;
    AdminUI.setChannelBusy(true);
    AdminUI.showChannelError('');

    try {
      await AdminApi.savePaymentChannel(values.patch);
      if (previous?.qr_object_path && previous.qr_object_path !== values.patch.qr_object_path) {
        await AdminApi.removePaymentAsset(previous.qr_object_path);
      }
      AdminUI.renderChannelForm(null);
      await refreshChannels();
      AdminUI.showToast(id ? 'Metode pembayaran diperbarui.' : 'Metode pembayaran ditambahkan.', 'success');
    } catch (error) {
      console.error('[Admin] savePaymentChannel failed', error);
      AdminUI.showChannelError(mapDbError(error));
    } finally {
      busy.channel = false;
      AdminUI.setChannelBusy(false);
    }
  };

  const startEditChannel = (channelId) => {
    const channel = AdminStore.get().paymentChannels.find((item) => String(item.id) === String(channelId));
    if (!channel) {
      AdminUI.showToast('Metode pembayaran tidak ditemukan. Muat ulang halaman.', 'error');
      return;
    }
    AdminUI.renderChannelForm(channel);
    AdminUI.selectTab('metode');
    els.channelForm?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.setTimeout(() => els.channelProvider?.focus(), 220);
  };

  const cancelEditChannel = () => AdminUI.renderChannelForm(null);

  const resetChannelDeleteButton = (button) => {
    delete button.dataset.armed;
    button.textContent = 'Hapus';
    button.classList.remove('!border-rose-600', '!bg-rose-600', '!text-white');
    button.setAttribute('aria-label', 'Hapus metode pembayaran');
  };

  const armChannelDeleteButton = (button) => {
    button.dataset.armed = '1';
    button.textContent = 'Yakin?';
    button.classList.add('!border-rose-600', '!bg-rose-600', '!text-white');
    button.setAttribute('aria-label', 'Klik lagi untuk menghapus metode pembayaran');
    window.setTimeout(() => {
      if (button.isConnected && button.dataset.armed === '1') resetChannelDeleteButton(button);
    }, 4000);
  };

  const deleteChannel = async (channelId, button) => {
    const channel = AdminStore.get().paymentChannels.find((item) => String(item.id) === String(channelId));
    if (channel?.is_active) {
      AdminUI.showChannelError('Nonaktifkan metode ini dulu sebelum menghapusnya.');
      return;
    }
    if (button?.disabled) return;
    if (button) {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
    }
    try {
      await AdminApi.deletePaymentChannel(channelId);
      if (channel?.qr_object_path) await AdminApi.removePaymentAsset(channel.qr_object_path);
      if (String(els.channelId?.value ?? '') === String(channelId)) AdminUI.renderChannelForm(null);
      await refreshChannels();
      AdminUI.showToast('Metode pembayaran dihapus.', 'success');
    } catch (error) {
      console.error('[Admin] deletePaymentChannel failed', error);
      AdminUI.showChannelError(mapDbError(error));
      if (button) {
        button.disabled = false;
        resetChannelDeleteButton(button);
      }
    }
  };

  const toggleChannel = async (channelId, button) => {
    if (button?.disabled) return;
    const channel = AdminStore.get().paymentChannels.find((item) => String(item.id) === String(channelId));
    if (!channel) return;
    if (button) {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
    }
    try {
      await AdminApi.setPaymentChannelActive(channelId, !channel.is_active);
      const trip = AdminStore.get().trip;
      if (channel.is_active && String(trip?.default_payment_channel ?? '') === String(channelId)) {
        AdminStore.set({ trip: { ...trip, default_payment_channel: null } });
      }
      await refreshChannels();
      AdminUI.showToast(channel.is_active ? 'Metode pembayaran dinonaktifkan.' : 'Metode pembayaran diaktifkan.', 'success');
    } catch (error) {
      console.error('[Admin] setPaymentChannelActive failed', error);
      AdminUI.showChannelError(mapDbError(error));
      if (button) button.disabled = false;
    }
  };

  const saveDefaultChannel = async (channelId) => {
    try {
      await AdminApi.setDefaultPaymentChannel(channelId || null);
      const trip = AdminStore.get().trip;
      if (trip) AdminStore.set({ trip: { ...trip, default_payment_channel: channelId || null } });
      AdminUI.renderChannelList(AdminStore.get().paymentChannels, channelId || null);
      AdminUI.showToast(channelId ? 'Metode pembayaran default disimpan.' : 'Default mengikuti urutan aktif.', 'success');
    } catch (error) {
      console.error('[Admin] setDefaultPaymentChannel failed', error);
      AdminUI.showChannelError(mapDbError(error));
    }
  };

  const handleChannelQrUpload = async (file) => {
    if (!file) return;
    AdminUI.showChannelError('');
    try {
      const uploaded = await AdminApi.uploadQrisImage(file);
      if (els.channelQrUrl) els.channelQrUrl.value = uploaded.url;
      if (els.channelQrPath) els.channelQrPath.value = uploaded.objectPath;
      if (els.channelQrPreview) {
        els.channelQrPreview.src = uploaded.url;
        els.channelQrPreview.classList.remove('hidden');
      }
      AdminUI.showToast('Gambar QRIS diunggah. Klik Simpan perubahan untuk menerapkan.', 'success');
    } catch (error) {
      console.error('[Admin] uploadQrisImage failed', error);
      AdminUI.showChannelError(mapDbError(error));
    }
  };

  const lookupLabel = (kind) => (kind === 'categories' ? 'Kategori' : 'Kurir');

  const refreshLookups = async () => {
    const session = AdminStore.get().session;
    if (!session) return;
    const [categories, couriers] = await Promise.allSettled([
      AdminApi.fetchLookupRows('categories'),
      AdminApi.fetchLookupRows('couriers'),
    ]);
    if (AdminStore.get().session !== session) return;
    const next = {
      categories: categories.status === 'fulfilled' ? categories.value : AdminStore.get().lookups.categories,
      couriers: couriers.status === 'fulfilled' ? couriers.value : AdminStore.get().lookups.couriers,
    };

    AdminStore.set({ lookups: next });
    AdminUI.renderLookupList('categories', next.categories);
    AdminUI.renderLookupList('couriers', next.couriers, {
      defaultCourier: AdminStore.get().trip?.default_courier,
    });
    AdminUI.renderCourierDefaultOptions();
    AdminUI.renderCategoryOptions();
    AdminUI.renderProductFilterOptions();
    AdminUI.renderCourierFilterOptions();
    // A rename cascades into orders.courier; the old filter value no longer
    // matches anything. Fall back to "Semua kurir" and reload instead of
    // leaving the table filtered by a label the menu no longer shows.
    const query = AdminStore.get().ordersQuery;
    const courier = String(els.ordersKurir?.value || ORDER_FILTER_ALL);
    if (courier !== query.courier) {
      const next = { ...query, courier, page: 1 };
      AdminStore.set({ ordersQuery: next });
      AdminUI.renderOrderQuery(next);
      loadOrders({ quiet: true });
    }
  };

  const lookupInput = (kind) => (kind === 'categories' ? els.categoryNew : els.courierNew);

  const addLookup = async (kind) => {
    const input = lookupInput(kind);
    const name = String(input?.value ?? '').trim();
    if (name.length < 1 || name.length > 40) {
      AdminUI.showLookupError(kind, `Nama ${lookupLabel(kind).toLowerCase()} harus 1-40 karakter.`);
      return;
    }
    if (kind === 'couriers' && AdminStore.get().lookups.couriers.length >= COURIER_LIMIT) {
      AdminUI.showLookupError(kind, `Maksimal ${COURIER_LIMIT} kurir. Hapus salah satu dulu.`);
      return;
    }

    AdminUI.showLookupError(kind, '');
    AdminUI.setLookupBusy(kind, true);
    try {
      await AdminApi.createLookupRow(kind, name);
      if (input) input.value = '';
      await refreshLookups();
      AdminUI.showToast(`${lookupLabel(kind)} "${name}" ditambahkan.`, 'success');
    } catch (error) {
      console.error('[Admin] createLookupRow failed', error);
      AdminUI.showLookupError(kind, error?.code === '23505'
        ? 'Nama itu sudah ada. Pakai nama lain.'
        : mapDbError(error));
    } finally {
      AdminUI.setLookupBusy(kind, false);
    }
  };

  const renameLookup = async (kind, row) => {
    const id = row?.dataset.lookupId ?? '';
    const name = String(row?.querySelector('[data-lookup-name]')?.value ?? '').trim();
    if (!id) return;
    if (name.length < 1 || name.length > 40) {
      AdminUI.showLookupError(kind, `Nama ${lookupLabel(kind).toLowerCase()} harus 1-40 karakter.`);
      return;
    }
    const previous = AdminStore.get().lookups[kind]
      .find((entry) => String(entry.id) === String(id))?.name ?? '';
    const wasDefault = kind === 'couriers'
      && Boolean(AdminStore.get().trip?.default_courier)
      && String(previous).trim() === String(AdminStore.get().trip?.default_courier).trim();

    AdminUI.showLookupError(kind, '');
    AdminUI.setLookupBusy(kind, true);
    try {
      // The foreign key is ON UPDATE CASCADE, so products, old orders and the
      // default-courier setting follow.
      await AdminApi.renameLookupRow(kind, id, name);
      if (wasDefault) {
        const trip = AdminStore.get().trip;
        AdminStore.set({ trip: { ...trip, default_courier: name } });
      }
      await refreshLookups();
      // A category rename cascades into products.category; the Produk tab and
      // an open edit form must not keep showing the old name.
      if (kind === 'categories') {
        await refreshProductQuotas();
        const editing = AdminStore.get().products.find(
          (product) => product.id === AdminStore.get().editingId
        );
        if (editing && AdminUI.editingId() === editing.id && els.productCategory) {
          els.productCategory.value = String(editing.category ?? '');
        }
      }
      AdminUI.showToast(`${lookupLabel(kind)} diubah menjadi "${name}".`, 'success');
    } catch (error) {
      console.error('[Admin] renameLookupRow failed', error);
      AdminUI.showLookupError(kind, error?.code === '23505'
        ? 'Nama itu sudah ada. Pakai nama lain.'
        : mapDbError(error));
    } finally {
      AdminUI.setLookupBusy(kind, false);
    }
  };

  const deleteLookup = async (kind, row, button) => {
    const id = row?.dataset.lookupId ?? '';
    if (!id) return;
    const entry = AdminStore.get().lookups[kind]
      .find((item) => String(item.id) === String(id));
    const entryName = String(entry?.name ?? '').trim();
    const isDefaultCourier = kind === 'couriers'
      && Boolean(AdminStore.get().trip?.default_courier)
      && entryName === String(AdminStore.get().trip?.default_courier).trim();
    if (isDefaultCourier) {
      AdminUI.showLookupError(
        kind,
        'Kurir ini adalah default checkout. Pilih kurir lain sebagai default sebelum menghapusnya.'
      );
      return;
    }
    if (button?.dataset.armed !== '1') {
      if (!button) return;
      button.dataset.armed = '1';
      button.textContent = 'Yakin?';
      window.setTimeout(() => {
        if (button.isConnected) {
          button.dataset.armed = '';
          button.textContent = 'Hapus';
        }
      }, 4000);
      return;
    }

    AdminUI.showLookupError(kind, '');
    AdminUI.setLookupBusy(kind, true);
    try {
      await AdminApi.deleteLookupRow(kind, id);
      await refreshLookups();
      AdminUI.showToast(`${lookupLabel(kind)} dihapus.`, 'success');
    } catch (error) {
      console.error('[Admin] deleteLookupRow failed', error);
      // Do not leave the button armed after a refused delete: the next click
      // would retry without the confirmation step.
      if (button?.isConnected) {
        delete button.dataset.armed;
        button.textContent = 'Hapus';
      }
      AdminUI.showLookupError(kind, error?.code === '23503'
        ? (kind === 'couriers'
          ? 'Kurir ini masih dipakai di pesanan atau menjadi default checkout. Pilih default lain dan ganti data yang memakainya.'
          : `${lookupLabel(kind)} ini masih dipakai. Ganti dulu data yang memakainya.`)
        : mapDbError(error));
    } finally {
      AdminUI.setLookupBusy(kind, false);
    }
  };

  /* ------------------------------------------------------- order messaging */
  const openMessage = (row) => {
    const picker = row?.querySelector('[data-message]');
    const templateId = String(picker?.value ?? '');
    if (!picker || !templateId) return;

    const orderId = row.dataset.id;
    const order = AdminStore.get().orders.find((item) => item.id === orderId);
    const digits = normalizePhoneId(order?.customer_wa);

    // A real anchor click keeps this inside the user gesture, so no popup blocker.
    if (order && digits) {
      const link = document.createElement('a');
      link.href = AdminUI.buildContactLink(order, digits, templateId);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.click();
    } else {
      AdminUI.showToast('Nomor WhatsApp pembeli tidak valid, pesan tidak dikirim.', 'error');
    }

    picker.value = '';
    AdminUI.syncMessageAction(row);
  };

  const submitTracking = async (event) => {
    event.preventDefault();
    if (!trackingRequest.orderId) return;

    const values = AdminUI.trackingValues();
    const resi = normalizeTrackingNumber(values.tracking_number);
    const url = String(values.tracking_url ?? '').trim();

    if (!resi && !url) {
      AdminUI.showTrackingError('Isi nomor resi atau link tracking dulu.');
      els.trackingNumber?.focus();
      return;
    }
    if (!isValidTrackingUrl(url)) {
      AdminUI.showTrackingError('Link tracking harus diawali http:// atau https://.');
      els.trackingUrl?.focus();
      return;
    }

    AdminUI.showTrackingError('');
    AdminUI.setTrackingBusy(true);

    const orderId = trackingRequest.orderId;
    const control = trackingRequest.control;
    const ok = await applyStatus(orderId, 'SHIPPED', control, {
      tracking_number: resi ?? '',
      tracking_url: url,
      allow_unpaid: values.allow_unpaid === true,
    });

    AdminUI.setTrackingBusy(false);
    if (ok) {
      AdminUI.closeTrackingDialog();
      trackingRequest.orderId = '';
      trackingRequest.control = null;
    }
  };

  const submitSettle = async (event) => {
    event.preventDefault();
    const orderId = settleRequest.orderId;
    if (!orderId) return;

    const session = AdminStore.get().session;
    if (!session) return;

    AdminUI.showSettleError('');
    AdminUI.setSettleBusy(true);
    try {
      const result = await AdminApi.settleOrder(orderId);
      if (AdminStore.get().session !== session) return;
      if (result?.changed === false) {
        AdminUI.showToast('Pesanan ini sudah lunas, tidak ada yang berubah.', 'info');
      } else {
        applySettlementLocally(orderId, result);
        AdminUI.showToast(
          `Ditandai lunas: ${formatRupiah(result?.remaining_amount ?? 0)}.`,
          'success'
        );
      }
      AdminUI.closeSettleDialog();
      settleRequest.orderId = '';
    } catch (error) {
      console.error('[Admin] settleOrder failed', error);
      AdminUI.showSettleError(mapDbError(error));
    } finally {
      AdminUI.setSettleBusy(false);
    }
  };

  const submitOrderEdit = async (event) => {
    event.preventDefault();
    const orderId = orderEditRequest.orderId;
    if (!orderId) return;

    const order = AdminStore.get().orders.find((item) => item.id === orderId);
    if (!order) {
      AdminUI.showOrderEditError('Pesanan sudah tidak ada. Muat ulang daftar pesanan.');
      return;
    }

    const values = AdminUI.orderEditValues();
    const patch = {};
    if (normalizePhoneId(values.customer_wa) !== normalizePhoneId(order.customer_wa)) {
      patch.customer_wa = values.customer_wa;
    }
    if (values.shipping_address !== String(order.shipping_address ?? '').trim()) {
      patch.shipping_address = values.shipping_address;
    }
    if (values.courier !== String(order.courier ?? '').trim()) {
      patch.courier = values.courier;
    }

    if (Object.keys(patch).length === 0) {
      AdminUI.showToast('Tidak ada perubahan untuk disimpan.', 'info');
      AdminUI.closeOrderEditDialog();
      orderEditRequest.orderId = '';
      return;
    }

    if ('customer_wa' in patch && !isValidWaNumber(values.customer_wa)) {
      AdminUI.showOrderEditError('Nomor WhatsApp tidak valid. Contoh: 0812 3456 7890.');
      els.orderEditWa?.focus();
      return;
    }
    if ('shipping_address' in patch
        && (values.shipping_address.length < 10 || values.shipping_address.length > 400)) {
      AdminUI.showOrderEditError('Alamat pengiriman harus 10-400 karakter.');
      els.orderEditAddress?.focus();
      return;
    }

    AdminUI.showOrderEditError('');
    AdminUI.setOrderEditBusy(true);
    try {
      const result = await AdminApi.updateOrderDetails(orderId, patch);
      if (result?.changed === false) {
        AdminUI.showToast('Tidak ada yang berubah.', 'info');
      } else {
        applyDetailsLocally(orderId, result);
        AdminUI.showToast('Data pesanan diperbarui.', 'success');
      }
      AdminUI.closeOrderEditDialog();
      orderEditRequest.orderId = '';
    } catch (error) {
      console.error('[Admin] updateOrderDetails failed', error);
      AdminUI.showOrderEditError(mapDbError(error));
    } finally {
      AdminUI.setOrderEditBusy(false);
    }
  };

  const submitOrderScheme = async (event) => {
    event.preventDefault();
    const orderId = orderEditRequest.orderId;
    if (!orderId) return;

    const order = AdminStore.get().orders.find((item) => item.id === orderId);
    if (!order) {
      AdminUI.showOrderSchemeError('Pesanan sudah tidak ada. Muat ulang daftar pesanan.');
      return;
    }

    const scheme = AdminUI.orderSchemeValue();
    if (scheme === order.payment_scheme) {
      AdminUI.showToast('Skema pembayaran sudah sama.', 'info');
      return;
    }

    AdminUI.showOrderSchemeError('');
    AdminUI.setOrderSchemeBusy(true);
    try {
      const result = await AdminApi.setOrderScheme(orderId, scheme);
      if (result?.changed === false) {
        AdminUI.showToast('Skema pembayaran sudah sama.', 'info');
      } else {
        applySchemeLocally(orderId, result);
        AdminUI.showToast('Skema pembayaran diperbarui.', 'success');
      }
      AdminUI.closeOrderEditDialog();
      orderEditRequest.orderId = '';
    } catch (error) {
      console.error('[Admin] setOrderScheme failed', error);
      AdminUI.showOrderSchemeError(mapDbError(error));
    } finally {
      AdminUI.setOrderSchemeBusy(false);
    }
  };

  const productNameFor = (id) => {
    const row = (AdminStore.get().orderProducts ?? []).find((product) => String(product.id) === String(id));
    return row?.name ?? 'Produk';
  };

  const openItemsEditor = async (order) => {
    itemsRequest.orderId = order.id;
    itemsRequest.order = order;
    itemsRequest.lines = (Array.isArray(order.order_items) ? order.order_items : []).map((item) => ({
      product_id: String(item.product_id),
      name: productNameFor(item.product_id),
      quantity: Number(item.quantity) || 0,
      notes: item.notes ?? '',
      price: Number(item.price_at_purchase) || 0,
      fee: Number(item.fee_at_purchase) || 0,
    }));
    itemsRequest.products = [];
    if (!AdminUI.openOrderItemsDialog(order, itemsRequest.lines)) return;

    try {
      const rows = await AdminApi.fetchProductsByTrip(order.trip_id);
      if (itemsRequest.orderId !== order.id) return;
      itemsRequest.products = rows
        .filter((product) => !product.archived_at
          && (product.quota_available === undefined || Number(product.quota_available) > 0))
        .map((product) => ({
          id: String(product.id),
          name: String(product.name ?? ''),
          price: Number(product.price) || 0,
          fee: Number(product.jastip_fee) || 0,
        }));
      AdminUI.renderOrderItemsAddMenu(itemsRequest.products, itemsRequest.lines);
    } catch (error) {
      console.warn('[Admin] item product list failed', error);
      AdminUI.renderOrderItemsAddMenu([], itemsRequest.lines, 'Daftar produk tidak tersedia');
    }
  };

  const submitOrderItems = async (event) => {
    event.preventDefault();
    const orderId = itemsRequest.orderId;
    if (!orderId) return;
    if (itemsRequest.lines.length === 0) {
      AdminUI.showOrderItemsError('Tambahkan minimal satu produk.');
      return;
    }

    const items = [];
    for (const line of itemsRequest.lines) {
      const quantity = Math.trunc(Number(line.quantity));
      if (!Number.isFinite(quantity) || quantity < 1 || quantity > 999) {
        AdminUI.showOrderItemsError(`Jumlah ${line.name} harus 1-999.`);
        return;
      }
      const notes = String(line.notes ?? '').trim();
      if (notes.length > 200) {
        AdminUI.showOrderItemsError(`Catatan ${line.name} maksimal 200 karakter.`);
        return;
      }
      items.push({ product_id: line.product_id, quantity, notes });
    }

    AdminUI.showOrderItemsError('');
    AdminUI.setOrderItemsBusy(true);
    try {
      const result = await AdminApi.updateOrderItems(orderId, items);
      applyItemsLocally(orderId, result, itemsRequest.lines);
      AdminUI.showToast('Produk pesanan diperbarui.', 'success');
      AdminUI.closeOrderItemsDialog();
      itemsRequest.orderId = '';
      itemsRequest.order = null;
      itemsRequest.lines = [];
    } catch (error) {
      console.error('[Admin] updateOrderItems failed', error);
      AdminUI.showOrderItemsError(mapDbError(error));
    } finally {
      AdminUI.setOrderItemsBusy(false);
    }
  };

  const openFeesEditor = (order) => {
    feesRequest.orderId = order.id;
    feesRequest.order = order;
    feesRequest.removed = [];
    feesRequest.lines = (Array.isArray(order.order_fees) ? order.order_fees : []).map((fee) => {
      const relation = fee.order_fee_receipts;
      const receipt = Array.isArray(relation)
        ? relation[0]
        : (relation ?? fee.receipt ?? null);
      return {
        id: String(fee.id ?? ''),
        label: String(fee.label ?? ''),
        amount: String(fee.amount ?? ''),
        receipt: receipt ?? null,
      };
    });
    if (!AdminUI.openOrderFeesDialog(order, feesRequest.lines)) {
      feesRequest.orderId = '';
      feesRequest.order = null;
      feesRequest.lines = [];
      feesRequest.removed = [];
    }
  };

  const openPurchaseEditor = async (order) => {
    purchaseRequest.orderId = order.id;
    purchaseRequest.order = order;
    purchaseRequest.receipts = [];
    if (!AdminUI.openPurchaseDialog(order)) {
      purchaseRequest.orderId = '';
      purchaseRequest.order = null;
      return;
    }
    AdminUI.setPurchaseBusy(true);
    try {
      purchaseRequest.receipts = await AdminApi.fetchPurchaseReceipts(order.id);
      AdminUI.renderPurchaseReceipts(purchaseRequest.receipts);
    } catch (error) {
      AdminUI.showPurchaseError(mapDbError(error));
    } finally {
      AdminUI.setPurchaseBusy(false);
    }
  };

  const uploadPurchaseReceipt = async (file) => {
    const orderId = purchaseRequest.orderId;
    if (!orderId || !file) return;
    if (purchaseRequest.receipts.length >= AdminApi.PURCHASE_RECEIPT_LIMIT) {
      AdminUI.showPurchaseError(`Maksimal ${AdminApi.PURCHASE_RECEIPT_LIMIT} bukti belanja per pesanan.`);
      return;
    }
    AdminUI.showPurchaseError('');
    AdminUI.setPurchaseBusy(true);
    let uploaded = null;
    try {
      uploaded = await AdminApi.uploadPurchaseReceipt(orderId, file);
      const saved = await AdminApi.addOrderPurchaseReceipt(orderId, uploaded);
      if (saved?.receipt) purchaseRequest.receipts.push(saved.receipt);
      AdminUI.renderPurchaseReceipts(purchaseRequest.receipts);
    } catch (error) {
      // A failed RPC after a successful upload would leave an orphan object.
      if (uploaded?.objectPath) await AdminApi.removePurchaseReceiptObject(uploaded.objectPath);
      AdminUI.showPurchaseError(mapDbError(error));
    } finally {
      AdminUI.setPurchaseBusy(false);
      if (els.orderPurchaseFile) els.orderPurchaseFile.value = '';
    }
  };

  const findPurchaseReceipt = (receiptId) =>
    purchaseRequest.receipts.find((receipt) => String(receipt.id) === String(receiptId)) ?? null;

  const removePurchaseReceipt = async (receiptId, button) => {
    const receipt = findPurchaseReceipt(receiptId);
    if (!receipt) return;
    if (button.dataset.confirm !== '1') {
      button.dataset.confirm = '1';
      button.textContent = 'Yakin?';
      setTimeout(() => {
        if (button.isConnected) {
          button.dataset.confirm = '';
          button.textContent = 'Hapus';
        }
      }, 4000);
      return;
    }
    AdminUI.setPurchaseBusy(true);
    try {
      const cleared = await AdminApi.clearOrderPurchaseReceipt(purchaseRequest.orderId, receiptId);
      await AdminApi.removePurchaseReceiptObject(cleared?.object_path ?? receipt.object_path);
      purchaseRequest.receipts = purchaseRequest.receipts.filter((item) => String(item.id) !== String(receiptId));
      AdminUI.renderPurchaseReceipts(purchaseRequest.receipts);
    } catch (error) {
      AdminUI.showPurchaseError(mapDbError(error));
    } finally {
      AdminUI.setPurchaseBusy(false);
    }
  };

  const refreshPurchaseReceipt = async (receiptId) => {
    const receipt = findPurchaseReceipt(receiptId);
    if (!receipt?.object_path) return;
    AdminUI.setPurchaseBusy(true);
    try {
      const signedUrl = await AdminApi.signPurchaseReceipt(
        receipt.object_path,
        AdminApi.RECEIPT_URL_TTL_SECONDS
      );
      if (!signedUrl) throw new Error('Tautan bukti gagal dibuat.');
      const expiresAt = new Date(Date.now() + AdminApi.RECEIPT_URL_TTL_SECONDS * 1000).toISOString();
      const saved = await AdminApi.refreshOrderPurchaseReceipt(
        purchaseRequest.orderId, receiptId, signedUrl, expiresAt
      );
      if (saved?.receipt) {
        purchaseRequest.receipts = purchaseRequest.receipts.map((item) =>
          String(item.id) === String(receiptId) ? { ...item, ...saved.receipt } : item
        );
      }
      AdminUI.renderPurchaseReceipts(purchaseRequest.receipts);
    } catch (error) {
      AdminUI.showPurchaseError(mapDbError(error));
    } finally {
      AdminUI.setPurchaseBusy(false);
    }
  };

  const submitOrderFees = async (event) => {
    event.preventDefault();
    const orderId = feesRequest.orderId;
    if (!orderId) return;

    const rawLines = AdminUI.orderFeesValues(feesRequest.lines);
    if (rawLines.length > 20) {
      AdminUI.showOrderFeesError('Maksimal 20 biaya tambahan per pesanan.');
      return;
    }

    const fees = [];
    for (const line of rawLines) {
      const label = String(line.label ?? '').trim();
      if (label.length < 1 || label.length > 60) {
        AdminUI.showOrderFeesError('Keterangan biaya harus 1-60 karakter.');
        return;
      }
      const raw = String(line.amount ?? '').trim();
      if (!/^\d{1,8}$/.test(raw)) {
        AdminUI.showOrderFeesError('Nominal biaya harus bilangan bulat Rupiah.');
        return;
      }
      const amount = Number(raw);
      if (!Number.isInteger(amount) || amount < 1 || amount > 50000000) {
        AdminUI.showOrderFeesError('Nominal biaya harus antara Rp 1 dan Rp 50.000.000.');
        return;
      }
      fees.push({ id: line.id || null, label, amount });
    }

    AdminUI.showOrderFeesError('');
    AdminUI.setOrderFeesBusy(true);
    try {
      const result = await AdminApi.setOrderFees(orderId, fees);
      applyFeesLocally(orderId, result);

      const savedFees = Array.isArray(result?.fees) ? result.fees : [];
      const receiptErrors = [];

      for (let index = 0; index < rawLines.length; index += 1) {
        const line = rawLines[index];
        const saved = line.id
          ? savedFees.find((fee) => String(fee.id) === String(line.id))
          : savedFees[index];
        const feeId = String(saved?.id ?? line.id ?? '');
        if (!feeId) continue;

        const oldReceipt = line.receipt && typeof line.receipt === 'object' ? line.receipt : null;

        try {
          if (line.file) {
            const uploaded = await AdminApi.uploadFeeReceipt(orderId, feeId, line.file);
            const savedReceipt = await AdminApi.setOrderFeeReceipt(orderId, feeId, uploaded);
            if (savedReceipt?.receipt) applyFeeReceiptLocally(orderId, feeId, savedReceipt.receipt);
            if (oldReceipt?.object_path && oldReceipt.object_path !== uploaded.objectPath) {
              await AdminApi.removeFeeReceiptObject(oldReceipt.object_path);
            }
          } else if (line.removeReceipt && oldReceipt) {
            const cleared = await AdminApi.clearOrderFeeReceipt(orderId, feeId);
            applyFeeReceiptLocally(orderId, feeId, null);
            if (cleared?.object_path) await AdminApi.removeFeeReceiptObject(cleared.object_path);
          }
        } catch (error) {
          console.error('[Admin] fee receipt failed', error);
          receiptErrors.push(`${line.label || 'Biaya'}: ${mapDbError(error)}`);
        }
      }

      // A removed fee row takes its receipt with it. The FK cascade removed the
      // metadata; this is the Storage cleanup the database cannot do.
      for (const objectPath of feesRequest.removed) {
        await AdminApi.removeFeeReceiptObject(objectPath);
      }

      if (receiptErrors.length > 0) {
        AdminUI.showToast(`Biaya tersimpan, tetapi bukti gagal diunggah. ${receiptErrors[0]}`, 'error');
      } else if (result?.changed === false && rawLines.every((line) => !line.file && !line.removeReceipt)) {
        AdminUI.showToast('Biaya tambahan tidak berubah.', 'info');
      } else {
        AdminUI.showToast('Biaya tambahan diperbarui.', 'success');
      }

      AdminUI.closeOrderFeesDialog();
      feesRequest.orderId = '';
      feesRequest.order = null;
      feesRequest.lines = [];
      feesRequest.removed = [];
    } catch (error) {
      console.error('[Admin] setOrderFees failed', error);
      AdminUI.showOrderFeesError(mapDbError(error));
    } finally {
      AdminUI.setOrderFeesBusy(false);
    }
  };

  const orderProductName = (id) => {
    const row = (AdminStore.get().orderProducts ?? []).find(
      (product) => String(product.id) === String(id)
    );
    return row?.name ?? 'Produk';
  };

  const openInvoice = (order) => {
    const summary = invoiceSummary(order, {
      items: Array.isArray(order.order_items) ? order.order_items : [],
      fees: Array.isArray(order.order_fees) ? order.order_fees : [],
      productName: orderProductName,
      includeCustomer: true,
      branding: AdminStore.get().trip?.branding,
    });
    invoiceRequest.order = order;
    invoiceRequest.summary = summary;
    AdminUI.openInvoiceDialog(summary);
  };

  const invoiceShareText = () => (
    invoiceRequest.summary ? invoiceText(invoiceRequest.summary) : ''
  );

  const shareInvoice = async () => {
    const summary = invoiceRequest.summary;
    if (!summary) return;
    const text = invoiceShareText();
    const title = `Invoice ${summary.code || summary.siteName || 'Jastip Lokal'}`;

    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, text });
        return;
      } catch (error) {
        // A cancelled share is not an error; fall through only for real ones.
        if (error?.name === 'AbortError') return;
      }
    }

    try {
      await navigator.clipboard.writeText(text);
      AdminUI.showToast('Invoice disalin. Tempel di chat atau catatan.', 'success');
      return;
    } catch (error) {
      console.warn('[Admin] clipboard unavailable', error);
    }

    const digits = normalizePhoneId(invoiceRequest.order?.customer_wa);
    if (digits) {
      window.open(`https://wa.me/${digits}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
    } else {
      AdminUI.showToast('Bagikan tidak tersedia. Gunakan Cetak lalu simpan sebagai PDF.', 'error');
    }
  };

  const sendInvoiceWhatsApp = () => {
    const summary = invoiceRequest.summary;
    const digits = normalizePhoneId(invoiceRequest.order?.customer_wa);
    if (!summary || !digits) {
      AdminUI.showToast('Nomor WhatsApp pembeli tidak valid.', 'error');
      return;
    }
    const text = invoiceShareText();
    window.open(`https://wa.me/${digits}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  };

  const bindEvents = () => {
    els.loginForm?.addEventListener('submit', handleLogin);
    els.loginForm?.addEventListener('input', () => AdminUI.showLoginError(''));

    els.loginTogglePassword?.addEventListener('click', () => {
      const input = els.loginPassword;
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      els.loginTogglePassword.setAttribute('aria-pressed', String(!showing));
      els.loginTogglePassword.setAttribute('aria-label', showing ? 'Tampilkan kata sandi' : 'Sembunyikan kata sandi');
      els.loginTogglePassword.querySelector('i')?.classList.toggle('fa-eye', showing);
      els.loginTogglePassword.querySelector('i')?.classList.toggle('fa-eye-slash', !showing);
      input.focus();
    });

    els.logoutButton?.addEventListener('click', handleLogout);

    els.dashRefresh?.addEventListener('click', () => loadDashboard());
    els.dashScope?.addEventListener('change', () => {
      AdminStore.set({ dashboardScope: els.dashScope.value === 'ACTIVE' ? 'ACTIVE' : 'ALL' });
      loadDashboard();
    });

    els.tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        AdminUI.selectTab(tab.dataset.tab);
        if (tab.dataset.tab === 'ringkasan') {
          const stale = Date.now() - Number(AdminStore.get().dashboardLoadedAt || 0) > 30_000
            || AdminStore.get().dashboardRevision !== ordersRevision;
          if (stale) loadDashboard();
        }
      });
    });

    els.tripForm?.addEventListener('submit', handleTripSubmit);
    els.settingsForm?.addEventListener('submit', handleSettingsSubmit);
    els.brandingForm?.addEventListener('submit', handleBrandingSubmit);
    els.brandingForm?.addEventListener('input', () => {
      AdminUI.renderBrandingPreview(brandingPreviewFromForm());
    });
    els.brandingForm?.addEventListener('change', () => {
      AdminUI.renderBrandingPreview(brandingPreviewFromForm());
    });
    els.brandThemeReset?.addEventListener('click', () => {
      AdminUI.setBrandingTheme(DEFAULT_THEME);
      AdminUI.renderBrandingPreview(brandingPreviewFromForm());
    });
    els.brandBannerIconPicks?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-banner-icon]');
      if (!button || !els.brandBannerIcon) return;
      els.brandBannerIcon.value = button.dataset.bannerIcon;
      AdminUI.renderBrandingPreview(brandingPreviewFromForm());
      els.brandBannerIcon.focus();
    });
    els.courierDefault?.addEventListener('change', handleDefaultCourierChange);
    els.tripStartForm?.addEventListener('submit', handleStartTrip);
    els.tripStartProductsFresh?.addEventListener('change', () => {
      AdminUI.renderStartTripArchiveCount(AdminStore.get().productsActiveTotal);
    });
    els.tripStartProductsKeep?.addEventListener('change', () => {
      AdminUI.renderStartTripArchiveCount(AdminStore.get().productsActiveTotal);
    });
    els.tripsSearch?.addEventListener('input', () => queueTripSearch(els.tripsSearch.value));
    els.tripsShowArchived?.addEventListener('change', () => toggleTripsArchived(els.tripsShowArchived.checked));
    els.tripsPrev?.addEventListener('click', () => goToTripsPage(-1));
    els.tripsNext?.addEventListener('click', () => goToTripsPage(1));
    els.tripsBody?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-trip-action]');
      if (!button) return;
      const tripId = button.closest('[data-trip-id]')?.dataset.tripId;
      if (!tripId) return;
      if (button.dataset.tripAction === 'archive') handleTripArchive(tripId, true, button);
      else if (button.dataset.tripAction === 'restore') handleTripArchive(tripId, false, button);
      else if (button.dataset.tripAction === 'copy') openCopy({ tripId });
    });
    els.productForm?.addEventListener('submit', handleProductSubmit);
    els.productsPrev?.addEventListener('click', () => goToProductsPage(-1));
    els.productsNext?.addEventListener('click', () => goToProductsPage(1));
    els.productCancel?.addEventListener('click', cancelEditProduct);
    els.productsViewActive?.addEventListener('click', () => handleProductsView('active'));
    els.productsViewArchived?.addEventListener('click', () => handleProductsView('archived'));
    els.productsCopyOpen?.addEventListener('click', () => openCopy());
    els.productsCategory?.addEventListener('change', applyProductFilters);
    els.productsAvailability?.addEventListener('change', applyProductFilters);
    els.productsSort?.addEventListener('change', applyProductFilters);
    els.productsSearch?.addEventListener('input', queueProductSearch);
    els.productsSearch?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      queueProductSearch.cancel();
      applyProductFilters();
    });
    els.productsFilterClear?.addEventListener('click', () => {
      queueProductSearch.cancel();
      if (els.productsSearch) els.productsSearch.value = '';
      if (els.productsCategory) els.productsCategory.value = 'ALL';
      if (els.productsAvailability) els.productsAvailability.value = 'ALL';
      if (els.productsSort) els.productsSort.value = AdminApi.PRODUCT_SORT_DEFAULT;
      applyProductFilters();
      els.productsSearch?.focus();
    });
    els.copyForm?.addEventListener('submit', handleCopySubmit);
    els.copyCancel?.addEventListener('click', () => AdminUI.closeCopyDialog());
    els.copyTrip?.addEventListener('change', handleCopyTripChange);
    els.copyTripSearch?.addEventListener('input', () => queueCopyTripSearch(els.copyTripSearch.value));
    els.copyAll?.addEventListener('change', () => AdminUI.setCopyAll(els.copyAll.checked));
    els.copyList?.addEventListener('change', (event) => {
      if (event.target.closest('[data-copy-check]')) AdminUI.syncCopySubmit();
    });

    els.bankForm?.addEventListener('submit', handleBankSubmit);
    els.bankCancel?.addEventListener('click', cancelEditBank);
    els.banksBody?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-bank-action]');
      if (!button) return;
      const bankId = button.closest('[data-bank-id]')?.dataset.bankId;
      if (!bankId) return;
      if (button.dataset.bankAction === 'edit') startEditBank(bankId);
      else if (button.dataset.bankAction === 'delete') {
        if (button.dataset.armed === '1') deleteBank(bankId, button);
        else armBankDeleteButton(button);
      }
    });
    els.banksBody?.addEventListener('change', (event) => {
      const checkbox = event.target.closest('[data-bank-select]');
      if (checkbox) handleBankSelection(checkbox);
    });

    els.channelForm?.addEventListener('submit', handleChannelSubmit);
    els.channelCancel?.addEventListener('click', cancelEditChannel);
    els.channelKind?.addEventListener('change', () => AdminUI.syncChannelFormState());
    els.channelQrFile?.addEventListener('change', () => {
      handleChannelQrUpload(els.channelQrFile.files?.[0]);
    });
    els.channelQrUrl?.addEventListener('input', () => {
      if (els.channelQrPath) els.channelQrPath.value = '';
      if (!els.channelQrPreview) return;
      const url = safeImageUrl(els.channelQrUrl.value);
      els.channelQrPreview.classList.toggle('hidden', !url);
      if (url) els.channelQrPreview.src = url;
      else els.channelQrPreview.removeAttribute('src');
    });
    els.channelsDefault?.addEventListener('change', () => saveDefaultChannel(els.channelsDefault.value));
    els.channelsBody?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-channel-action]');
      if (!button) return;
      const channelId = button.closest('[data-channel-id]')?.dataset.channelId;
      if (!channelId) return;
      if (button.dataset.channelAction === 'edit') startEditChannel(channelId);
      else if (button.dataset.channelAction === 'toggle') toggleChannel(channelId, button);
      else if (button.dataset.channelAction === 'delete') {
        if (button.dataset.armed === '1') deleteChannel(channelId, button);
        else armChannelDeleteButton(button);
      }
    });

    els.productsBody?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-action]');
      if (!button) return;
      const productId = button.closest('[data-id]')?.dataset.id;
      if (!productId) return;
      if (button.dataset.action === 'edit') startEditProduct(productId);
      else if (button.dataset.action === 'restore') restoreProduct(productId, button);
      else if (button.dataset.action === 'copy') {
        const product = AdminStore.get().products.find((item) => item.id === productId);
        openCopy({ tripId: product?.trip_id ?? '', productId });
      } else if (button.dataset.action === 'delete') {
        if (button.dataset.armed === '1') deleteProduct(productId, button);
        else armDeleteButton(button);
      }
    });

    // A native select fires `change` on every arrow key, so writing from here
    // meant one stray keypress moved a live order. The select only stages a
    // choice now; the row's action button is the only thing that writes.
    els.ordersBody?.addEventListener('change', (event) => {
      const picker = event.target.closest('[data-message]');
      if (picker) {
        // Same rule for messages: staging only. The row's "Kirim" button sends.
        AdminUI.syncMessageAction(picker.closest('[data-id]'));
        return;
      }

      const select = event.target.closest('[data-status]');
      if (!select) return;
      const row = select.closest('[data-id]');
      if (!row) return;
      const order = AdminStore.get().orders.find((item) => item.id === row.dataset.id);
      AdminUI.syncStatusAction(row, order?.payment_scheme === 'FULL' ? 'FULL' : 'DP');
    });

    els.ordersBody?.addEventListener('click', (event) => {
      const sendButton = event.target.closest('[data-message-send]');
      if (sendButton) {
        if (sendButton.disabled) return;
        openMessage(sendButton.closest('[data-id]'));
        return;
      }

      const trackingButton = event.target.closest('[data-tracking]');
      if (trackingButton) {
        const orderId = trackingButton.closest('[data-id]')?.dataset.id;
        const order = AdminStore.get().orders.find((item) => item.id === orderId);
        if (!order) return;
        trackingRequest.orderId = orderId;
        trackingRequest.control = null;
        AdminUI.openTrackingDialog(order);
        return;
      }

      const editButton = event.target.closest('[data-edit-order]');
      if (editButton) {
        const orderId = editButton.closest('[data-id]')?.dataset.id;
        const order = AdminStore.get().orders.find((item) => item.id === orderId);
        if (!order) return;
        orderEditRequest.orderId = orderId;
        AdminUI.openOrderEditDialog(order);
        return;
      }

      const itemsButton = event.target.closest('[data-edit-items]');
      if (itemsButton) {
        const orderId = itemsButton.closest('[data-id]')?.dataset.id;
        const order = AdminStore.get().orders.find((item) => item.id === orderId);
        if (!order) return;
        openItemsEditor(order);
        return;
      }

      const feesButton = event.target.closest('[data-edit-fees]');
      if (feesButton) {
        const orderId = feesButton.closest('[data-id]')?.dataset.id;
        const order = AdminStore.get().orders.find((item) => item.id === orderId);
        if (!order) return;
        openFeesEditor(order);
        return;
      }

      const purchaseButton = event.target.closest('[data-purchase-receipts]');
      if (purchaseButton) {
        const orderId = purchaseButton.closest('[data-id]')?.dataset.id;
        const order = AdminStore.get().orders.find((item) => item.id === orderId);
        if (!order) return;
        openPurchaseEditor(order);
        return;
      }

      const settleButton = event.target.closest('[data-settle]');
      if (settleButton) {
        const orderId = settleButton.closest('[data-id]')?.dataset.id;
        const order = AdminStore.get().orders.find((item) => item.id === orderId);
        if (!order) return;
        if (!AdminApi.supportsSettlement()) {
          AdminUI.showToast('Fitur Tandai Lunas belum tersedia. Jalankan migration 0.32.0 dulu.', 'error');
          return;
        }
        settleRequest.orderId = orderId;
        AdminUI.openSettleDialog(order);
        return;
      }

      const invoiceButton = event.target.closest('[data-invoice]');
      if (invoiceButton) {
        const orderId = invoiceButton.closest('[data-id]')?.dataset.id;
        const order = AdminStore.get().orders.find((item) => item.id === orderId);
        if (!order) return;
        openInvoice(order);
        return;
      }

      const button = event.target.closest('[data-next]');
      if (!button || button.disabled) return;
      const orderId = button.closest('[data-id]')?.dataset.id;
      applyStatus(orderId, button.dataset.next, button);
    });

    els.ordersRefresh?.addEventListener('click', handleOrdersRefresh);

    els.ordersStatus?.addEventListener('change', applyOrderFilters);
    els.ordersTrip?.addEventListener('change', applyOrderFilters);
    els.ordersTripButton?.addEventListener('click', () => {
      if (els.ordersTripPanel?.classList.contains('hidden')) openTripFilter();
      else closeTripFilter({ focusButton: true });
    });
    els.ordersTripOptions?.addEventListener('click', (event) => {
      const option = event.target.closest('[role="option"]');
      if (option) selectTripFilterValue(option.dataset.value);
    });
    els.ordersTripOptions?.addEventListener('mouseover', (event) => {
      const option = event.target.closest('[role="option"]');
      if (!option) return;
      const index = Array.from(els.ordersTripOptions.children).indexOf(option);
      if (index >= 0) AdminUI.setTripFilterActive(index);
    });
    els.ordersTripSearch?.addEventListener('input', () => {
      const term = els.ordersTripSearch.value;
      // Clearing the box restores the full page from the store instead of
      // leaving the last server page on screen.
      if (!term.trim()) {
        queueTripFilterSearch.cancel();
        restoreTripFilterOptions();
        return;
      }
      // Local narrowing paints immediately; the RPC refreshes the page behind it.
      const matches = AdminUI.filterTripOptionList(term);
      if (!matches && !AdminApi.tripScalingMissing()) AdminUI.showTripFilterStatus('Mencari…');
      queueTripFilterSearch(term);
    });
    els.ordersTripSearch?.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        AdminUI.moveTripFilterActive(event.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        const value = AdminUI.activeTripFilterValue();
        if (value) selectTripFilterValue(value);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeTripFilter({ focusButton: true });
        return;
      }
      if (event.key === 'Tab') closeTripFilter();
    });
    els.ordersTripPanel?.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeTripFilter({ focusButton: true });
    });
    // Click anywhere outside the field closes the panel. The button lives
    // inside the field, so its own click still toggles.
    document.addEventListener('click', (event) => {
      if (els.ordersTripField?.contains(event.target)) return;
      closeTripFilter();
    });
    els.ordersKurir?.addEventListener('change', applyOrderFilters);
    els.ordersSort?.addEventListener('change', applyOrderFilters);
    // 300 ms of quiet, so a six-letter name is one request, not six.
    els.ordersSearch?.addEventListener('input', queueOrderSearch);
    els.ordersSearch?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      queueOrderSearch.cancel();
      applyOrderFilters();
    });
    els.ordersSearchClear?.addEventListener('click', () => {
      queueOrderSearch.cancel();
      if (els.ordersSearch) els.ordersSearch.value = '';
      if (els.ordersStatus) els.ordersStatus.value = 'ALL';
      if (els.ordersTrip) els.ordersTrip.value = 'ALL';
      if (els.ordersKurir) els.ordersKurir.value = 'ALL';
      if (els.ordersSort) els.ordersSort.value = AdminApi.ORDER_SORT_DEFAULT;
      applyOrderFilters();
      els.ordersSearch?.focus();
    });
    els.ordersPrev?.addEventListener('click', () => goToOrdersPage(-1));
    els.ordersNext?.addEventListener('click', () => goToOrdersPage(1));

    els.templatesSave?.addEventListener('click', saveTemplates);

    els.categoryForm?.addEventListener('submit', (event) => {
      event.preventDefault();
      addLookup('categories');
    });
    els.courierForm?.addEventListener('submit', (event) => {
      event.preventDefault();
      addLookup('couriers');
    });
    [['categories', els.categoryList], ['couriers', els.courierList]].forEach(([kind, list]) => {
      list?.addEventListener('click', (event) => {
        const button = event.target.closest('[data-lookup-action]');
        if (!button) return;
        const row = button.closest('[data-lookup-id]');
        if (!row) return;
        if (button.dataset.lookupAction === 'rename') renameLookup(kind, row);
        else deleteLookup(kind, row, button);
      });
    });

    els.trackingForm?.addEventListener('submit', submitTracking);
    els.trackingCancel?.addEventListener('click', () => AdminUI.closeTrackingDialog());
    // Esc closes the dialog without writing: forget which row asked.
    els.trackingDialog?.addEventListener('cancel', () => {
      trackingRequest.orderId = '';
      trackingRequest.control = null;
    });

    els.settleForm?.addEventListener('submit', submitSettle);
    els.settleCancel?.addEventListener('click', () => AdminUI.closeSettleDialog());
    els.settleDialog?.addEventListener('cancel', () => {
      settleRequest.orderId = '';
    });

    els.orderEditForm?.addEventListener('submit', submitOrderEdit);
    els.orderEditCancel?.addEventListener('click', () => AdminUI.closeOrderEditDialog());
    els.orderEditDialog?.addEventListener('cancel', () => {
      orderEditRequest.orderId = '';
    });
    els.orderSchemeForm?.addEventListener('submit', submitOrderScheme);

    els.orderItemsForm?.addEventListener('submit', submitOrderItems);
    els.orderItemsCancel?.addEventListener('click', () => AdminUI.closeOrderItemsDialog());
    els.orderItemsDialog?.addEventListener('cancel', () => {
      itemsRequest.orderId = '';
      itemsRequest.order = null;
    });
    els.orderItemsAdd?.addEventListener('click', () => {
      const productId = String(els.orderItemsAddProduct?.value ?? '');
      const product = itemsRequest.products.find((item) => item.id === productId);
      if (!product) return;
      const raw = String(els.orderItemsAddQty?.value ?? '').trim();
      const quantity = raw === '' ? 0 : Math.trunc(Number(raw));
      if (!Number.isFinite(quantity) || quantity < 1 || quantity > 999) {
        AdminUI.showOrderItemsError('Jumlah produk harus 1-999.');
        return;
      }
      if (itemsRequest.lines.some((line) => line.product_id === productId)) {
        AdminUI.showOrderItemsError('Produk itu sudah ada di pesanan.');
        return;
      }
      itemsRequest.lines.push({
        product_id: productId,
        name: product.name,
        quantity,
        notes: '',
        price: product.price,
        fee: product.fee,
      });
      AdminUI.showOrderItemsError('');
      AdminUI.renderOrderItemsLines(itemsRequest.lines);
      AdminUI.renderOrderItemsAddMenu(itemsRequest.products, itemsRequest.lines);
      AdminUI.renderOrderItemsTotals(itemsRequest.order, itemsRequest.lines);
      if (els.orderItemsAddQty) els.orderItemsAddQty.value = '1';
    });
    els.orderItemsList?.addEventListener('input', (event) => {
      const row = event.target.closest('[data-line]');
      if (!row) return;
      const line = itemsRequest.lines.find((item) => item.product_id === row.dataset.line);
      if (!line) return;
      if (event.target.matches('[data-line-qty]')) {
        const raw = String(event.target.value ?? '').trim();
        const quantity = raw === '' ? 0 : Math.trunc(Number(raw));
        line.quantity = Number.isFinite(quantity) ? quantity : 0;
        AdminUI.renderOrderItemsTotals(itemsRequest.order, itemsRequest.lines);
      } else if (event.target.matches('[data-line-notes]')) {
        line.notes = String(event.target.value ?? '').slice(0, 200);
      }
    });
    els.orderItemsList?.addEventListener('click', (event) => {
      const remove = event.target.closest('[data-remove-item]');
      if (!remove) return;
      const productId = remove.closest('[data-line]')?.dataset.line;
      itemsRequest.lines = itemsRequest.lines.filter((line) => line.product_id !== productId);
      AdminUI.renderOrderItemsLines(itemsRequest.lines);
      AdminUI.renderOrderItemsAddMenu(itemsRequest.products, itemsRequest.lines);
      AdminUI.renderOrderItemsTotals(itemsRequest.order, itemsRequest.lines);
    });

    els.orderFeesForm?.addEventListener('submit', submitOrderFees);
    els.orderFeesCancel?.addEventListener('click', () => AdminUI.closeOrderFeesDialog());
    els.orderFeesDialog?.addEventListener('cancel', () => {
      feesRequest.orderId = '';
      feesRequest.order = null;
      feesRequest.lines = [];
      feesRequest.removed = [];
    });

    els.orderPurchaseFile?.addEventListener('change', () => {
      const file = els.orderPurchaseFile.files?.[0] ?? null;
      if (file) uploadPurchaseReceipt(file);
    });
    els.orderPurchaseClose?.addEventListener('click', () => AdminUI.closePurchaseDialog());
    els.orderPurchaseDialog?.addEventListener('close', () => {
      purchaseRequest.orderId = '';
      purchaseRequest.order = null;
      purchaseRequest.receipts = [];
    });
    els.orderPurchaseList?.addEventListener('click', async (event) => {
      const view = event.target.closest('[data-purchase-view]');
      if (view) {
        event.preventDefault();
        const receiptId = view.closest('[data-purchase-id]')?.dataset.purchaseId;
        const receipt = findPurchaseReceipt(receiptId);
        const url = feeReceiptUrl({ receipt });
        if (!url) {
          AdminUI.showPurchaseError('Tautan bukti kedaluwarsa. Klik Perbarui.');
          return;
        }
        window.open(url, '_blank', 'noopener');
        return;
      }

      const refresh = event.target.closest('[data-purchase-refresh]');
      if (refresh) {
        event.preventDefault();
        await refreshPurchaseReceipt(refresh.closest('[data-purchase-id]')?.dataset.purchaseId);
        return;
      }

      const remove = event.target.closest('[data-purchase-remove]');
      if (remove) {
        event.preventDefault();
        await removePurchaseReceipt(remove.closest('[data-purchase-id]')?.dataset.purchaseId, remove);
      }
    });
    els.orderFeesAdd?.addEventListener('click', () => {
      feesRequest.lines = AdminUI.orderFeesValues(feesRequest.lines);
      if (feesRequest.lines.length >= 20) {
        AdminUI.showOrderFeesError('Maksimal 20 biaya tambahan per pesanan.');
        return;
      }
      feesRequest.lines.push({ label: '', amount: '' });
      AdminUI.showOrderFeesError('');
      AdminUI.renderOrderFeesLines(feesRequest.lines);
      AdminUI.renderOrderFeesTotals(feesRequest.order, feesRequest.lines);
    });
    els.orderFeesList?.addEventListener('input', () => {
      feesRequest.lines = AdminUI.orderFeesValues(feesRequest.lines);
      AdminUI.renderOrderFeesTotals(feesRequest.order, feesRequest.lines);
    });
    els.orderFeesList?.addEventListener('click', async (event) => {
      const view = event.target.closest('[data-fee-receipt-view]');
      if (view) {
        event.preventDefault();
        const row = view.closest('[data-fee-row]');
        const feeId = String(row?.dataset.feeId ?? '');
        const line = feesRequest.lines.find((item) => String(item.id) === feeId);
        const url = feeReceiptUrl({ receipt: line?.receipt });
        if (!url) {
          AdminUI.showOrderFeesError('Tautan bukti kedaluwarsa. Klik Perbarui.');
          return;
        }
        window.open(url, '_blank', 'noopener');
        return;
      }

      const refresh = event.target.closest('[data-fee-receipt-refresh]');
      if (refresh) {
        event.preventDefault();
        const row = refresh.closest('[data-fee-row]');
        const feeId = String(row?.dataset.feeId ?? '');
        const line = feesRequest.lines.find((item) => String(item.id) === feeId);
        const receipt = line?.receipt;
        if (!feeId || !receipt?.object_path || !feesRequest.orderId) return;
        try {
          const ttl = AdminApi.RECEIPT_URL_TTL_SECONDS;
          const url = await AdminApi.signFeeReceipt(receipt.object_path, ttl);
          if (!url) throw new Error('Tautan bukti tidak terbentuk.');
          const saved = await AdminApi.setOrderFeeReceipt(feesRequest.orderId, feeId, {
            objectPath: receipt.object_path,
            mimeType: receipt.mime_type,
            byteSize: receipt.byte_size,
            signedUrl: url,
            expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
          });
          if (saved?.receipt) {
            line.receipt = saved.receipt;
            applyFeeReceiptLocally(feesRequest.orderId, feeId, saved.receipt);
            const viewButton = row?.querySelector('[data-fee-receipt-view]');
            if (viewButton) {
              viewButton.dataset.blocked = '';
              viewButton.disabled = false;
              viewButton.title = '';
            }
            const label = refresh.textContent;
            refresh.textContent = 'Diperbarui';
            refresh.disabled = true;
            setTimeout(() => {
              refresh.textContent = label;
              refresh.disabled = false;
            }, 2000);
          }
        } catch (error) {
          console.error('[Admin] refresh fee receipt failed', error);
          AdminUI.showOrderFeesError(mapDbError(error));
        }
        return;
      }

      const remove = event.target.closest('[data-remove-fee]');
      if (!remove) return;
      const index = Number(remove.closest('[data-fee-row]')?.dataset.feeRow);
      feesRequest.lines = AdminUI.orderFeesValues(feesRequest.lines);
      if (Number.isInteger(index) && index >= 0) {
        const removedLine = feesRequest.lines[index];
        const objectPath = removedLine?.receipt?.object_path;
        if (objectPath) feesRequest.removed.push(objectPath);
        feesRequest.lines.splice(index, 1);
      }
      AdminUI.renderOrderFeesLines(feesRequest.lines);
      AdminUI.renderOrderFeesTotals(feesRequest.order, feesRequest.lines);
    });

    els.invoicePrintButton?.addEventListener('click', () => AdminUI.printInvoice());
    els.invoiceShareButton?.addEventListener('click', shareInvoice);
    els.invoiceWaButton?.addEventListener('click', sendInvoiceWhatsApp);
    els.invoiceClose?.addEventListener('click', () => AdminUI.closeInvoiceDialog());
    els.invoiceCloseTop?.addEventListener('click', () => AdminUI.closeInvoiceDialog());
    els.invoiceDialog?.addEventListener('cancel', () => {
      invoiceRequest.order = null;
      invoiceRequest.summary = null;
    });
  };

  return { boot };
})();

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => AdminApp.boot(), { once: true });
} else {
  AdminApp.boot();
}
