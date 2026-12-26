/* ============================================================================
 * js/config.js — configuration + shared, side-effect-free helpers
 * Loaded before js/app.js. Exposes globals: CONFIG, CATEGORIES, COURIERS,
 * COURIER_DEFAULT, COURIER_MANUAL_PICKUP, COURIER_MANUAL_DELIVERY,
 * MANUAL_COURIER_HINTS, MANUAL_COURIER_TRACKING,
 * isManualCourier, courierHint, manualCourierTrackingLabel,
 * isConfigReady, escapeHTML, formatRupiah, formatDurationId, formatDateTimeId,
 * formatRelativeDays, formatCountdown, formatTripCountdown, zonedDayIndex,
 * isValidTimezone, normalizeTimezone, setDisplayTimezone, getDisplayTimezone,
 * timezoneLabel, TIMEZONE_OPTIONS, timezoneOffsetMinutes, timezoneOffsetLabel,
 * timezoneOptionValue, toZonedDateTimeInput, fromZonedDateTimeInput,
 * quotaAvailableForCapacity,
 * isTripAccepting, tripClosedBy, msUntilTripClose, tripLabel, tripCode,
 * sumAdditionalFees, invoiceSummary, invoiceText,
 * ORDER_STATUS_LABELS, ORDER_STATUS_SHORT, ORDER_STATUS_FLOW, statusLabel,
 * statusTargets, statusHint,
 * MESSAGE_TOKENS, MESSAGE_TEMPLATES, CUSTOM_MESSAGE_ID, findMessageTemplate,
 * messageTemplateBody, renderMessageTemplate, messageTemplateFor,
 * messageTemplateApplies, messageTemplatesForOrder, messageOptionsForOrder,
 * unknownMessageTokens, hasOutstandingBalance, paymentState, PAYMENT_STATE_LABELS,
 * hasAdditionalFees, feeReceiptUrl,
 * MESSAGE_RENDER_MAX,
 * termsVersion,
 * THEMES, DEFAULT_THEME, THEME_ALIASES, BRANDING_LIMITS, DEFAULT_BRANDING,
 * normalizeTheme, sanitizeFaClass, normalizeBranding, buildBrandTitle,
 * applyTheme, faviconHref, applyBranding,
 * normalizeTrackingNumber, isValidTrackingUrl, normalizeTrackingUrl,
 * safeImageUrl, copyTextToClipboard, downloadQrImage, qrDownloadName,
 * normalizePhoneId, isValidWaNumber, calcDp, clampInt, debounce,
 * sanitizeFilterTerm, pageBounds.
 * ==========================================================================*/

'use strict';

/* ----------------------------------------------------------------------------
 * 1. Configuration
 *    Fill these two values from Supabase Dashboard -> Project Settings -> API.
 *    ONLY the anon key belongs here. The service_role key must never be
 *    shipped to the browser: it bypasses Row Level Security.
 * ------------------------------------------------------------------------- */
const CONFIG = Object.freeze({
  SUPABASE_URL: 'https://jnqpvvftuodmtgdtxooq.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_ZiHZpHFTIx5qsThsmuD1VA_QHjSQCiB',

  TRIP_SETTINGS_ID: 1,

  CART_STORAGE_KEY: 'jastip.cart.v1',
  SEARCH_DEBOUNCE_MS: 250,
  MAX_QTY_PER_ITEM: 99,
  SKELETON_COUNT: 8,

  CURRENCY_LOCALE: 'id-ID',
  TIMEZONE: 'Asia/Jakarta',
});

/**
 * Fallback categories. From 0.15.0 the real list lives in public.categories and
 * the admin edits it; this array is what the shop renders when that table is
 * missing (un-migrated project) or empty, so the storefront never shows an empty
 * filter bar.
 */
const CATEGORIES = Object.freeze([
  { value: 'all', label: 'Semua' },
  { value: 'Kuliner', label: 'Kuliner' },
  { value: 'Oleh-oleh', label: 'Oleh-oleh' },
  { value: 'Fashion', label: 'Fashion' },
  { value: 'Kerajinan', label: 'Kerajinan' },
]);

/**
 * Fallback couriers, same idea as CATEGORIES: from 0.15.0 public.couriers is the
 * list, and this array is only what an un-migrated project renders. Kept
 * alphabetical.
 */
const COURIER_MANUAL_PICKUP = 'Tanpa kurir (Ambil sendiri)';
const COURIER_MANUAL_DELIVERY = 'Tanpa kurir (Diantar langsung)';

/** Buyer-facing helper under the checkout courier select. */
const MANUAL_COURIER_HINTS = Object.freeze({
  [COURIER_MANUAL_PICKUP]: 'Ambil sendiri: koordinasi waktu dan lokasi dengan admin lewat WhatsApp. Ongkos kirim tidak ada.',
  [COURIER_MANUAL_DELIVERY]: 'Diantar langsung: admin mengantar ke alamat yang sudah dikenal. Ongkos kirim, jika ada, disepakati lewat WhatsApp.',
});

/** What the tracking dialog pre-fills so "Dikirim" needs no courier receipt. */
const MANUAL_COURIER_TRACKING = Object.freeze({
  [COURIER_MANUAL_PICKUP]: 'Ambil sendiri',
  [COURIER_MANUAL_DELIVERY]: 'Diantar langsung',
});

const COURIERS = Object.freeze([
  { value: 'GoSend', label: 'GoSend' },
  { value: 'Grab Express', label: 'Grab Express' },
  { value: 'J&T', label: 'J&T' },
  { value: 'JNE', label: 'JNE' },
  { value: 'Lalamove', label: 'Lalamove' },
  { value: 'Paxel', label: 'Paxel' },
  { value: COURIER_MANUAL_PICKUP, label: COURIER_MANUAL_PICKUP },
  { value: COURIER_MANUAL_DELIVERY, label: COURIER_MANUAL_DELIVERY },
]);

/** Checkout starts here; buyers can still pick any of the above. */
const COURIER_DEFAULT = 'GoSend';

const isManualCourier = (value) => Boolean(MANUAL_COURIER_HINTS[String(value ?? '')]);
const courierHint = (value) => MANUAL_COURIER_HINTS[String(value ?? '')] ?? '';
const manualCourierTrackingLabel = (value) => MANUAL_COURIER_TRACKING[String(value ?? '')] ?? '';

/**
 * Buyers get exactly two payment options. These values must match
 * `orders.payment_scheme` and the constants inside submit_jastip_order().
 */
const PAYMENT = Object.freeze({
  DP: 'DP',
  FULL: 'FULL',
  DP_PERCENTAGE: 50,
});

/**
 * Anything that is not exactly FULL means DP. The admin's
 * trip_settings.default_payment_scheme and the buyer's radio both pass through
 * here, so neither can put a third option into the checkout.
 * @param {unknown} value
 * @returns {'DP'|'FULL'}
 */
function normalizePaymentScheme(value) {
  return value === PAYMENT.FULL ? PAYMENT.FULL : PAYMENT.DP;
}

/**
 * Manual payment destinations. `payment_scheme` decides how much is due;
 * these decide where the buyer sends it. Phase 1 has no gateway.
 */
const PAYMENT_CHANNEL_KINDS = Object.freeze({
  BANK: 'BANK',
  QRIS: 'QRIS',
  EWALLET: 'EWALLET',
});

const PAYMENT_CHANNEL_KIND_LABELS = Object.freeze({
  BANK: 'Transfer bank',
  QRIS: 'QRIS',
  EWALLET: 'E-wallet',
});

const PAYMENT_CHANNEL_LIMIT = 10;
const PAYMENT_ASSET_BUCKET = 'payment-assets';

/** @param {unknown} value @returns {'BANK'|'QRIS'|'EWALLET'|''} */
function normalizePaymentChannelKind(value) {
  const kind = String(value ?? '').trim().toUpperCase();
  return Object.hasOwn(PAYMENT_CHANNEL_KINDS, kind) ? kind : '';
}

/**
 * One safe shape for a live row or an order snapshot. Unknown kinds and rows
 * without a label are ignored rather than rendered as a broken card.
 * @param {object|null|undefined} value
 * @returns {{id: string, kind: string, provider: string, label: string,
 *            accountNumber: string, accountHolderName: string,
 *            qrImageUrl: string, instructions: string}|null}
 */
function normalizePaymentChannel(value) {
  if (!value || typeof value !== 'object') return null;
  const kind = normalizePaymentChannelKind(value.kind);
  if (!kind) return null;
  const provider = String(value.provider ?? '').trim().slice(0, 60);
  const label = String(value.label ?? value.name ?? '').trim().slice(0, 80);
  if (!label) return null;
  const accountNumber = String(
    value.accountNumber ?? value.account_number ?? ''
  ).trim().slice(0, 40);
  const accountHolderName = String(
    value.accountHolderName ?? value.account_holder_name ?? ''
  ).trim().slice(0, 80);
  const instructions = String(value.instructions ?? '').trim().slice(0, 500);
  const qrImageUrl = kind === PAYMENT_CHANNEL_KINDS.QRIS
    ? safeImageUrl(value.qrImageUrl ?? value.qr_image_url)
    : '';

  return {
    id: String(value.id ?? '').trim(),
    kind,
    provider,
    label,
    accountNumber,
    accountHolderName,
    qrImageUrl,
    instructions,
  };
}

const paymentChannelKindLabel = (channel) => (
  PAYMENT_CHANNEL_KIND_LABELS[normalizePaymentChannelKind(channel?.kind)] ?? 'Metode pembayaran'
);

/** "BCA 1234567890 a.n. Budi" / "QRIS" */
function formatPaymentChannel(channel) {
  const value = normalizePaymentChannel(channel);
  if (!value) return '';
  if (value.kind === PAYMENT_CHANNEL_KINDS.QRIS) return value.label || 'QRIS';
  return [
    [value.provider, value.accountNumber].filter(Boolean).join(' '),
    value.accountHolderName ? `a.n. ${value.accountHolderName}` : '',
  ].filter(Boolean).join(' ');
}

/** Buyer-facing instructions, with a useful fallback for a sparse row. */
function paymentChannelInstructions(channel) {
  const value = normalizePaymentChannel(channel);
  if (!value) return '';
  if (value.instructions) return value.instructions;
  if (value.kind === PAYMENT_CHANNEL_KINDS.QRIS) {
    return 'Scan gambar QRIS ini dengan aplikasi pembayaran, lalu simpan bukti pembayarannya.';
  }
  return `Transfer ke ${formatPaymentChannel(value)}, lalu simpan bukti transfernya.`;
}

/**
 * True when the placeholders above have been replaced with real values.
 * @returns {boolean}
 */
function isConfigReady() {
  const url = String(CONFIG.SUPABASE_URL ?? '');
  const key = String(CONFIG.SUPABASE_ANON_KEY ?? '');
  return (
    /^https:\/\/[^\s]+$/i.test(url) &&
    !url.includes('YOUR-PROJECT-REF') &&
    key.length > 40 &&
    !key.startsWith('YOUR-')
  );
}

/* ----------------------------------------------------------------------------
 * 2. XSS sanitisation
 *    The storefront inserts every dynamic value with textContent, so it never
 *    needs this helper. It exists for code paths that must interpolate a value
 *    into an HTML string (the Phase 3 admin panel, printable receipts, etc.).
 *    Rule of thumb: if you reach for innerHTML, wrap every value in escapeHTML.
 * ------------------------------------------------------------------------- */
const HTML_ESCAPES = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
});

/**
 * Escapes a value so it is safe to place inside HTML text or a quoted attribute.
 * @param {unknown} value
 * @returns {string}
 */
function escapeHTML(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"'`]/g, (char) => HTML_ESCAPES[char]);
}

/* ----------------------------------------------------------------------------
 * 3. Formatting helpers (integer Rupiah only — no floating point money)
 * ------------------------------------------------------------------------- */
const rupiahFormatter = new Intl.NumberFormat(CONFIG.CURRENCY_LOCALE, {
  style: 'currency',
  currency: 'IDR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

/**
 * Formats a whole-rupiah amount, e.g. 65000 -> "Rp 65.000".
 * Non-numeric input degrades to "Rp 0" instead of "Rp NaN".
 * @param {unknown} value
 * @returns {string}
 */
function formatRupiah(value) {
  const numeric = Number(value);
  const amount = Number.isFinite(numeric) ? Math.trunc(numeric) : 0;
  return rupiahFormatter.format(amount);
}

/**
 * Humanises a minute count for the "pay the DP within …" copy:
 * 30 -> "30 menit", 120 -> "2 jam", 150 -> "2 jam 30 menit".
 * @param {unknown} value
 * @returns {string}
 */
function formatDurationId(value) {
  const total = clampInt(value, 0, 20160);
  if (total < 60) return `${total} menit`;
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return minutes === 0 ? `${hours} jam` : `${hours} jam ${minutes} menit`;
}

/**
 * True when `value` is an IANA timezone name Intl understands. A bad value must
 * never reach Intl at render time: one RangeError would blank every date.
 * @param {unknown} value
 * @returns {boolean}
 */
function isValidTimezone(value) {
  const candidate = String(value ?? '').trim();
  if (!candidate) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return true;
  } catch {
    return false;
  }
}

/**
 * GMT choices shown in the admin panel. Each option stores a real IANA zone so
 * existing rows and Intl keep working; the label is only the operator-facing
 * name. Whole-hour offsets use Etc/GMT (whose sign is inverted by the IANA
 * database), while Indonesia and fractional offsets use their canonical zone.
 */
const TIMEZONE_OPTIONS = Object.freeze([
  { value: 'Etc/GMT+12', label: 'GMT-12', offset: -720 },
  { value: 'Etc/GMT+11', label: 'GMT-11', offset: -660 },
  { value: 'Etc/GMT+10', label: 'GMT-10', offset: -600 },
  { value: 'Pacific/Marquesas', label: 'GMT-9:30', offset: -570 },
  { value: 'Etc/GMT+9', label: 'GMT-9', offset: -540 },
  { value: 'Etc/GMT+8', label: 'GMT-8', offset: -480 },
  { value: 'Etc/GMT+7', label: 'GMT-7', offset: -420 },
  { value: 'Etc/GMT+6', label: 'GMT-6', offset: -360 },
  { value: 'Etc/GMT+5', label: 'GMT-5', offset: -300 },
  { value: 'Etc/GMT+4', label: 'GMT-4', offset: -240 },
  { value: 'Etc/GMT+3', label: 'GMT-3', offset: -180 },
  { value: 'Etc/GMT+2', label: 'GMT-2', offset: -120 },
  { value: 'Etc/GMT+1', label: 'GMT-1', offset: -60 },
  { value: 'UTC', label: 'GMT+0', offset: 0 },
  { value: 'Etc/GMT-1', label: 'GMT+1', offset: 60 },
  { value: 'Etc/GMT-2', label: 'GMT+2', offset: 120 },
  { value: 'Etc/GMT-3', label: 'GMT+3', offset: 180 },
  { value: 'Asia/Tehran', label: 'GMT+3:30', offset: 210 },
  { value: 'Etc/GMT-4', label: 'GMT+4', offset: 240 },
  { value: 'Asia/Kabul', label: 'GMT+4:30', offset: 270 },
  { value: 'Etc/GMT-5', label: 'GMT+5', offset: 300 },
  { value: 'Asia/Kolkata', label: 'GMT+5:30', offset: 330 },
  { value: 'Asia/Kathmandu', label: 'GMT+5:45', offset: 345 },
  { value: 'Etc/GMT-6', label: 'GMT+6', offset: 360 },
  { value: 'Asia/Yangon', label: 'GMT+6:30', offset: 390 },
  { value: 'Asia/Jakarta', label: 'WIB (GMT+7)', offset: 420 },
  { value: 'Asia/Makassar', label: 'WITA (GMT+8)', offset: 480 },
  { value: 'Australia/Eucla', label: 'GMT+8:45', offset: 525 },
  { value: 'Asia/Jayapura', label: 'WIT (GMT+9)', offset: 540 },
  { value: 'Asia/Tokyo', label: 'JST (GMT+9)', offset: 540 },
  { value: 'Australia/Darwin', label: 'GMT+9:30', offset: 570 },
  { value: 'Etc/GMT-10', label: 'GMT+10', offset: 600 },
  { value: 'Etc/GMT-11', label: 'GMT+11', offset: 660 },
  { value: 'Etc/GMT-12', label: 'GMT+12', offset: 720 },
  { value: 'Etc/GMT-13', label: 'GMT+13', offset: 780 },
  { value: 'Etc/GMT-14', label: 'GMT+14', offset: 840 },
]);

const TIMEZONE_ABBREVIATIONS = Object.freeze({
  WIB: 'Asia/Jakarta',
  WITA: 'Asia/Makassar',
  WIT: 'Asia/Jayapura',
});

/** @param {number} offset minutes east of UTC @returns {string} e.g. "GMT+7" */
function formatGmtOffset(offset) {
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  return `GMT${sign}${hours}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''}`;
}

/** @param {unknown} value @param {Date} [date] @returns {number} minutes east of UTC */
function timezoneOffsetMinutes(value, date = new Date()) {
  const zone = isValidTimezone(value) ? String(value).trim() : CONFIG.TIMEZONE;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      timeZoneName: 'longOffset',
    }).formatToParts(date);
    const name = parts.find((part) => part.type === 'timeZoneName')?.value ?? '';
    const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(name);
    if (!match) return 0;
    return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]));
  } catch {
    return 0;
  }
}

/** @param {unknown} value @param {Date} [date] @returns {string} e.g. "GMT+7" */
function timezoneOffsetLabel(value, date = new Date()) {
  return formatGmtOffset(timezoneOffsetMinutes(value, date));
}

/** Maps a GMT label or IANA name to the option's stored zone, if recognised. */
function timezoneFromLabel(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const abbreviation = /^(WIB|WITA|WIT)\b/i.exec(text);
  if (abbreviation) return TIMEZONE_ABBREVIATIONS[abbreviation[1].toUpperCase()];
  const match = /^(?:GMT|UTC)?\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?$/i.exec(text);
  if (match) {
    const offset = (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] ?? 0));
    return TIMEZONE_OPTIONS.find((option) => option.offset === offset)?.value ?? null;
  }
  const label = text.toUpperCase().replace(/\s+/g, '');
  return TIMEZONE_OPTIONS.find((option) => option.label.toUpperCase() === label)?.value ?? null;
}

/** @param {unknown} value @returns {string} the option value matching a zone's offset */
function timezoneOptionValue(value) {
  const zone = isValidTimezone(value) ? String(value).trim() : CONFIG.TIMEZONE;
  if (TIMEZONE_OPTIONS.some((option) => option.value === zone)) return zone;
  const offset = timezoneOffsetMinutes(zone);
  return TIMEZONE_OPTIONS.find((option) => option.offset === offset)?.value ?? zone;
}

/** @param {unknown} value @returns {string} a valid IANA zone, Asia/Jakarta when unsure */
function normalizeTimezone(value) {
  const text = String(value ?? '').trim();
  if (isValidTimezone(text)) return text;
  return timezoneFromLabel(text) ?? CONFIG.TIMEZONE;
}

/** The zone the current page formats dates in. Admin sets it from trip_settings. */
let displayTimezone = normalizeTimezone(CONFIG.TIMEZONE);

/** @param {unknown} value @returns {string} the zone actually in force */
function setDisplayTimezone(value) {
  displayTimezone = normalizeTimezone(value);
  return displayTimezone;
}

/** @returns {string} */
function getDisplayTimezone() {
  return displayTimezone;
}

const TIMEZONE_LABELS = Object.freeze({
  'Asia/Jakarta': 'WIB',
  'Asia/Pontianak': 'WIB',
  'Asia/Makassar': 'WITA',
  'Asia/Jayapura': 'WIT',
  'Asia/Tokyo': 'JST',
});

/** Short label shown after a formatted time: WIB/WITA/WIT, else the Intl short name. */
function timezoneLabel(timeZone = displayTimezone, date = new Date()) {
  if (TIMEZONE_LABELS[timeZone]) return TIMEZONE_LABELS[timeZone];
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'short',
    }).formatToParts(date);
    return parts.find((part) => part.type === 'timeZoneName')?.value || timeZone;
  } catch {
    return timeZone;
  }
}

const dateFormatterCache = new Map();

function dateFormatterFor(withTime, timeZone = displayTimezone) {
  const key = `${timeZone}|${withTime ? 'time' : 'date'}`;
  let formatter = dateFormatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(CONFIG.CURRENCY_LOCALE, {
      dateStyle: 'medium',
      ...(withTime ? { timeStyle: 'short' } : {}),
      timeZone,
    });
    dateFormatterCache.set(key, formatter);
  }
  return formatter;
}

/**
 * @param {string|number|Date|null|undefined} value
 * @param {{ withTime?: boolean, timeZone?: string }} [options]
 * @returns {string} e.g. "12 Des 2026, 20.00 WIB" or "—" when invalid
 */
function formatDateTimeId(value, options = {}) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const zone = normalizeTimezone(options.timeZone ?? displayTimezone);
  const withTime = options.withTime !== false;
  const formatted = dateFormatterFor(withTime, zone).format(date);
  return withTime ? `${formatted} ${timezoneLabel(zone, date)}` : formatted;
}

const zonedPartsFormatters = new Map();

/** @returns {{year:number, month:number, day:number, hour:number, minute:number}|null} */
function zonedParts(value, timeZone) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const zone = normalizeTimezone(timeZone);
  let formatter = zonedPartsFormatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    zonedPartsFormatters.set(zone, formatter);
  }
  const parts = formatter.formatToParts(date);
  const part = (type) => Number(parts.find((item) => item.type === type)?.value);
  const parsed = {
    year: part('year'),
    month: part('month'),
    day: part('day'),
    hour: part('hour'),
    minute: part('minute'),
  };
  return Object.values(parsed).every(Number.isFinite) ? parsed : null;
}

/**
 * The `datetime-local` value for an instant, in the configured zone. Using the
 * browser's local zone here made the form show a different wall clock from the
 * one the panel formats everywhere else.
 * @param {string|number|Date|null|undefined} value
 * @param {string} [timeZone]
 * @returns {string} "YYYY-MM-DDTHH:mm", or '' when invalid
 */
function toZonedDateTimeInput(value, timeZone = displayTimezone) {
  const parts = zonedParts(value, timeZone);
  if (!parts) return '';
  const pad = (number) => String(number).padStart(2, '0');
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}`;
}

/**
 * Parse a `datetime-local` wall clock as a time in the configured zone and
 * return the matching UTC instant. Returns null for a malformed value or a
 * local time that does not exist (a DST gap).
 * @param {unknown} value "YYYY-MM-DDTHH:mm"
 * @param {string} [timeZone]
 * @returns {string|null} ISO timestamp
 */
function fromZonedDateTimeInput(value, timeZone = displayTimezone) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const [, year, month, day, hour, minute] = match.map(Number);
  const desired = Date.UTC(year, month - 1, day, hour, minute);
  const zone = normalizeTimezone(timeZone);

  let actual = desired;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = zonedParts(actual, zone);
    if (!parts) return null;
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    const next = desired - (asUtc - actual);
    if (next === actual) break;
    actual = next;
  }

  const check = zonedParts(actual, zone);
  if (!check
    || check.year !== year || check.month !== month || check.day !== day
    || check.hour !== hour || check.minute !== minute) {
    return null;
  }
  return new Date(actual).toISOString();
}

const dayIndexFormatters = new Map();

/**
 * The calendar day number in the display timezone. Comparing these instead of
 * elapsed milliseconds is what makes "hari ini" and "besok" mean the day the
 * buyer sees in the trip's zone, not a rolling 24-hour window.
 * @param {number} timestamp epoch milliseconds
 * @param {string} [timeZone] IANA zone; defaults to the page's display zone
 * @returns {number|null}
 */
function zonedDayIndex(timestamp, timeZone = displayTimezone) {
  if (!Number.isFinite(timestamp)) return null;
  const zone = normalizeTimezone(timeZone);
  let formatter = dayIndexFormatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dayIndexFormatters.set(zone, formatter);
  }
  const parts = formatter.formatToParts(new Date(timestamp));
  const part = (type) => Number(parts.find((item) => item.type === type)?.value);
  const year = part('year');
  const month = part('month');
  const day = part('day');
  if (![year, month, day].every(Number.isFinite)) return null;
  return Date.UTC(year, month - 1, day) / 86_400_000;
}

/**
 * Human-friendly distance to a deadline in the display timezone's calendar
 * days: "Berakhir hari ini", "Berakhir besok", or "Tersisa 3 hari".
 * @param {string|number|Date|null|undefined} value
 * @param {number} [now] epoch milliseconds, injectable for tests
 * @returns {string}
 */
function formatRelativeDays(value, now = Date.now()) {
  if (!value) return '';
  const target = new Date(value).getTime();
  const current = new Date(now).getTime();
  if (!Number.isFinite(target) || !Number.isFinite(current)) return '';
  if (target <= current) return 'Sudah berakhir';

  const targetDay = zonedDayIndex(target);
  const currentDay = zonedDayIndex(current);
  if (targetDay === null || currentDay === null) return '';

  const days = targetDay - currentDay;
  if (days <= 0) return 'Berakhir hari ini';
  if (days === 1) return 'Berakhir besok';
  return `Tersisa ${days} hari`;
}

/**
 * Remaining time in hours/minutes (or days/hours for long windows), e.g.
 * "3 jam 15 menit lagi". Empty once the deadline has passed.
 * @param {string|number|Date|null|undefined} value
 * @param {number} [now] epoch milliseconds, injectable for tests
 * @returns {string}
 */
function formatCountdown(value, now = Date.now()) {
  if (!value) return '';
  const target = new Date(value).getTime();
  const current = new Date(now).getTime();
  if (!Number.isFinite(target) || !Number.isFinite(current) || target <= current) return '';

  const totalMinutes = Math.max(1, Math.ceil((target - current) / 60_000));
  if (totalMinutes < 60) return `${totalMinutes} menit lagi`;

  const totalHours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (totalHours < 24) {
    return minutes === 0 ? `${totalHours} jam lagi` : `${totalHours} jam ${minutes} menit lagi`;
  }

  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours === 0 ? `${days} hari lagi` : `${days} hari ${hours} jam lagi`;
}

/**
 * The banner's countdown line. Keeps the day label, and adds the finer
 * countdown once the deadline is today or tomorrow.
 * @param {string|number|Date|null|undefined} value
 * @param {number} [now] epoch milliseconds, injectable for tests
 * @returns {string}
 */
function formatTripCountdown(value, now = Date.now()) {
  const relative = formatRelativeDays(value, now);
  if (!relative || relative === 'Sudah berakhir') return relative;

  const countdown = formatCountdown(value, now);
  if (!countdown) return relative;
  return relative === 'Berakhir hari ini' || relative === 'Berakhir besok'
    ? `${relative} · ${countdown}`
    : relative;
}

/**
 * Whether the trip takes new orders right now. Mirrors the check in
 * `submit_jastip_order()`: the switch must be on and the scheduled close must
 * not have passed. The boundary counts as closed, exactly like the SQL
 * (`close_date <= now()`).
 * @param {{is_open?: boolean, close_date?: string|null}|null|undefined} trip
 * @param {number} [now] epoch milliseconds, injectable for tests
 * @returns {boolean}
 */
function isTripAccepting(trip, now = Date.now()) {
  if (!trip || trip.is_open !== true) return false;
  if (!trip.close_date) return true;
  const closesAt = new Date(trip.close_date).getTime();
  return Number.isFinite(closesAt) ? closesAt > now : true;
}

/**
 * Why ordering is closed, so the banner and the admin pill can say it plainly.
 * @returns {'switch'|'schedule'|'unknown'|null} null when the trip is open
 */
function tripClosedBy(trip, now = Date.now()) {
  if (!trip) return 'unknown';
  if (isTripAccepting(trip, now)) return null;
  return trip.is_open === true ? 'schedule' : 'switch';
}

/**
 * Milliseconds until the scheduled close, or null when there is none or it has
 * already passed.
 * @returns {number|null}
 */
function msUntilTripClose(trip, now = Date.now()) {
  const closesAt = new Date(trip?.close_date ?? NaN).getTime();
  if (!Number.isFinite(closesAt)) return null;
  const ms = closesAt - now;
  return ms > 0 ? ms : null;
}

/**
 * One trip as one line of text. Two trips to the same city must stay
 * distinguishable, so the close date (or the start date when no deadline is
 * set) is part of the label.
 * @param {{ city?: string, close_date?: string, created_at?: string }} trip
 * @returns {string} e.g. "Bandung · tutup 12 Des 2026"
 */
function tripLabel(trip) {
  const city = String(trip?.city ?? '').trim() || 'Trip tanpa lokasi';
  const zone = trip?.timezone || undefined;
  if (trip?.close_date) {
    const stamp = formatDateTimeId(trip.close_date, { withTime: false, timeZone: zone });
    return stamp === '—' ? city : `${city} · tutup ${stamp}`;
  }
  if (trip?.created_at) {
    const stamp = formatDateTimeId(trip.created_at, { withTime: false, timeZone: zone });
    return stamp === '—' ? city : `${city} · mulai ${stamp}`;
  }
  return city;
}

/**
 * A short label for pickers and the Trips list. It is a visual aid, not a key:
 * two trips can still share a city and a month, but the city name alone makes a
 * long dropdown much harder to scan.
 * @param {{ city?: string, close_date?: string, created_at?: string }} trip
 * @returns {string} e.g. "YOG-2027-01"
 */
function tripCode(trip) {
  const city = String(trip?.city ?? '').trim();
  const words = city.split(/\s+/).filter(Boolean);
  const initials = (words.length > 1
    ? words.map((word) => word[0] ?? '').join('').slice(0, 3)
    : (words[0] ?? '').slice(0, 3)
  ).toUpperCase() || 'TRIP';
  const stamp = trip?.close_date || trip?.created_at;
  const date = stamp ? new Date(stamp) : null;
  if (!date || Number.isNaN(date.getTime())) return initials;
  const zone = normalizeTimezone(trip?.timezone || getDisplayTimezone());
  try {
    const month = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
    }).format(date);
    return `${initials}-${month}`;
  } catch {
    return initials;
  }
}

/**
 * What is still available after the admin changes a product's per-trip
 * allowance. "Capacity" is what they can bring per trip; "available" is what is
 * left of it. Raising the allowance by 5 adds 5 available; lowering it by 5
 * takes 5 away, never below zero.
 * @param {number} available what is left now
 * @param {number} previousCapacity the allowance before the edit
 * @param {number} nextCapacity the allowance the admin typed
 * @returns {number} whole units
 */
function quotaAvailableForCapacity(available, previousCapacity, nextCapacity) {
  const left = Math.max(0, Math.trunc(Number(available) || 0));
  const before = Math.max(0, Math.trunc(Number(previousCapacity) || 0));
  const after = Math.max(0, Math.trunc(Number(nextCapacity) || 0));
  return Math.max(0, left + (after - before));
}

/**
 * Allows only http(s) image sources. Blocks javascript:, data:, and garbage.
 * @param {unknown} value
 * @returns {string} empty string when the URL is unusable
 */
function safeImageUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw, window.location.href);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
  } catch (error) {
    /* malformed URL — fall through to the placeholder */
  }
  return '';
}

/**
 * Copies text to the clipboard. The async API needs a secure context, so a
 * plain-http origin or an older Safari falls back to a throwaway textarea.
 * @param {unknown} text
 * @returns {Promise<boolean>} true when the browser accepted the copy
 */
async function copyTextToClipboard(text) {
  const value = String(text ?? '');
  if (!value) return false;

  try {
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch (error) {
    /* permission denied — try the textarea path before giving up */
  }

  const field = document.createElement('textarea');
  field.value = value;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.top = '-1000px';
  document.body.append(field);
  field.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch (error) {
    copied = false;
  }
  field.remove();
  return copied;
}

/** `qris-bca-1234567890` — no extension: downloadQrImage picks one from the MIME type. */
function qrDownloadName(label) {
  const slug = String(label ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `qris-${slug || 'pembayaran'}`;
}

const QR_IMAGE_EXTENSIONS = Object.freeze({
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
});

/**
 * Saves a payment QR image to disk. The `payment-assets` bucket is
 * cross-origin, where the `download` attribute on a remote URL is ignored, so
 * the bytes are fetched as a Blob and saved from an object URL. A failed fetch
 * (offline, blocked CORS, expired object) opens the image in a new tab: the
 * buyer can still save it, and a screenshot stays possible either way.
 * @param {unknown} url
 * @param {unknown} label used for the file name
 * @returns {Promise<'downloaded'|'opened'|'failed'>}
 */
async function downloadQrImage(url, label) {
  const src = safeImageUrl(url);
  if (!src) return 'failed';

  try {
    const response = await fetch(src, { mode: 'cors', credentials: 'omit' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    if (!blob.size) throw new Error('empty image');

    const extension = QR_IMAGE_EXTENSIONS[String(blob.type).toLowerCase()] ?? 'png';
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = `${qrDownloadName(label)}.${extension}`;
    link.rel = 'noopener';
    document.body.append(link);
    link.click();
    link.remove();
    // Revoking immediately can cancel the save in Safari.
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
    return 'downloaded';
  } catch (error) {
    const opened = window.open(src, '_blank', 'noopener');
    return opened ? 'opened' : 'failed';
  }
}

/**
 * Paints the admin-editable footer line. Blank or missing renders nothing: the
 * element stays hidden rather than falling back to a hard-coded sentence.
 * Shared by index.html and cek.html so the two footers cannot drift.
 * @param {unknown} value trip_settings.footer_tagline
 */
function renderFooterTagline(value) {
  const el = document.getElementById('footer-tagline');
  if (!el) return;
  const text = String(value ?? '').trim();
  el.textContent = text;
  el.classList.toggle('hidden', !text);
}

/* ----------------------------------------------------------------------------
 * Branding & theme
 *   One admin-editable bundle (trip_settings.branding jsonb) drives the site
 *   name, title template, meta tags, header brand, banner label, footer brand,
 *   logo/favicon and colour preset. normalizeBranding() is the single source of
 *   truth for shapes and limits — the admin validates with it before saving and
 *   the storefront sanitises with it on read.
 *
 *   Colours are Tailwind `brand` stops. The pages map `brand-N` to
 *   `rgb(var(--brand-N) / <alpha-value>)`, so a preset is applied by setting ten
 *   CSS variables; that keeps opacity utilities (`bg-brand-700/90`) working.
 * ------------------------------------------------------------------------- */

const THEMES = Object.freeze({
  teal: {
    label: 'Teal',
    hint: 'Default — segar dan netral',
    colors: {
      50: '#eef7f6', 100: '#d6ecea', 200: '#b0dad7', 300: '#7fc0bc',
      400: '#4f9f9b', 500: '#2f827f', 600: '#226866', 700: '#1d5352',
      800: '#1a4342', 900: '#173938',
    },
  },
  terracotta: {
    label: 'Terracotta',
    hint: 'Hangat, cocok untuk kuliner',
    colors: {
      50: '#fdf5f0', 100: '#fae7da', 200: '#f4cbb2', 300: '#eca786',
      400: '#e07f56', 500: '#c2542b', 600: '#a8431f', 700: '#8a3517',
      800: '#712b15', 900: '#5c2413',
    },
  },
  navy: {
    label: 'Navy',
    hint: 'Klasik dan tepercaya',
    colors: {
      50: '#f2f5fb', 100: '#e2e9f6', 200: '#c3d2ec', 300: '#9bb4dd',
      400: '#6d90ca', 500: '#4a70b3', 600: '#38589a', 700: '#2d477c',
      800: '#263a63', 900: '#1f2f50',
    },
  },
  berry: {
    label: 'Berry',
    hint: 'Plum, berani dan feminin',
    colors: {
      50: '#fdf2f8', 100: '#fce7f3', 200: '#fbcfe8', 300: '#f9a8d4',
      400: '#ec4899', 500: '#db2777', 600: '#be185d', 700: '#9d174d',
      800: '#831843', 900: '#500724',
    },
  },
  indigo: {
    label: 'Indigo',
    hint: 'Royal dan modern',
    colors: {
      50: '#eef2ff', 100: '#e0e7ff', 200: '#c7d2fe', 300: '#a5b4fc',
      400: '#818cf8', 500: '#4f46e5', 600: '#4338ca', 700: '#3730a3',
      800: '#312e81', 900: '#1e1b4b',
    },
  },
  charcoal: {
    label: 'Charcoal',
    hint: 'Netral gelap, minimalis',
    colors: {
      50: '#f8fafc', 100: '#f1f5f9', 200: '#e2e8f0', 300: '#cbd5e1',
      400: '#94a3b8', 500: '#475569', 600: '#334155', 700: '#1e293b',
      800: '#0f172a', 900: '#020617',
    },
  },
  crimson: {
    label: 'Crimson',
    hint: 'Merah ruby, tegas dan berani',
    colors: {
      50: '#fef2f2', 100: '#fee2e2', 200: '#fecaca', 300: '#fca5a5',
      400: '#e04747', 500: '#c81e1e', 600: '#b01717', 700: '#991212',
      800: '#7f1111', 900: '#650e0e',
    },
  },
  forest: {
    label: 'Forest',
    hint: 'Hijau botani, segar dan alami',
    colors: {
      50: '#f0fdf4', 100: '#dcfce7', 200: '#bbf7d0', 300: '#86efac',
      400: '#2fa85f', 500: '#15803d', 600: '#0f6b34', 700: '#0b5629',
      800: '#084a24', 900: '#06391c',
    },
  },
});

const DEFAULT_THEME = 'teal';

/** Presets that were removed keep their old look instead of resetting to teal. */
const THEME_ALIASES = Object.freeze({ amber: 'terracotta' });

const BRANDING_LIMITS = Object.freeze({
  site_name: 60,
  header_subtitle: 40,
  title_template: 120,
  meta_description: 300,
  meta_keywords: 300,
  banner_label: 60,
  footer_brand: 60,
  invoice_note: 500,
});

const DEFAULT_BRANDING = Object.freeze({
  site_name: 'Jastip Lokal Indonesia',
  header_subtitle: 'Indonesia',
  title_template: 'Jastip {city} — {site}',
  meta_description:
    'Jastip Lokal Indonesia — titip beli oleh-oleh, kuliner, fashion, dan kerajinan ' +
    'langsung dari lokasi tujuan. Pilih DP 50% atau bayar lunas.',
  meta_keywords: 'jastip, jastip lokal, titip beli, oleh-oleh, kuliner, fashion, kerajinan',
  header_icon: 'fa-solid fa-bag-shopping',
  logo_url: '',
  banner_icon: 'fa-solid fa-plane-departure',
  banner_label: 'Jastip Spesial',
  footer_brand: 'Jastip Lokal Indonesia',
  invoice_note: 'Komplain kerusakan atau kekurangan barang wajib menyertakan video unboxing '
    + 'tanpa jeda sejak paket masih tersegel.',
  theme: DEFAULT_THEME,
});

/**
 * @param {unknown} value a preset key
 * @returns {string} a known preset key, defaulting to DEFAULT_THEME
 */
function normalizeTheme(value) {
  const key = String(value ?? '').trim();
  const resolved = Object.prototype.hasOwnProperty.call(THEME_ALIASES, key) ? THEME_ALIASES[key] : key;
  return Object.prototype.hasOwnProperty.call(THEMES, resolved) ? resolved : DEFAULT_THEME;
}

/**
 * Restricts an admin-entered Font Awesome class list to a style + one icon.
 * Returns '' when the value is not a plausible icon class, so a junk value
 * never reaches `classList`/`className`.
 * @param {unknown} value e.g. "fa-solid fa-plane-departure"
 * @returns {string} normalised class list, or ''
 */
function sanitizeFaClass(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const parts = raw.split(/\s+/).filter(Boolean);
  if (!parts.length || parts.length > 3) return '';
  const styles = new Set(['fa-solid', 'fa-regular', 'fa-brands', 'fa-light', 'fa-thin', 'fa-duotone']);
  let style = '';
  let icon = '';
  for (const part of parts) {
    if (!/^fa-[a-z0-9-]{1,40}$/.test(part)) return '';
    if (styles.has(part)) {
      if (style) return '';
      style = part;
    } else {
      if (icon) return '';
      icon = part;
    }
  }
  if (!icon) return '';
  return `${style || 'fa-solid'} ${icon}`;
}

/** "#1d5352" -> "29 83 82" for `rgb(var(--brand-N) / <alpha-value>)`. */
function hexToRgbTriplet(hex) {
  const raw = String(hex ?? '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(raw)) return '';
  return `${parseInt(raw.slice(0, 2), 16)} ${parseInt(raw.slice(2, 4), 16)} ${parseInt(raw.slice(4, 6), 16)}`;
}

/**
 * Coerces whatever is stored in trip_settings.branding into a complete,
 * bounded object. Structural fields (site name, icons, title) fall back to
 * defaults when blank; optional fields (logo, meta, footer brand, invoice note)
 * honour an explicit blank so the admin can clear them.
 * @param {unknown} raw
 * @returns {object}
 */
function normalizeBranding(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const has = (key) => Object.prototype.hasOwnProperty.call(src, key);
  const text = (key, max) => String(src[key] ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
  // Line breaks are the point of the invoice note, so this variant keeps them.
  const multiline = (key, max) => String(src[key] ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max)
    .trim();
  const structural = (key, max, fallback) => text(key, max) || fallback;
  const optional = (key, max, fallback) => (has(key) ? text(key, max) : fallback);

  return {
    site_name: structural('site_name', BRANDING_LIMITS.site_name, DEFAULT_BRANDING.site_name),
    header_subtitle: structural('header_subtitle', BRANDING_LIMITS.header_subtitle, DEFAULT_BRANDING.header_subtitle),
    title_template: structural('title_template', BRANDING_LIMITS.title_template, DEFAULT_BRANDING.title_template),
    meta_description: optional('meta_description', BRANDING_LIMITS.meta_description, DEFAULT_BRANDING.meta_description),
    meta_keywords: optional('meta_keywords', BRANDING_LIMITS.meta_keywords, DEFAULT_BRANDING.meta_keywords),
    header_icon: sanitizeFaClass(src.header_icon) || DEFAULT_BRANDING.header_icon,
    logo_url: safeImageUrl(src.logo_url),
    banner_icon: sanitizeFaClass(src.banner_icon) || DEFAULT_BRANDING.banner_icon,
    banner_label: structural('banner_label', BRANDING_LIMITS.banner_label, DEFAULT_BRANDING.banner_label),
    footer_brand: optional('footer_brand', BRANDING_LIMITS.footer_brand, DEFAULT_BRANDING.footer_brand),
    invoice_note: has('invoice_note')
      ? multiline('invoice_note', BRANDING_LIMITS.invoice_note)
      : DEFAULT_BRANDING.invoice_note,
    theme: normalizeTheme(src.theme),
  };
}

/**
 * Builds the document title from the admin's template. `{site}` is the site
 * name; `{city}` is the active trip city. Without a city the `{city}` form
 * collapses to the static tagline instead of leaving a dangling placeholder.
 * @param {unknown} branding
 * @param {unknown} city
 * @returns {string}
 */
function buildBrandTitle(branding, city) {
  const b = normalizeBranding(branding);
  const cityText = String(city ?? '').trim();
  if (cityText) {
    return b.title_template
      .replace(/\{city\}/g, cityText)
      .replace(/\{site\}/g, b.site_name)
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (b.title_template.includes('{city}')) {
    return `${b.site_name} — Titip Beli dari Lokasi Tujuan`;
  }
  return b.title_template.replace(/\{site\}/g, b.site_name).trim();
}

/**
 * Applies a colour preset by setting the `--brand-N` CSS variables (space
 * separated RGB) and the `theme-color` meta. Caches the resolved variables so
 * the next page can paint them before the async settings load.
 * @param {unknown} value preset key
 * @returns {string} the applied preset key
 */
function applyTheme(value) {
  const key = normalizeTheme(value);
  const palette = THEMES[key];
  if (typeof document === 'undefined') return key;

  const root = document.documentElement;
  const vars = {};
  for (const [stop, hex] of Object.entries(palette.colors)) {
    const triplet = hexToRgbTriplet(hex);
    if (!triplet) continue;
    const prop = `--brand-${stop}`;
    vars[prop] = triplet;
    root.style.setProperty(prop, triplet);
  }

  const themeColor = palette.colors['700'] || palette.colors['600'];
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && themeColor) meta.setAttribute('content', themeColor);

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('jastip.theme.v1', JSON.stringify({ name: key, vars, themeColor }));
    }
  } catch (error) {
    /* private mode / storage disabled — the theme still applies this load */
  }
  return key;
}

/**
 * Favicon href: the uploaded logo when it is a safe http(s) URL, otherwise a
 * generated letter-mark SVG in the preset colour. The FA icon cannot be a
 * favicon without rendering the webfont, so the letter mark is the fallback.
 * @param {unknown} branding
 * @returns {string}
 */
function faviconHref(branding) {
  const b = normalizeBranding(branding);
  const logo = safeImageUrl(b.logo_url);
  if (logo) return logo;
  const match = b.site_name.match(/[A-Za-z0-9]/);
  const initial = (match ? match[0] : 'J').toUpperCase();
  const color = THEMES[b.theme]?.colors?.['600'] || THEMES[DEFAULT_THEME].colors['600'];
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">` +
    `<rect width="64" height="64" rx="14" fill="${color}"/>` +
    `<text x="32" y="43" font-family="system-ui,-apple-system,Segoe UI,sans-serif" ` +
    `font-size="34" font-weight="700" text-anchor="middle" fill="#ffffff">${initial}</text>` +
    `</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * Paints the admin-editable brand across a buyer page. Every value is written
 * with textContent / classList / a validated URL — never innerHTML. Safe to
 * call on a page that does not carry a given hook.
 * @param {unknown} value trip_settings.branding
 * @param {{ city?: string, meta?: boolean, title?: boolean }} [options]
 * @returns {object} the normalised branding that was applied
 */
function applyBranding(value, options = {}) {
  const b = normalizeBranding(value);
  if (typeof document === 'undefined') return b;

  applyTheme(b.theme);

  const nameEl = document.getElementById('brand-name');
  if (nameEl) nameEl.textContent = b.site_name;

  const subEl = document.getElementById('brand-subtitle');
  if (subEl) {
    subEl.textContent = b.header_subtitle;
    subEl.classList.toggle('hidden', !b.header_subtitle);
  }

  const iconEl = document.getElementById('brand-icon');
  const logoEl = document.getElementById('brand-logo');
  const logoUrl = safeImageUrl(b.logo_url);
  if (logoEl) {
    if (logoUrl) {
      logoEl.setAttribute('src', logoUrl);
      logoEl.setAttribute('alt', b.site_name);
      logoEl.classList.remove('hidden');
      iconEl?.classList.add('hidden');
    } else {
      logoEl.removeAttribute('src');
      logoEl.setAttribute('alt', '');
      logoEl.classList.add('hidden');
      iconEl?.classList.remove('hidden');
    }
  }
  if (iconEl && !logoUrl) {
    iconEl.className = b.header_icon;
    iconEl.setAttribute('aria-hidden', 'true');
  }

  const bannerIcon = document.getElementById('banner-icon');
  if (bannerIcon) {
    bannerIcon.className = b.banner_icon;
    bannerIcon.setAttribute('aria-hidden', 'true');
  }
  const bannerLabel = document.getElementById('banner-label');
  if (bannerLabel) bannerLabel.textContent = b.banner_label;

  const footerBrand = document.getElementById('footer-brand');
  if (footerBrand) {
    footerBrand.textContent = b.footer_brand;
    footerBrand.classList.toggle('hidden', !b.footer_brand);
  }

  const favicon = document.querySelector('link[rel="icon"]');
  const href = faviconHref(b);
  if (href) {
    if (favicon) favicon.setAttribute('href', href);
    else {
      const link = document.createElement('link');
      link.rel = 'icon';
      link.setAttribute('href', href);
      document.head.append(link);
    }
  }

  if (options.meta !== false) {
    const setMeta = (name, content) => {
      let el = document.querySelector(`meta[name="${name}"]`);
      if (!content) {
        if (el) el.remove();
        return;
      }
      if (!el) {
        el = document.createElement('meta');
        el.setAttribute('name', name);
        document.head.append(el);
      }
      el.setAttribute('content', content);
    };
    setMeta('description', b.meta_description);
    setMeta('keywords', b.meta_keywords);
  }

  if (options.title !== false) {
    document.title = buildBrandTitle(b, options.city);
  }

  return b;
}

/**
 * Normalises an Indonesian phone number to the wa.me format (62…, digits only).
 * "0812-3456-7890" -> "6281234567890"
 * @param {unknown} value
 * @returns {string} empty string when there is nothing usable
 */
function normalizePhoneId(value) {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  else if (digits.startsWith('8')) digits = `62${digits}`;
  return digits;
}

/**
 * Indonesian mobile number in 08…, 628…, or +628… form.
 * @param {unknown} value
 * @returns {boolean}
 */
function isValidWaNumber(value) {
  const digits = String(value ?? '').replace(/[\s().-]/g, '');
  return /^(?:\+62|62|0)8[1-9]\d{6,10}$/.test(digits);
}

/**
 * Down payment in whole Rupiah, rounded UP to the nearest hundred so the
 * customer never under-pays. Mirrors submit_jastip_order() exactly.
 * @param {number} total
 * @param {number} dpPercentage
 * @returns {number}
 */
function calcDp(total, dpPercentage) {
  const amount = Math.max(0, Math.trunc(Number(total) || 0));
  const pct = clampInt(dpPercentage, 0, 100);
  if (amount === 0 || pct === 0) return 0;
  // Same expression as submit_jastip_order(): ceil((total * pct) / 10000) * 100.
  // Truncating first would disagree with the server for totals under Rp 200.
  const rounded = Math.ceil((amount * pct) / 10000) * 100;
  return Math.min(rounded, amount);
}

/**
 * Amount the customer pays up front: 50% for a DP order, everything for a full
 * payment. Mirrors submit_jastip_order() so the quote equals the stored amount.
 * @param {number} total
 * @param {string} scheme  PAYMENT.DP or PAYMENT.FULL
 * @returns {number}
 */
function calcAmountDue(total, scheme) {
  const amount = Math.max(0, Math.trunc(Number(total) || 0));
  if (scheme === PAYMENT.FULL) return amount;
  return calcDp(amount, PAYMENT.DP_PERCENTAGE);
}

/**
 * Integer Rupiah total of additional-fee rows ({label, amount}). Unknown or
 * negative values count as zero; money never becomes a float here.
 * @param {Array<{amount?: number|string}>} [fees]
 * @returns {number}
 */
function sumAdditionalFees(fees) {
  return (Array.isArray(fees) ? fees : []).reduce((sum, fee) => (
    sum + Math.max(0, Math.trunc(Number(fee?.amount) || 0))
  ), 0);
}

/**
 * One invoice model for the admin panel and cek.html. Everything is derived
 * from the line rows, so the printed bill cannot disagree with the order row.
 * A pre-0.25 lookup payload has no unit prices: `priced` is false and the
 * totals fall back to the stored order amounts.
 *
 * The site name and footer note come from the branding bundle, so the invoice
 * heading follows the Tampilan tab instead of a hard-coded brand.
 * @param {object} order
 * @param {{items?: object[], fees?: object[],
 *          productName?: (id: string) => string, includeCustomer?: boolean,
 *          branding?: object}} [options]
 * @returns {object}
 */
function invoiceSummary(order, options = {}) {
  const items = Array.isArray(options.items) ? options.items : [];
  const fees = Array.isArray(options.fees) ? options.fees : [];
  const branding = normalizeBranding(options.branding);
  const productName = typeof options.productName === 'function'
    ? options.productName
    : (id) => String(id ?? '');
  const scheme = order?.payment_scheme === PAYMENT.FULL ? PAYMENT.FULL : PAYMENT.DP;
  const paymentChannel = normalizePaymentChannel(
    order?.payment_channel ?? options.paymentChannel
  );
  const status = String(order?.status ?? '');
  const timeZone = normalizeTimezone(
    order?.trip_timezone ?? options.timeZone ?? getDisplayTimezone()
  );
  const priced = items.some((item) => (
    item && (item.price !== undefined || item.price_at_purchase !== undefined)
  ));

  let itemsTotal = 0;
  let jastipTotal = 0;
  const lines = items.map((item) => {
    const quantity = Math.max(0, Math.trunc(Number(item.quantity) || 0));
    const price = Math.max(0, Math.trunc(Number(item.price ?? item.price_at_purchase) || 0));
    const fee = Math.max(0, Math.trunc(Number(item.fee ?? item.fee_at_purchase) || 0));
    const name = String(item.name ?? productName(item.product_id) ?? 'Produk');
    const lineTotal = quantity * (price + fee);
    itemsTotal += quantity * price;
    jastipTotal += quantity * fee;
    return { name, quantity, price, fee, lineTotal, notes: item.notes ?? null };
  });

  const feeLines = fees.map((fee) => ({
    label: String(fee?.label ?? '').trim() || 'Biaya tambahan',
    amount: Math.max(0, Math.trunc(Number(fee?.amount) || 0)),
  }));
  const feesTotal = sumAdditionalFees(feeLines);
  const storedTotal = Math.max(0, Math.trunc(Number(order?.total_amount) || 0));
  const total = priced ? itemsTotal + jastipTotal + feesTotal : storedTotal;
  // Settlement collects the balance, so a settled bill reads as fully paid even
  // though dp_amount still records only the deposit.
  const settled = order?.settled === true || Boolean(order?.settled_at);
  const paid = settled ? total : Math.max(0, Math.trunc(Number(order?.dp_amount) || 0));
  const remaining = settled
    ? 0
    : order?.remaining_amount === undefined || order?.remaining_amount === null
      ? Math.max(0, total - paid)
      : Math.max(0, Math.trunc(Number(order.remaining_amount) || 0));
  const showRemaining = hasOutstandingBalance({
    status, remaining_amount: remaining, settled,
  });
  const paidLabel = settled
    ? 'Dibayar (lunas)'
    : status === 'PENDING_DP'
      ? (scheme === PAYMENT.FULL ? 'Tagihan penuh' : 'Tagihan DP')
      : status === 'CANCELLED'
        ? (scheme === PAYMENT.FULL ? 'Nilai pembayaran' : 'Nilai DP')
        : (scheme === PAYMENT.FULL ? 'Dibayar (lunas)' : 'Dibayar (DP)');

  return {
    code: String(order?.order_code ?? ''),
    status,
    cancelled: status === 'CANCELLED',
    scheme,
    statusText: statusLabel(status, scheme),
    schemeText: scheme === PAYMENT.FULL ? 'Pembayaran penuh' : 'DP 50%',
    paymentChannel,
    paymentChannelText: paymentChannel ? formatPaymentChannel(paymentChannel) : '',
    paymentChannelInstructions: paymentChannel ? paymentChannelInstructions(paymentChannel) : '',
    paymentChannelKind: paymentChannel?.kind ?? '',
    siteName: branding.site_name,
    invoiceNote: branding.invoice_note,
    timeZone,
    createdAt: order?.created_at ?? null,
    tripCity: String(order?.trip_city ?? '').trim(),
    customerName: String(order?.customer_name ?? '').trim(),
    customerWa: String(order?.customer_wa ?? '').trim(),
    shippingAddress: String(order?.shipping_address ?? '').trim(),
    courier: String(order?.courier ?? '').trim(),
    includeCustomer: options.includeCustomer === true,
    priced,
    lines,
    feeLines,
    itemsTotal,
    jastipTotal,
    feesTotal,
    total,
    storedTotal,
    paid,
    paidLabel,
    showRemaining,
    remaining,
    settled,
    settledAt: order?.settled_at ?? null,
  };
}

/**
 * Plain-text invoice for Web Share, the clipboard and WhatsApp. Contains no
 * markup, so it is safe in a wa.me `text=` parameter.
 * @param {ReturnType<typeof invoiceSummary>} summary
 * @returns {string}
 */
function invoiceText(summary) {
  const out = [`INVOICE ${summary.siteName || 'Jastip Lokal'}`, `Kode: ${summary.code || '—'}`];
  if (summary.createdAt) out.push(`Tanggal: ${formatDateTimeId(summary.createdAt, { timeZone: summary.timeZone })}`);
  if (summary.tripCity) out.push(`Trip: ${summary.tripCity}`);
  if (summary.includeCustomer && summary.customerName) {
    out.push(`Pemesan: ${summary.customerName}`);
  }
  if (summary.courier) out.push(`Kurir: ${summary.courier}`);

  out.push('', 'Produk:');
  if (summary.lines.length === 0) {
    out.push('- —');
  } else {
    summary.lines.forEach((line) => {
      if (summary.priced) {
        out.push(`- ${line.name} ${line.quantity} x ${formatRupiah(line.price + line.fee)} = ${formatRupiah(line.lineTotal)}`);
      } else {
        out.push(`- ${line.name} x ${line.quantity}`);
      }
    });
  }

  if (summary.feeLines.length > 0) {
    out.push('', 'Biaya tambahan:');
    summary.feeLines.forEach((fee) => out.push(`- ${fee.label}: ${formatRupiah(fee.amount)}`));
  }

  if (summary.priced) {
    out.push('', `Subtotal produk: ${formatRupiah(summary.itemsTotal)}`);
    out.push(`Biaya jastip: ${formatRupiah(summary.jastipTotal)}`);
    out.push(`Biaya tambahan: ${formatRupiah(summary.feesTotal)}`);
  }
  out.push(`Total: ${formatRupiah(summary.total)}`);
  out.push(`Skema: ${summary.schemeText}`);
  if (summary.paymentChannelText) out.push(`Metode: ${summary.paymentChannelText}`);
  if (summary.paymentChannelKind === PAYMENT_CHANNEL_KINDS.QRIS && summary.paymentChannel?.qrImageUrl) {
    out.push(`Gambar QRIS: ${summary.paymentChannel.qrImageUrl}`);
  }
  out.push(`${summary.paidLabel}: ${formatRupiah(summary.paid)}`);
  if (summary.settled && summary.settledAt) {
    out.push(`Lunas pada: ${formatDateTimeId(summary.settledAt, { timeZone: summary.timeZone })}`);
  }
  if (summary.showRemaining) out.push(`Sisa: ${formatRupiah(summary.remaining)}`);
  // The status is left off on purpose: the bill shows what is owed, not the
  // workflow. A voided order still needs to say so.
  if (summary.cancelled) out.push('', 'DIBATALKAN — invoice ini tidak berlaku.');
  if (summary.invoiceNote) out.push('', summary.invoiceNote);
  return out.join('\n');
}

/**
 * Order status wording, shared by the admin panel and the "Cek pesanan" page so
 * the two can never describe the same order differently.
 * Must mirror the CHECK constraint on public.orders.status.
 */
const ORDER_STATUS_LABELS = Object.freeze({
  PENDING_DP: 'Menunggu DP',
  DP_PAID: 'DP Dikonfirmasi',
  PURCHASED: 'Barang Dibeli',
  DISIAPKAN: 'Disiapkan',
  SHIPPED: 'Dikirim',
  COMPLETED: 'Selesai',
  CANCELLED: 'Dibatalkan',
});

/**
 * A full-payment order has no deposit step, so its two payment statuses read
 * differently. Only the wording changes — the stored enum stays the same, so no
 * migration is needed and both schemes walk the same workflow.
 * @param {string} status
 * @param {string} scheme  'DP' | 'FULL'
 * @returns {string}
 */
const statusLabel = (status, scheme) => {
  if (scheme === 'FULL') {
    if (status === 'PENDING_DP') return 'Menunggu Pembayaran';
    if (status === 'DP_PAID') return 'Lunas';
  }
  return ORDER_STATUS_LABELS[status] ?? String(status ?? '');
};

/** Neutral wording, for controls that list both schemes at once. */
const ORDER_STATUS_SHORT = Object.freeze({
  PENDING_DP: 'Menunggu bayar',
  DP_PAID: 'Dibayar',
  PURCHASED: 'Dibeli',
  DISIAPKAN: 'Disiapkan',
  SHIPPED: 'Dikirim',
  COMPLETED: 'Selesai',
  CANCELLED: 'Dibatalkan',
});

/**
 * The forward workflow, in order. apply_order_status() enforces this same order
 * in the database: a status may only move along this list (skipping is fine),
 * which is what keeps "Menunggu DP" the state of a fresh checkout rather than
 * something an operator can put an old order back into.
 */
const ORDER_STATUS_FLOW = Object.freeze([
  'PENDING_DP', 'DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED',
]);

/**
 * Statuses an order may move to from `status`, mirroring the transition rules
 * in apply_order_status(): forward only, CANCELLED from anywhere, and a
 * cancelled order may be reactivated — but never back to PENDING_DP, which the
 * expiry sweeper would cancel again on the next storefront visit.
 * @param {string} status
 * @returns {string[]}
 */
function statusTargets(status) {
  const current = String(status ?? '').trim().toUpperCase();
  if (current === 'CANCELLED') return [...ORDER_STATUS_FLOW.slice(1)];
  const index = ORDER_STATUS_FLOW.indexOf(current);
  const forward = index >= 0 ? ORDER_STATUS_FLOW.slice(index + 1) : [];
  return [...forward, 'CANCELLED'];
}

/**
 * What the buyer should do next, in their words. The admin panel does not use
 * this — an operator needs the workflow, a customer needs the next action.
 * @param {string} status
 * @param {string} scheme
 * @param {boolean} [settled] the balance has been confirmed collected
 * @returns {string}
 */
function statusHint(status, scheme, settled = false) {
  const isFull = scheme === 'FULL';
  switch (status) {
    case 'PENDING_DP':
      return isFull
        ? 'Pesanan sudah kami terima. Mohon transfer lunas, lalu kirim bukti transfernya ke admin lewat WhatsApp.'
        : 'Pesanan sudah kami terima. Mohon transfer DP, lalu kirim bukti transfernya ke admin lewat WhatsApp.';
    case 'DP_PAID':
      return isFull || settled === true
        ? 'Pembayaran lunas sudah diterima. Barang akan dibelikan saat admin tiba di lokasi tujuan.'
        : 'DP sudah diterima. Barang akan dibelikan saat admin tiba di lokasi tujuan, sisa pelunasan dibayar setelah barang tiba.';
    case 'PURCHASED':
      return 'Barang sudah dibeli. Cek pesanan dan bukti belanja di halaman cek pesanan. Kami kabari lagi saat paket mulai disiapkan.';
    case 'DISIAPKAN':
      return 'Pesanan sedang kami siapkan untuk diserahkan ke kurir.';
    case 'SHIPPED':
      return 'Paket sedang dalam perjalanan ke alamatmu.';
    case 'COMPLETED':
      return 'Pesanan selesai. Terima kasih sudah menggunakan layanan kami! Sampai jumpa di trip lainnya!';
    case 'CANCELLED':
      return 'Pesanan ini dibatalkan. Hubungi admin lewat WhatsApp kalau kamu merasa ini keliru.';
    default:
      return 'Hubungi admin lewat WhatsApp untuk kabar terbaru pesanan ini.';
  }
}

/* ---------------------------------------------------------------- messages */

/**
 * Placeholders a template may use. The renderer fills the ones it is given and
 * leaves anything else untouched, so a typo stays visible in the panel preview
 * instead of quietly vanishing from the message.
 */
const MESSAGE_TOKENS = Object.freeze([
  { token: 'nama', label: 'Nama depan pembeli' },
  { token: 'kode', label: 'Kode pesanan' },
  { token: 'total', label: 'Total tagihan' },
  { token: 'subtotal', label: 'Subtotal produk + jastip (tanpa biaya tambahan)' },
  { token: 'biaya_tambahan', label: 'Total biaya tambahan' },
  { token: 'rincian_biaya', label: 'Rincian biaya tambahan + link bukti' },
  { token: 'dibayar', label: 'Sudah dibayar' },
  { token: 'sisa', label: 'Sisa pelunasan' },
  { token: 'metode_pembayaran', label: 'Metode pembayaran pesanan (bank, QRIS, atau e-wallet)' },
  { token: 'instruksi_pembayaran', label: 'Instruksi pembayaran lengkap untuk metode pesanan' },
  { token: 'qris_url', label: 'Link gambar QRIS pesanan (— jika bukan QRIS)' },
  { token: 'kurir', label: 'Kurir' },
  { token: 'resi', label: 'Nomor resi' },
  { token: 'link', label: 'Link tracking kurir' },
  { token: 'link_cek', label: 'Link halaman cek pesanan' },
]);

/** Longest template the panel accepts; a WhatsApp message has no room for more. */
const MESSAGE_TEMPLATE_MAX = 800;

/**
 * Render ceiling. Larger than the template limit because tokens expand, and
 * `rincian_biaya` can carry several long signed receipt URLs. Truncating there
 * would cut a URL in half and send the buyer a broken link.
 */
const MESSAGE_RENDER_MAX = 8000;

/**
 * Default WhatsApp wording. The admin may override any of these in the panel;
 * the override lives in trip_settings.message_templates and this array is what
 * a missing key falls back to.
 */
const MESSAGE_TEMPLATES = Object.freeze([
  {
    id: 'confirmed',
    label: 'Konfirmasi pesanan',
    statuses: ['PENDING_DP'],
    body: 'Halo {{nama}}, pesanan {{kode}} sudah kami terima. Total {{total}}, dibayar sekarang {{dibayar}}. Mohon bayar lewat {{metode_pembayaran}} lalu kirim bukti transfernya di chat ini ya. Terima kasih!',
  },
  {
    id: 'payment_reminder',
    label: 'Pengingat pembayaran',
    statuses: ['PENDING_DP'],
    body: 'Halo {{nama}}, kami belum menerima pembayaran pesanan {{kode}}. Yang perlu ditransfer {{dibayar}} dari total {{total}}. Mohon bayar lewat {{metode_pembayaran}} lalu kirim buktinya di chat ini ya. Terima kasih!',
  },
  {
    id: 'paid',
    label: 'Pembayaran diterima',
    statuses: ['DP_PAID'],
    body: 'Halo {{nama}}, pembayaran pesanan {{kode}} sudah kami terima. Barang akan dibelikan saat admin tiba di lokasi tujuan. Terima kasih!',
  },
  {
    id: 'payment_instructions',
    label: 'Instruksi pembayaran',
    // Offered dynamically while the order still has something to pay.
    statuses: [],
    body: 'Halo {{nama}}, untuk pesanan {{kode}} silakan bayar {{dibayar}} dari total {{total}} lewat {{metode_pembayaran}}.\n\n{{instruksi_pembayaran}}\n\nSetelah transfer, kirim bukti pembayarannya di chat ini ya. Terima kasih!',
  },
  {
    id: 'purchased',
    label: 'Barang sudah dibeli',
    statuses: ['PURCHASED'],
    body: 'Halo {{nama}}, barang untuk pesanan {{kode}} sudah dibeli. Cek pesanan dan bukti belanja di {{link_cek}}. Kami kabari lagi saat paket mulai disiapkan.',
  },
  {
    id: 'preparing',
    label: 'Pesanan disiapkan',
    statuses: ['DISIAPKAN'],
    body: 'Halo {{nama}}, pesanan {{kode}} sedang disiapkan untuk diserahkan ke kurir. Nomor resi akan diinformasikan setelah paket dikirim.',
  },
  {
    id: 'shipped',
    label: 'Dikirim + resi',
    statuses: ['SHIPPED'],
    body: 'Halo {{nama}}, pesanan {{kode}} sudah dikirim lewat {{kurir}}. Nomor resi: {{resi}}. Lacak paketnya di {{link}}.',
  },
  {
    id: 'remaining_balance',
    label: 'Tagih sisa pelunasan',
    statuses: [],
    body: 'Halo {{nama}}, sisa pelunasan pesanan {{kode}} adalah {{sisa}} dari total {{total}}. Mohon bayar sisa pembayarannya lewat {{metode_pembayaran}} lalu kirim buktinya di chat ini ya. Terima kasih!',
  },
  {
    id: 'fees_info',
    label: 'Info biaya tambahan',
    // Offered dynamically by messageOptionsForOrder() when the order has fees.
    statuses: [],
    body: 'Halo {{nama}}, berikut rincian biaya tambahan pesanan {{kode}}:\n\n{{rincian_biaya}}\n\nSubtotal produk + jastip: {{subtotal}}\nTotal biaya tambahan: {{biaya_tambahan}}\nTotal tagihan: {{total}}\nSudah dibayar: {{dibayar}}\nSisa: {{sisa}}',
  },
  {
    id: 'completed',
    label: 'Pesanan selesai',
    statuses: ['COMPLETED'],
    body: 'Halo {{nama}}, pesanan {{kode}} sudah selesai. Terima kasih sudah menggunakan layanan kami! & sampai jumpa lagi di trip berikutnya ya.',
  },
  {
    id: 'cancelled',
    label: 'Pesanan dibatalkan',
    statuses: ['CANCELLED'],
    body: 'Halo {{nama}}, pesanan {{kode}} kami batalkan. Kalau kamu merasa ini keliru, balas chat ini ya.',
  },
]);

/** The picker's escape hatch: a chat with no template and no prefilled text. */
const CUSTOM_MESSAGE_ID = 'custom';
const CUSTOM_MESSAGE_OPTION = Object.freeze({ id: CUSTOM_MESSAGE_ID, label: 'Pesan custom' });

/**
 * The `Pesan lain…` menu is status-specific on purpose: it offers the next
 * useful message, not a library of everything already sent. `remaining_balance`
 * is still filtered by `messageTemplateApplies()` because a zero balance has
 * nothing to collect.
 */
const ORDER_MESSAGE_TEMPLATE_IDS = Object.freeze({
  PENDING_DP: Object.freeze(['payment_reminder', 'payment_instructions']),
  DP_PAID: Object.freeze(['payment_instructions']),
  PURCHASED: Object.freeze(['purchased', 'remaining_balance', 'payment_instructions']),
  DISIAPKAN: Object.freeze(['remaining_balance', 'payment_instructions']),
  SHIPPED: Object.freeze(['remaining_balance', 'payment_instructions']),
  COMPLETED: Object.freeze(['remaining_balance', 'payment_instructions']),
  CANCELLED: Object.freeze([]),
});

/**
 * @param {unknown} id
 * @returns {{id: string, label: string, statuses: string[], body: string} | null}
 */
const findMessageTemplate = (id) => MESSAGE_TEMPLATES.find((template) => template.id === id) ?? null;

/**
 * The template body in force: the admin's override when there is one, the
 * default otherwise. An override that is blank counts as "no override" — an
 * empty WhatsApp message is never what the admin meant.
 * @param {string} id
 * @param {Record<string, string>} [overrides]
 * @returns {string}
 */
const messageTemplateBody = (id, overrides) => {
  const custom = overrides?.[id];
  if (typeof custom === 'string' && custom.trim()) return custom.trim();
  return findMessageTemplate(id)?.body ?? '';
};

/**
 * Which template the "next step" message starts from. Statuses with no obvious
 * wording (a manual nudge, a balance reminder) are chosen by the admin in the
 * panel, so this only has to answer the common case.
 * @param {string} status
 * @returns {string}
 */
const messageTemplateFor = (status) => {
  const match = MESSAGE_TEMPLATES.find((template) => template.statuses.includes(status));
  return match?.id ?? 'confirmed';
};

/**
 * Fill {{tokens}} from `vars`. Values are inserted as plain text — this string
 * only ever reaches a textarea and an encodeURIComponent'd wa.me link, never
 * innerHTML — and a token with no value becomes an empty string, so a missing
 * resi cannot leave "{{resi}}" in a customer's chat.
 * @param {unknown} body
 * @param {Record<string, string|number|null|undefined>} [vars]
 * @returns {string}
 */
const renderMessageTemplate = (body, vars) => {
  const values = vars ?? {};
  return String(body ?? '')
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (match, token) => {
      if (!Object.hasOwn(values, token)) return match;
      const value = values[token];
      return value === null || value === undefined ? '' : String(value);
    })
    .slice(0, MESSAGE_RENDER_MAX);
};

/**
 * Payment state for the badge and the buyer hints. Orthogonal to the workflow
 * status: a DP order can be `PURCHASED` (workflow) and `BALANCE_DUE` (money).
 * `settled_at` (admin row) and `settled` (lookup payload) both mean collected.
 * @param {object} order
 * @returns {'UNPAID'|'BALANCE_DUE'|'SETTLED'|null} null for a cancelled order
 */
function paymentState(order) {
  const status = String(order?.status ?? '').trim().toUpperCase();
  if (status === 'CANCELLED') return null;
  if (status === 'PENDING_DP') return 'UNPAID';
  const settled = order?.settled === true || Boolean(order?.settled_at);
  const remaining = Math.max(0, Math.trunc(Number(order?.remaining_amount) || 0));
  return settled || remaining <= 0 ? 'SETTLED' : 'BALANCE_DUE';
}

const PAYMENT_STATE_LABELS = Object.freeze({
  UNPAID: 'Belum bayar',
  BALANCE_DUE: 'Belum lunas',
  SETTLED: 'Lunas',
});

/**
 * True when the order still has a balance the buyer could be asked to pay.
 * A cancelled order owes nothing, a settled one has been collected, and a zero
 * remainder has nothing to collect.
 * @param {object} order
 * @returns {boolean}
 */
function hasOutstandingBalance(order) {
  const status = String(order?.status ?? '').trim().toUpperCase();
  if (status === 'CANCELLED') return false;
  if (order?.settled === true || order?.settled_at) return false;
  return Math.max(0, Math.trunc(Number(order?.remaining_amount) || 0)) > 0;
}

/**
 * True when the order carries at least one additional fee. The `fees_info`
 * message is offered only then; a pre-0.24 order has no `order_fees` array.
 * @param {object} order
 * @returns {boolean}
 */
function hasAdditionalFees(order) {
  return Array.isArray(order?.order_fees)
    && order.order_fees.length > 0
    && sumAdditionalFees(order.order_fees) > 0;
}

/**
 * The buyer-facing receipt link for one fee, or '' when there is none, it is
 * expired, or the URL is not http(s). Handles both shapes: `lookup_order()`
 * returns `receipt.url`, the admin RPC returns `receipt.signed_url`.
 * @param {{receipt?: object}} fee
 * @returns {string}
 */
function feeReceiptUrl(fee) {
  const relation = fee?.order_fee_receipts;
  // PostgREST returns a one-to-one embed as an object, not a one-element array.
  const receipt = fee?.receipt
    ?? (Array.isArray(relation) ? relation[0] : relation);
  if (!receipt || receipt.expired === true) return '';
  const url = String(receipt.url ?? receipt.signed_url ?? '').trim();
  if (!url) return '';
  const expiresAt = Date.parse(
    String(receipt.expires_at ?? receipt.signed_url_expires_at ?? '')
  );
  if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) return '';
  return safeImageUrl(url);
}

/**
 * Whether a template's premise still holds for this order. The status menu in
 * `ORDER_MESSAGE_TEMPLATE_IDS` narrows the list first; this drops the remaining
 * contradictions — a balance reminder with nothing to collect, or a shipping
 * note with no resi if a caller asks about that template directly.
 * @param {{id: string}} template
 * @param {object} order
 * @returns {boolean}
 */
function messageTemplateApplies(template, order) {
  const id = String(template?.id ?? '');
  const status = String(order?.status ?? '').trim().toUpperCase();
  const cancelled = status === 'CANCELLED';
  const awaitingFirstPayment = status === 'PENDING_DP';
  const tracking = String(order?.tracking_number ?? '').trim()
    || String(order?.tracking_url ?? '').trim();

  switch (id) {
    case 'confirmed':
    case 'payment_reminder':
      // Both ask for the money that is only owed before the first payment.
      return !cancelled && (status === '' || awaitingFirstPayment);
    case 'paid':
      // "Pembayaran sudah kami terima" is a money claim, false while unpaid.
      return !cancelled && !awaitingFirstPayment;
    case 'remaining_balance':
      // Nothing to collect at zero, nothing owed once cancelled, and before the
      // DP the next ask is the DP itself, not the balance.
      return !cancelled && !awaitingFirstPayment && hasOutstandingBalance(order);
    case 'payment_instructions': {
      if (!normalizePaymentChannel(order?.payment_channel)) return false;
      const state = paymentState(order);
      return !cancelled && (state === 'UNPAID' || state === 'BALANCE_DUE');
    }
    case 'shipped':
      // Otherwise it renders "Nomor resi: —. Lacak paketnya di —."
      return !cancelled && Boolean(tracking);
    case 'fees_info':
      // A fee recap only has a purpose while the order is live or still owes
      // money. A cancelled order owes nothing, and a finished order is a closed
      // record once its balance is zero — the invoice on cek.html still shows
      // the fees and receipts in both cases.
      if (!hasAdditionalFees(order)) return false;
      if (status === 'CANCELLED') return false;
      if (status === 'COMPLETED') return hasOutstandingBalance(order);
      return true;
    default:
      return true;
  }
}

/**
 * @param {object} order
 * @returns {object[]} the templates the row's status allows
 */
function messageTemplatesForOrder(order) {
  const status = String(order?.status ?? '').trim().toUpperCase();
  const allowed = ORDER_MESSAGE_TEMPLATE_IDS[status] ?? [];
  return MESSAGE_TEMPLATES.filter(
    (template) => allowed.includes(template.id) && messageTemplateApplies(template, order)
  );
}

/**
 * The full `Pesan lain…` menu: the status-specific templates plus the custom
 * chat option, which deliberately carries no body.
 * @param {object} order
 * @returns {object[]}
 */
function messageOptionsForOrder(order) {
  const options = messageTemplatesForOrder(order);
  const fees = findMessageTemplate('fees_info');
  if (fees && messageTemplateApplies(fees, order) && !options.some((option) => option.id === fees.id)) {
    options.push(fees);
  }
  return [...options, CUSTOM_MESSAGE_OPTION];
}

/**
 * Placeholders in `body` the renderer cannot fill. Broader than the renderer's
 * own pattern on purpose: `{{Sisa}}` is left in the message exactly as typed,
 * so it has to be caught at save time rather than shipped to a customer.
 * @param {unknown} body
 * @returns {string[]} distinct unknown token names, in the order they appear
 */
function unknownMessageTokens(body) {
  const known = new Set(MESSAGE_TOKENS.map((entry) => entry.token));
  const found = String(body ?? '').match(/\{\{([^{}]*)\}\}/g) ?? [];
  const names = found
    .map((raw) => raw.slice(2, -2).trim())
    .filter((name) => name && !known.has(name));
  return [...new Set(names)];
}

/* ------------------------------------------------------------------- terms */

/**
 * A stable token for the terms text the buyer agreed to. The order stores it,
 * so an admin can later tell which wording a checkout accepted. FNV-1a is
 * enough here: this is a version marker, not a security primitive.
 * @param {unknown} text
 * @returns {string} '' when there are no terms
 */
function termsVersion(text) {
  const value = String(text ?? '').trim();
  if (!value) return '';
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `t${(hash >>> 0).toString(16)}-${value.length}`;
}

/* ---------------------------------------------------------------- tracking */

/** @param {unknown} value @returns {string|null} trimmed resi, or null when blank */
const normalizeTrackingNumber = (value) => {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
  return text || null;
};

/**
 * A tracking link is opened by the buyer from cek.html, so it must be http(s)
 * and nothing else — `javascript:` in a stored link would be a one-click XSS.
 * @param {unknown} value
 * @returns {boolean} true when blank or a usable URL
 */
const isValidTrackingUrl = (value) => {
  const text = String(value ?? '').trim();
  if (!text) return true;
  return text.length <= 300 && /^https?:\/\/[^\s]+$/i.test(text);
};

/** @param {unknown} value @returns {string|null} trimmed url, or null when blank */
const normalizeTrackingUrl = (value) => {
  const text = String(value ?? '').trim();
  return isValidTrackingUrl(text) && text ? text : null;
};

/**
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @returns {number} integer clamped to [min, max]
 */
function clampInt(value, min, max) {
  const numeric = Number(value);
  const int = Number.isFinite(numeric) ? Math.trunc(numeric) : min;
  return Math.min(Math.max(int, min), max);
}

/**
 * PostgREST filters are a comma-separated mini-language: a comma, parenthesis or
 * quote inside a search term would shift the filter or fail the request. ILIKE
 * wildcards go too, so a typed "%" searches for a literal percent instead of
 * matching everything.
 * @param {unknown} value
 * @param {number} [maxLength]
 * @returns {string}
 */
function sanitizeFilterTerm(value, maxLength = 60) {
  const limit = Math.max(1, Math.trunc(Number(maxLength) || 60));
  return String(value ?? '')
    .replace(/[\u0000-\u001f,()"\\*%_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

/**
 * Bounds for one page of a list, as `range(from, to)` expects them.
 * @param {unknown} page 1-based
 * @param {unknown} pageSize
 * @returns {{ page: number, pageSize: number, from: number, to: number }}
 */
function pageBounds(page, pageSize) {
  const size = Math.max(1, Math.trunc(Number(pageSize) || 1));
  const wanted = Math.max(1, Math.trunc(Number(page) || 1));
  const from = (wanted - 1) * size;
  return { page: wanted, pageSize: size, from, to: from + size - 1 };
}

/**
 * @template {(...args: any[]) => void} F
 * @param {F} fn
 * @param {number} waitMs
 * @returns {(...args: Parameters<F>) => void}
 */
function debounce(fn, waitMs) {
  let timer = 0;
  const wrapped = (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), waitMs);
  };
  /** Drop a queued call, so a Clear/Escape cannot be undone by the last keystroke. */
  wrapped.cancel = () => {
    window.clearTimeout(timer);
    timer = 0;
  };
  return wrapped;
}
