/**
 * tests/regression.test.mjs — the regressions that have actually bitten us.
 *
 * Run with `npm test`. Each check names the bug it prevents, so a failure reads
 * as "we broke this again" rather than "an assertion moved".
 *
 * The storefront and the admin panel ship as plain files, so the suite loads the
 * real ones: config.js and the admin.js constants run in a VM context (they are
 * global scripts, not modules), and the two HTML files are parsed with jsdom.
 * Nothing here touches Supabase. The database suite (`tests/db.test.mjs`) runs
 * the real schema in PGlite; `npm test` runs both.
 */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => fs.readFileSync(`${ROOT}${path}`, 'utf8');

const failures = [];
let passed = 0;

const check = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL  ${name}\n      ${error.message}`);
  }
};

const checkAsync = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL  ${name}\n      ${error.message}`);
  }
};

const section = (title) => console.log(`\n${title}`);

/* ==========================================================================
 * Load the real sources
 * ==========================================================================*/
const configSrc = read('js/config.js');
const adminSrc = read('js/admin.js');
const appSrc = read('js/app.js');
const html = read('index.html');
const adminHtml = read('admin.html');

const configCtx = vm.createContext({
  console,
  URL,
  window: { location: { href: 'https://example.test/' } },
});
vm.runInContext(
  `${configSrc}\n;globalThis.__c = { calcDp, calcAmountDue, PAYMENT, normalizePaymentScheme, isTripAccepting, tripClosedBy, msUntilTripClose, tripLabel, formatDateTimeId, formatRelativeDays, formatCountdown, formatTripCountdown, quotaAvailableForCapacity, statusLabel, statusHint, statusTargets, ORDER_STATUS_LABELS, ORDER_STATUS_SHORT, ORDER_STATUS_FLOW, sanitizeFilterTerm, pageBounds, sumAdditionalFees, invoiceSummary, invoiceText, formatRupiah, paymentState, PAYMENT_STATE_LABELS, COURIERS, COURIER_DEFAULT, COURIER_MANUAL_PICKUP, COURIER_MANUAL_DELIVERY, isManualCourier, courierHint, manualCourierTrackingLabel, MESSAGE_TEMPLATES, MESSAGE_TOKENS, MESSAGE_TEMPLATE_MAX, MESSAGE_RENDER_MAX, CUSTOM_MESSAGE_ID, renderMessageTemplate, messageTemplateBody, messageTemplateFor, findMessageTemplate, messageTemplateApplies, messageTemplatesForOrder, messageOptionsForOrder, unknownMessageTokens, hasOutstandingBalance, hasAdditionalFees, feeReceiptUrl, termsVersion, normalizeTrackingNumber, isValidTrackingUrl, normalizeTrackingUrl, isValidTimezone, normalizeTimezone, setDisplayTimezone, getDisplayTimezone, timezoneLabel, TIMEZONE_OPTIONS, timezoneOffsetMinutes, timezoneOffsetLabel, timezoneOptionValue, toZonedDateTimeInput, fromZonedDateTimeInput, debounce, tripCode, normalizeBranding, buildBrandTitle, sanitizeFaClass, normalizeTheme, faviconHref, hexToRgbTriplet, THEMES, DEFAULT_THEME, THEME_ALIASES, DEFAULT_BRANDING, BRANDING_LIMITS };`,
  configCtx
);
const {
  calcDp, calcAmountDue, PAYMENT, normalizePaymentScheme, isTripAccepting, tripClosedBy,
  msUntilTripClose, tripLabel, formatDateTimeId, formatRelativeDays, formatCountdown,
  formatTripCountdown, quotaAvailableForCapacity, statusLabel, statusHint,
  sanitizeFilterTerm, pageBounds, COURIERS, COURIER_DEFAULT,
  COURIER_MANUAL_PICKUP, COURIER_MANUAL_DELIVERY, isManualCourier, courierHint, manualCourierTrackingLabel,
  ORDER_STATUS_SHORT, ORDER_STATUS_FLOW, statusTargets,
  MESSAGE_TEMPLATES, MESSAGE_TOKENS, MESSAGE_TEMPLATE_MAX, MESSAGE_RENDER_MAX, CUSTOM_MESSAGE_ID,
  renderMessageTemplate, messageTemplateBody, messageTemplateFor, findMessageTemplate,
  messageTemplateApplies, messageTemplatesForOrder, messageOptionsForOrder,
  unknownMessageTokens, hasOutstandingBalance, hasAdditionalFees, feeReceiptUrl,
  termsVersion, normalizeTrackingNumber, isValidTrackingUrl, normalizeTrackingUrl,
  isValidTimezone, normalizeTimezone, setDisplayTimezone, getDisplayTimezone,
  timezoneLabel, TIMEZONE_OPTIONS, timezoneOffsetMinutes, timezoneOffsetLabel,
  timezoneOptionValue, toZonedDateTimeInput, fromZonedDateTimeInput,
  debounce, tripCode,
  sumAdditionalFees, invoiceSummary, invoiceText, formatRupiah, paymentState, PAYMENT_STATE_LABELS,
  normalizeBranding, buildBrandTitle, sanitizeFaClass, normalizeTheme, faviconHref,
  hexToRgbTriplet, THEMES, DEFAULT_THEME, THEME_ALIASES, DEFAULT_BRANDING, BRANDING_LIMITS,
} = configCtx.__c;

const migration015 = read('supabase/migrations/0.15.0-disiapkan-tracking-templates-taxonomy.sql');
const migration0151 = read('supabase/migrations/0.15.1-tracking-url-scheme.sql');
const schemaSrc = read('supabase/schema.sql');
const migration016 = read('supabase/migrations/0.16.0-forward-only-status.sql');
const migration017 = read('supabase/migrations/0.17.0-terms-consent.sql');
const migration018 = read('supabase/migrations/0.18.0-admin-timezone-bank-accounts.sql');
const migration019 = read('supabase/migrations/0.19.0-bank-holder-courier-limits.sql');
const migration020 = read('supabase/migrations/0.20.0-trip-timezone-display.sql');
const migration021 = read('supabase/migrations/0.21.0-fresh-trip-products.sql');
const migration022 = read('supabase/migrations/0.22.0-trip-scaling.sql');
const migration0230 = read('supabase/migrations/0.23.0-order-edits-audit.sql');
const migration0231 = read('supabase/migrations/0.23.1-order-details-edit.sql');
const migration0232 = read('supabase/migrations/0.23.2-order-scheme-edit.sql');
const migration0233 = read('supabase/migrations/0.23.3-order-items-edit.sql');
const migration024 = read('supabase/migrations/0.24.0-order-fees.sql');
const migration025 = read('supabase/migrations/0.25.0-invoice-lookup.sql');
const migration026 = read('supabase/migrations/0.26.0-order-fee-receipts.sql');
const migration0261 = read('supabase/migrations/0.26.1-order-receipts-storage.sql');
const migration027 = read('supabase/migrations/0.27.0-order-purchase-receipts.sql');
const migration029 = read('supabase/migrations/0.29.0-manual-couriers.sql');
const migration030 = read('supabase/migrations/0.30.0-branding-theme.sql');
const migration032 = read('supabase/migrations/0.32.0-order-settlement.sql');
const migration033 = read('supabase/migrations/0.33.0-terms-settlement-update.sql');
const migration036 = read('supabase/migrations/0.36.0-lookup-rate-limit.sql');
const migration037 = read('supabase/migrations/0.37.0-trip-timezone-snapshot.sql');
const migration038 = read('supabase/migrations/0.38.0-payment-channels.sql');
const migration0381 = read('supabase/migrations/0.38.1-payment-assets-storage.sql');
const migration040 = read('supabase/migrations/0.40.0-message-token-rename.sql');

const doc = new JSDOM(html).window.document;

/** Extracts a block by brace matching, so a source guard cannot be fooled by nesting. */
const blockAt = (src, marker) => {
  const start = src.indexOf(marker);
  if (start < 0) return '';
  const open = src.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return '';
};

/** Like blockAt, but skips destructured/default parameter braces. */
const arrowBlockAt = (src, marker) => {
  const start = src.indexOf(marker);
  if (start < 0) return '';
  const arrow = src.indexOf('=>', start);
  if (arrow < 0) return '';
  const open = src.indexOf('{', arrow);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return '';
};

/* ==========================================================================
 * Money — integers only, and the browser must agree with Postgres
 * ==========================================================================*/
section('money');

/** The SQL expression from submit_jastip_order(), evaluated literally. */
const sqlAmount = (total, pct) => Math.min(Math.ceil((total * pct) / 10000) * 100, total);

check('DP on a round total is half', () => {
  assert.equal(calcDp(100000, 50), 50000);
});

check('DP rounds up to the nearest Rp 100, never down', () => {
  // Truncating first made the browser charge less than the server asked for.
  assert.equal(calcDp(55050, 50), 27600);
  assert.equal(calcDp(55001, 50), 27600);
  assert.equal(calcDp(55099, 50), 27600);
});

check('DP is capped at the total for tiny amounts', () => {
  assert.equal(calcDp(150, 50), 100);
  assert.equal(calcDp(1, 50), 1);
});

check('client DP equals the SQL expression for 1..200000 step 7', () => {
  for (let total = 1; total <= 200000; total += 7) {
    assert.equal(calcDp(total, 50), sqlAmount(total, 50), `total=${total}`);
  }
});

check('full payment is always the whole total', () => {
  for (const total of [1, 150, 28000, 55050, 999999]) {
    assert.equal(calcAmountDue(total, PAYMENT.FULL), total);
    assert.equal(calcAmountDue(total, PAYMENT.FULL), sqlAmount(total, 100));
  }
});

check('anything that is not FULL falls back to DP', () => {
  assert.equal(calcAmountDue(40000, 'FULL'), 40000);
  assert.equal(calcAmountDue(40000, 'DP'), 20000);
  assert.equal(calcAmountDue(40000, undefined), 20000);
  assert.equal(calcAmountDue(40000, 'dpp'), 20000);
});

check('dp + remaining always equals the total', () => {
  for (const total of [1, 199, 200, 28000, 55050, 999999]) {
    const dp = calcDp(total, 50);
    assert.equal(dp + (total - dp), total);
    assert.ok(dp <= total, `dp ${dp} must not exceed ${total}`);
  }
});

/* ==========================================================================
 * Status wording — a full-payment order has no deposit step
 * ==========================================================================*/
section('status labels');

check('DP orders keep the deposit wording', () => {
  assert.equal(statusLabel('PENDING_DP', 'DP'), 'Menunggu DP');
  assert.equal(statusLabel('DP_PAID', 'DP'), 'DP Dikonfirmasi');
});

check('full-payment orders say paid, not deposit', () => {
  assert.equal(statusLabel('PENDING_DP', 'FULL'), 'Menunggu Pembayaran');
  assert.equal(statusLabel('DP_PAID', 'FULL'), 'Lunas');
});

check('shared statuses read the same for both schemes', () => {
  for (const status of ['PURCHASED', 'SHIPPED', 'COMPLETED', 'CANCELLED']) {
    assert.equal(statusLabel(status, 'DP'), statusLabel(status, 'FULL'), status);
  }
});

check('unknown status falls back to the raw value', () => {
  assert.equal(statusLabel('SOMETHING_NEW', 'DP'), 'SOMETHING_NEW');
});

/* ==========================================================================
 * Trip window — closes on its own schedule
 * ==========================================================================*/
section('trip window');

const HOUR = 3_600_000;

check('a trip accepts orders only while the switch is on and the date is ahead', () => {
  const now = Date.UTC(2026, 11, 1, 12, 0, 0);
  const ahead = new Date(now + HOUR).toISOString();
  const behind = new Date(now - HOUR).toISOString();

  assert.equal(isTripAccepting({ is_open: true, close_date: null }, now), true);
  assert.equal(isTripAccepting({ is_open: true, close_date: ahead }, now), true);
  assert.equal(isTripAccepting({ is_open: true, close_date: behind }, now), false);
  assert.equal(isTripAccepting({ is_open: false, close_date: ahead }, now), false);
  assert.equal(isTripAccepting({ is_open: false, close_date: null }, now), false);
  assert.equal(isTripAccepting(null, now), false);
});

check('the closing minute is already closed, like the SQL check', () => {
  // submit_jastip_order raises TRIP_CLOSED on `close_date <= now()`, so the
  // browser must not advertise one extra minute of ordering.
  const closesAt = Date.UTC(2026, 11, 1, 12, 0, 0);
  const trip = { is_open: true, close_date: new Date(closesAt).toISOString() };
  assert.equal(isTripAccepting(trip, closesAt - 1), true);
  assert.equal(isTripAccepting(trip, closesAt), false);
  assert.equal(isTripAccepting(trip, closesAt + 1), false);
});

check('a broken date never closes the shop by accident', () => {
  assert.equal(isTripAccepting({ is_open: true, close_date: 'bukan tanggal' }, 0), true);
  assert.equal(msUntilTripClose({ close_date: 'bukan tanggal' }, 0), null);
});

check('the closed reason tells the schedule apart from the switch', () => {
  const now = Date.UTC(2026, 11, 1, 12, 0, 0);
  const behind = new Date(now - HOUR).toISOString();
  const ahead = new Date(now + HOUR).toISOString();

  assert.equal(tripClosedBy({ is_open: true, close_date: ahead }, now), null);
  assert.equal(tripClosedBy({ is_open: true, close_date: behind }, now), 'schedule');
  assert.equal(tripClosedBy({ is_open: false, close_date: ahead }, now), 'switch');
  assert.equal(tripClosedBy(null, now), 'unknown');
});

check('the deadline timer only arms for a future close', () => {
  const now = Date.UTC(2026, 11, 1, 12, 0, 0);
  assert.equal(msUntilTripClose({ close_date: new Date(now + 5_000).toISOString() }, now), 5_000);
  assert.equal(msUntilTripClose({ close_date: new Date(now).toISOString() }, now), null);
  assert.equal(msUntilTripClose({ close_date: null }, now), null);
});

check('the countdown compares WIB calendar days, not 24-hour windows', () => {
  // 23.00 WIB on 6 Dec to 10.00 WIB on 7 Dec is only 11 hours away, but it is
  // tomorrow in Jakarta. The old elapsed-ms floor called it "hari ini".
  const lateTonight = Date.parse('2026-12-06T23:00:00+07:00');
  assert.equal(formatRelativeDays('2026-12-07T10:00:00+07:00', lateTonight), 'Berakhir besok');
  assert.equal(formatCountdown('2026-12-07T10:00:00+07:00', lateTonight), '11 jam lagi');
  assert.equal(formatTripCountdown('2026-12-07T10:00:00+07:00', lateTonight),
    'Berakhir besok · 11 jam lagi');

  // The WIB date is still 6 Dec even though UTC has already rolled to 7 Dec.
  const earlyMorning = Date.parse('2026-12-06T00:30:00+07:00');
  assert.equal(formatRelativeDays('2026-12-06T23:30:00+07:00', earlyMorning), 'Berakhir hari ini');
  assert.equal(formatTripCountdown('2026-12-06T23:30:00+07:00', earlyMorning),
    'Berakhir hari ini · 23 jam lagi');

  const morning = Date.parse('2026-12-06T10:00:00+07:00');
  assert.equal(formatTripCountdown('2026-12-06T13:15:00+07:00', morning),
    'Berakhir hari ini · 3 jam 15 menit lagi');
  assert.equal(formatRelativeDays('2026-12-08T09:00:00+07:00', morning), 'Tersisa 2 hari');
  assert.equal(formatTripCountdown('2026-12-08T09:00:00+07:00', morning), 'Tersisa 2 hari');
});

check('a passed or broken deadline has no countdown', () => {
  const now = Date.parse('2026-12-06T10:00:00+07:00');
  assert.equal(formatRelativeDays('2026-12-06T09:59:00+07:00', now), 'Sudah berakhir');
  assert.equal(formatCountdown('2026-12-06T09:59:00+07:00', now), '');
  assert.equal(formatTripCountdown('2026-12-06T09:59:00+07:00', now), 'Sudah berakhir');
  assert.equal(formatRelativeDays('bukan tanggal', now), '');
  assert.equal(formatCountdown('bukan tanggal', now), '');
  assert.equal(formatTripCountdown('bukan tanggal', now), '');
});

check('the banner keeps the exact WIB close time and refreshes the countdown', () => {
  assert.equal(formatDateTimeId('2026-12-07T10:00:00+07:00'), '7 Des 2026, 10.00 WIB');
  assert.ok(/id="trip-close"/.test(html), 'the exact close time must stay in the banner');
  assert.ok(/id="trip-countdown"/.test(html), 'the countdown line must stay in the banner');
  assert.ok(/formatDateTimeId\(trip\.close_date\)/.test(appSrc), 'trip-close keeps the formatted date');
  assert.ok(/formatTripCountdown\(trip\.close_date\)/.test(appSrc), 'trip-countdown uses the WIB helper');
  assert.ok(/UI\.renderTripCountdown\(state\.trip\)/.test(appSrc),
    'the periodic watcher must refresh the countdown even while the open state is unchanged');
});

check('the storefront repaints when the window closes', () => {
  // Guards are evaluated per click, so a stale page cannot create an order —
  // but the banner and the product buttons have to stop advertising one.
  assert.ok(
    /const isTripOpen = \(\) => isTripAccepting\(state\.trip\);/.test(appSrc),
    'Store.isTripOpen() should use the shared rule'
  );
  assert.ok(/const watchTripWindow = /.test(appSrc), 'missing the trip-window watcher');
  assert.ok(/window\.setInterval\(watchTripWindow/.test(appSrc), 'the watcher needs a periodic check');
  assert.ok(/addEventListener\('visibilitychange'/.test(appSrc), 'a backgrounded tab must re-check on return');
  assert.ok(/armTripWatch\(\)/.test(appSrc), 'the exact deadline timer must be armed after the trip loads');
  assert.ok(/tripClosedBy\(trip\)/.test(appSrc), 'the banner should say whether the schedule or the switch closed it');
});

/* ==========================================================================
 * Storefront markup
 * ==========================================================================*/
section('storefront markup');

check('exactly two payment options exist', () => {
  const inputs = [...doc.querySelectorAll('input[name="payment_scheme"]')];
  assert.deepEqual(inputs.map((input) => input.value), ['DP', 'FULL']);
  inputs.forEach((input) => {
    assert.equal(input.type, 'radio');
    assert.ok(input.closest('label'), 'each option must sit inside its label');
  });
});

check('DP is preselected', () => {
  assert.equal(doc.getElementById('pay-dp').checked, true);
  assert.equal(doc.getElementById('pay-full').checked, false);
});

check('no element renders untrusted data with innerHTML', () => {
  assert.ok(!/\.innerHTML\s*=/.test(appSrc), 'app.js must not assign innerHTML');
  assert.ok(!/\.innerHTML\s*=/.test(adminSrc), 'admin.js must not assign innerHTML');
  assert.ok(!/insertAdjacentHTML/.test(appSrc), 'app.js must not use insertAdjacentHTML');
});

check('the drawer sizes to the visible viewport', () => {
  // 100vh alone measures the tallest mobile state, so the footer hides under
  // the URL bar or the keyboard.
  assert.ok(/\.cart-drawer\s*{[^}]*100dvh/.test(html), 'the drawer should use dvh, not vh alone');
});

check('every cart step is a flex column when shown', () => {
  // setCartStep only toggles `hidden`; a panel without `flex` in its base
  // classes renders as display:block and its footer scrolls out of reach.
  for (const id of ['cart-step-cart', 'cart-step-checkout', 'cart-step-success']) {
    const match = new RegExp(`id="${id}"[^>]*class="([^"]*)"`).exec(html);
    assert.ok(match, `missing #${id}`);
    const classes = match[1].split(/\s+/);
    assert.ok(classes.includes('flex'), `#${id} must carry flex (got: ${match[1]})`);
    assert.ok(classes.includes('flex-col'), `#${id} must carry flex-col`);
  }
});

check('the success actions are pinned, not buried', () => {
  const footer = doc.getElementById('cart-step-success').lastElementChild;
  assert.ok(footer.className.includes('sticky'), 'the action block must be sticky');
  assert.ok(footer.className.includes('bottom-0'), 'it must stick to the bottom edge');
  assert.ok(footer.className.includes('bg-white'), 'it needs an opaque background to cover the scroll');
  assert.ok(footer.querySelector('#success-wa'), 'the WhatsApp link lives in the footer');
  assert.ok(footer.querySelector('#success-close'), 'the close button lives in the footer');
  assert.ok(/wa\.me/.test(appSrc), 'the WhatsApp deep link is built at runtime');
});

check('the empty and error panels can actually be revealed', () => {
  // The markup ships the `hidden` attribute; toggling the class alone leaves
  // the panel invisible. A search with no matches must show the reset card.
  assert.match(appSrc, /els\.emptyState\.hidden = !isEmpty/);
  assert.match(appSrc, /els\.errorState\.hidden = !isError/);
});

check('checkout validation errors are not hidden by the initial attribute', () => {
  assert.match(appSrc, /els\.checkoutError\.hidden = !text/);
});

check('duplicate cart lines are merged before checkout', () => {
  const readCartSrc = blockAt(appSrc, 'function readCart() {');
  assert.ok(readCartSrc, 'readCart must exist');
  const ctx = vm.createContext({
    window: {
      localStorage: {
        getItem: () => JSON.stringify([
          { id: 'a', qty: 2, notes: 'pedas' },
          { id: 'a', qty: 3, notes: '' },
          { id: 'b', qty: 0, notes: '   ' },
        ]),
      },
    },
    CONFIG: { CART_STORAGE_KEY: 'jastip.cart.v1', MAX_QTY_PER_ITEM: 99 },
    clampInt: (value, min, max) => Math.min(Math.max(Math.trunc(Number(value)) || min, min), max),
    cleanNotes: (value) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
  });
  vm.runInContext(`${readCartSrc}; globalThis.__cart = readCart();`, ctx);
  const cart = ctx.__cart;
  assert.equal(cart.length, 2, 'one line per product');
  assert.deepEqual({ ...cart[0] }, { id: 'a', qty: 5, notes: 'pedas' });
  assert.deepEqual({ ...cart[1] }, { id: 'b', qty: 1, notes: '' });
});

check('the storefront renders the selected payment channel, not a bank list', () => {
  assert.match(appSrc, /const renderPaymentChannels = \(\{ channels, selectedId, supported \}\) =>/);
  assert.match(appSrc, /Store\.setPaymentChannel\(radio\.value\)/);
  assert.doesNotMatch(appSrc, /bank_accounts/, 'the legacy table is gone in 0.39.0');
});

check('the admin WhatsApp link needs a valid mobile number', () => {
  assert.match(appSrc, /const canConfirm = isValidWaNumber\(trip\?\.admin_whatsapp\)/);
  assert.match(read('js/cek.js'), /const canContact = isValidWaNumber\(order\?\.admin_whatsapp\)/);
});

check('clearing the search cannot be undone by the last keystroke', () => {
  const timers = new Map();
  let nextTimer = 0;
  const ctx = vm.createContext({
    window: {
      setTimeout: (fn) => { nextTimer += 1; timers.set(nextTimer, fn); return nextTimer; },
      clearTimeout: (id) => timers.delete(id),
    },
  });
  vm.runInContext(`${configSrc}; globalThis.__debounce = debounce;`, ctx);
  let value = '';
  const queue = ctx.__debounce((nextValue) => { value = nextValue; }, 250);
  queue('peuyeum');
  queue.cancel();
  [...timers.values()].forEach((fn) => fn());
  assert.equal(value, '', 'a queued search must not overwrite the cleared state');
  assert.match(appSrc, /cancelPendingSearch = applySearch\.cancel/);
  assert.match(appSrc, /cancelPendingSearch\(\);[\s\S]{0,80}Store\.setSearch\(''\)/);
});

check('the drawer focus trap ignores hidden steps', () => {
  assert.match(appSrc, /getClientRects\(\)\.length > 0/, 'hidden controls must not count as the last stop');
  assert.match(appSrc, /textarea:not\(\[disabled\]\)/, 'the trap must include the address field');
  assert.match(appSrc, /setPageInert\(true\)/, 'the page behind the modal must be inert');
  assert.match(appSrc, /setPageInert\(false\)/, 'and restored on close');
});

check('toasts cannot intercept the cart action buttons', () => {
  assert.doesNotMatch(appSrc, /pointer-events-auto/, 'a toast has no controls and must be click-through');
  assert.match(html, /body\.cart-open #toast-region/, 'toasts move away from the drawer footer');
});

check('a server-side closed trip refreshes the banner before the next paint', () => {
  assert.match(appSrc, /const refreshTrip = async \(\) =>/);
  assert.match(appSrc, /TRIP_CLOSED[\s\S]{0,120}TRIP_NOT_CONFIGURED/);
  assert.match(appSrc, /refreshProducts\(\), refreshTrip\(\)/);
  assert.match(appSrc, /Informasi trip gagal dimuat/);
  assert.match(appSrc, /tripError: state\.tripError/);
});

check('the lookup does not call an unpaid amount "Dibayar"', () => {
  assert.match(configSrc, /status === 'PENDING_DP'[\s\S]{0,160}Tagihan DP/);
  assert.match(configSrc, /status === 'CANCELLED'[\s\S]{0,160}Nilai DP/);
  assert.match(read('js/cek.js'), /resultPaidLabel\.textContent = invoiceModel\.paidLabel/);
  const pending = invoiceSummary({ status: 'PENDING_DP', payment_scheme: 'DP', total_amount: 50000, dp_amount: 25000 });
  assert.equal(pending.paidLabel, 'Tagihan DP');
  const paid = invoiceSummary({ status: 'DP_PAID', payment_scheme: 'DP', total_amount: 50000, dp_amount: 25000, remaining_amount: 25000 });
  assert.equal(paid.paidLabel, 'Dibayar (DP)');
});

/* ==========================================================================
 * Admin panel
 * ==========================================================================*/
section('admin panel');

check('the admin pill reports the schedule, not just the switch', () => {
  assert.ok(/const state = tripClosedBy\(trip\) \?\? 'open';/.test(adminSrc), 'pill must use the shared rule');
  assert.ok(/schedule: 'Ditutup otomatis'/.test(adminSrc), 'the pill should name the automatic close');
  assert.ok(
    /window\.setInterval\(\(\) => AdminUI\.renderTripState/.test(adminSrc),
    'an open panel must follow the schedule'
  );
  assert.ok(/trip-close-hint/.test(adminSrc) && /trip-close-hint/.test(adminHtml), 'the form needs the past-date hint');
});

check('final orders cannot be moved by a stray click', () => {
  assert.ok(
    /const ORDER_STATUS_TERMINAL = Object\.freeze\(\['COMPLETED', 'CANCELLED'\]\)/.test(adminSrc),
    'terminal statuses should be declared explicitly'
  );
  assert.ok(/select\.disabled = final/.test(adminSrc), 'the status select is not locked on final orders');
});

check('status moves are forward-only', () => {
  // The RPC used to accept any status -> any status. Putting an old order back
  // to PENDING_DP handed it to release_expired_orders(), which cancels every
  // PENDING_DP order past the payment window on the next storefront visit: the
  // admin changed the status and the order cancelled itself minutes later.
  assert.deepEqual(
    [...statusTargets('PENDING_DP')],
    ['DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED', 'CANCELLED'],
    'a fresh order walks forward and can be cancelled'
  );
  assert.deepEqual([...statusTargets('SHIPPED')], ['COMPLETED', 'CANCELLED']);
  assert.deepEqual([...statusTargets('COMPLETED')], ['CANCELLED'], 'a finished order can only be cancelled');
  assert.deepEqual(
    [...statusTargets('CANCELLED')],
    ['DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED'],
    'a cancelled order can be reactivated, but never as a fresh checkout'
  );
  assert.deepEqual([...statusTargets('BOGUS')], ['CANCELLED'], 'an unknown status offers nothing but cancel');
  assert.deepEqual([...statusTargets(null)], ['CANCELLED'], 'a missing status must not throw');
  ORDER_STATUS_FLOW.forEach((status) => {
    assert.ok(!statusTargets(status).includes('PENDING_DP'), `${status} must never go back to PENDING_DP`);
  });
});

check('the workflow order is defined once', () => {
  assert.match(configSrc, /const ORDER_STATUS_FLOW = Object\.freeze\(\[/);
  assert.ok(!/const ORDER_STATUS_FLOW/.test(adminSrc), 'admin.js must not redefine the workflow order');
  assert.match(
    adminSrc,
    /const ORDER_STATUS_ORDER = Object\.freeze\(\[\.\.\.ORDER_STATUS_FLOW, 'CANCELLED'\]\)/,
    'the filter list must be derived from the workflow, not typed out again'
  );
});

check('the panel offers only the targets the database accepts', () => {
  assert.match(
    adminSrc,
    /const targets = statusTargets\(current\)\.filter\(\(value\) => availableStatuses\(\)\.includes\(value\)\)/,
    'the row select must offer forward targets the database in front of it knows'
  );
  assert.ok(
    !/availableStatuses\(\)\.map\(/.test(adminSrc),
    'the row select must not list every status again'
  );
});

check('the database enforces the same forward-only rule', () => {
  assert.match(schemaSrc, /create or replace function public\.order_status_rank/);
  assert.match(schemaSrc, /v_to_rank <= v_from_rank/, 'a backwards step must be refused');
  assert.match(schemaSrc, /hint = 'INVALID_TRANSITION'/);
  assert.match(
    schemaSrc,
    /if v_order\.status = 'CANCELLED' then\s+if v_status = 'PENDING_DP' then[\s\S]{0,160}INVALID_TRANSITION/,
    'reactivation must not recreate the state the sweeper cancels'
  );
  assert.match(migration016, /v_to_rank <= v_from_rank/, 'the migration must carry the same rule');
  assert.match(
    migration016,
    /supabase\/tests\/0\.16\.0-status-transitions\.sql/,
    'the migration must point at the behavioural test for these rules'
  );
  assert.match(migration016, /if v_status = 'PENDING_DP' then/, 'the migration must refuse PENDING_DP on revive');
});

check('reactivation reserves stock in one guarded statement', () => {
  // Check-then-decrement let a checkout take the last unit in between, which
  // drove quota_available negative.
  assert.match(
    schemaSrc,
    /set quota_available = p\.quota_available - v_item\.quantity\s+where p\.id = v_item\.product_id\s+and p\.quota_available >= v_item\.quantity/
  );
  assert.ok(!/into v_short/.test(schemaSrc), 'the check-then-decrement pair is the thing that raced');
  assert.match(
    schemaSrc,
    /if not found then\s+select p\.name into v_name[\s\S]{0,400}P0003/,
    'a failed reservation must report OUT_OF_STOCK, not a constraint error'
  );
});

check('a native select change never writes to the database', () => {
  // Chromium fires `change` on every arrow key, so writing from the change
  // handler let one stray keypress move a live order.
  const changeBlock = blockAt(adminSrc, "els.ordersBody?.addEventListener('change'");
  assert.ok(changeBlock, 'missing the orders change listener');
  assert.ok(!/applyStatus\(/.test(changeBlock), 'the change listener must not call applyStatus');
  assert.ok(/syncStatusAction\(/.test(changeBlock), 'the change listener must re-point the action button');

  const clickBlock = blockAt(adminSrc, "els.ordersBody?.addEventListener('click'");
  assert.ok(clickBlock, 'missing the orders click listener');
  assert.ok(/applyStatus\(/.test(clickBlock), 'the action button must be the thing that writes');
});

check('the action button follows the staged choice', () => {
  const src = blockAt(adminSrc, 'const syncStatusAction = (row, scheme) =>');
  assert.ok(src, 'missing syncStatusAction');

  const ctx = vm.createContext({
    nextStatus: (status) => ({ PENDING_DP: 'DP_PAID', DP_PAID: 'PURCHASED', SHIPPED: 'COMPLETED' })[status] ?? '',
    statusLabel: (value) =>
      ({ PENDING_DP: 'Menunggu DP', DP_PAID: 'DP Dikonfirmasi', CANCELLED: 'Dibatalkan' })[value] ?? value,
  });
  vm.runInContext(`${src}\n;globalThis.__sync = syncStatusAction;`, ctx);
  const sync = ctx.__sync;

  const buildRow = () => {
    const dom = new JSDOM(`<table><tbody><tr data-id="o1"><td>
      <select data-status data-previous="PENDING_DP">
        <option value="PENDING_DP">Menunggu DP</option>
        <option value="DP_PAID">DP Dikonfirmasi</option>
        <option value="CANCELLED">Dibatalkan</option>
        <option value="COMPLETED">Selesai</option>
      </select>
      <button data-next type="button">Langkah berikutnya →</button>
    </td></tr></tbody></table>`);
    const row = dom.window.document.querySelector('[data-id]');
    return { row, select: row.querySelector('[data-status]'), button: row.querySelector('[data-next]') };
  };

  // untouched select: the button still offers the next happy-path step
  const fresh = buildRow();
  sync(fresh.row, 'DP');
  assert.equal(fresh.button.dataset.next, 'DP_PAID');
  assert.equal(fresh.button.textContent, 'DP Dikonfirmasi →');
  assert.equal(fresh.button.disabled, false);
  assert.equal(fresh.button.dataset.pending, '0');

  // a staged choice takes over the button, and is marked as unsaved
  const staged = buildRow();
  staged.select.value = 'CANCELLED';
  sync(staged.row, 'DP');
  assert.equal(staged.button.dataset.next, 'CANCELLED');
  assert.equal(staged.button.textContent, 'Dibatalkan →');
  assert.equal(staged.button.disabled, false);
  assert.equal(staged.button.dataset.pending, '1');
  assert.match(staged.button.title, /menyimpan/i);

  // picking the stored value again clears the pending state
  staged.select.value = 'PENDING_DP';
  sync(staged.row, 'DP');
  assert.equal(staged.button.dataset.next, 'DP_PAID');
  assert.equal(staged.button.dataset.pending, '0');

  // terminal orders expose no action at all
  const done = buildRow();
  done.select.dataset.previous = 'COMPLETED';
  done.select.value = 'COMPLETED';
  sync(done.row, 'DP');
  assert.equal(done.button.dataset.next, '');
  assert.equal(done.button.disabled, true);
  assert.equal(done.button.textContent, '—');
});

/* ==========================================================================
 * Order lookup ("Cek pesanan")
 * ==========================================================================*/
section('order lookup');

const sql = read('supabase/schema.sql');

/** SQL functions end at `$fn$;`, so brace matching does not apply. */
const sqlBlock = (src, marker) => {
  const start = src.indexOf(marker);
  if (start < 0) return '';
  const end = src.indexOf('$fn$;', start);
  return end < 0 ? '' : src.slice(start, end + 5);
};

const lookupFn = sqlBlock(sql, 'create or replace function public.lookup_order');

check('the lookup RPC requires both factors', () => {
  assert.ok(lookupFn, 'missing public.lookup_order() in schema.sql');
  assert.ok(/security definer/.test(lookupFn), 'the RPC must bypass RLS itself');
  assert.ok(/set search_path = ''/.test(lookupFn), 'a definer function must pin search_path');
  assert.ok(
    /where o\.order_code = v_code\s+and o\.customer_wa = v_wa/.test(lookupFn),
    'code and phone must be matched in one statement, so a code alone reveals nothing'
  );
  assert.ok(
    /if not found then\s+return null;/.test(lookupFn),
    'a miss must return null, not an error: a customer typo is not a server fault'
  );
  assert.ok(
    /grant execute on function public\.lookup_order\(text, text\) to anon/.test(sql),
    'the storefront calls it with the anon key'
  );
});

check('the lookup payload carries no customer PII', () => {
  // The buyer already knows their own name, address and phone. Echoing them
  // back turns a guessed code into a disclosure.
  for (const field of ['customer_name', 'shipping_address', 'customer_wa']) {
    assert.ok(!new RegExp(`'${field}'`).test(lookupFn), `the payload must not return ${field}`);
  }
});

check('the newest migration and schema.sql define the same function', () => {
  const migration = sqlBlock(
    migration038,
    'create or replace function public.lookup_order'
  );
  assert.ok(migration, 'missing lookup_order in the 0.38.0 migration');
  assert.equal(migration, lookupFn, 'the delta and the source of truth have drifted apart');
});

check('status wording has exactly one home', () => {
  assert.ok(/const ORDER_STATUS_LABELS = Object\.freeze/.test(configSrc), 'config.js owns the labels');
  assert.ok(/const statusLabel = /.test(configSrc));
  assert.ok(!/const ORDER_STATUS_LABELS/.test(adminSrc), 'admin.js must not redefine the labels');
  assert.ok(!/const statusLabel = /.test(adminSrc), 'admin.js must not redefine statusLabel');
});

check('the status filter rebuilds its options instead of stacking copies', () => {
  // boot() renders the filter once, the feature probe renders it again, and
  // every refresh does too. Appending left two "Semua status" entries on load
  // and grew by a full set per refresh.
  assert.ok(
    !/els\.ordersStatus\.append\(/.test(adminSrc),
    'the status filter must not append options'
  );
  assert.ok(
    /els\.ordersStatus\.replaceChildren\(/.test(adminSrc),
    'the status filter must rebuild its options with replaceChildren'
  );
});

section('WhatsApp templates');

const optionIds = (order) => [...messageOptionsForOrder(order)].map((option) => option.id);
const makeOrder = (fields) => ({
  status: 'DP_PAID', payment_scheme: 'DP', total_amount: 38000, dp_amount: 19000,
  remaining_amount: 19000, tracking_number: null, tracking_url: null, ...fields,
});

check('the message picker follows the status menu', () => {
  assert.deepEqual(optionIds(makeOrder({ status: 'PENDING_DP', payment_scheme: 'DP' })),
    ['payment_reminder', 'custom']);
  assert.deepEqual(optionIds(makeOrder({ status: 'PENDING_DP', payment_scheme: 'FULL' })),
    ['payment_reminder', 'custom']);
  assert.deepEqual(optionIds(makeOrder({ status: 'DP_PAID', payment_scheme: 'DP' })), ['custom']);
  assert.deepEqual(optionIds(makeOrder({ status: 'DP_PAID', payment_scheme: 'FULL' })), ['custom']);
  assert.deepEqual(optionIds(makeOrder({ status: 'PURCHASED' })),
    ['purchased', 'remaining_balance', 'custom']);
  for (const status of ['DISIAPKAN', 'SHIPPED', 'COMPLETED']) {
    assert.deepEqual(optionIds(makeOrder({ status })), ['remaining_balance', 'custom'], status);
  }
  assert.deepEqual(optionIds(makeOrder({ status: 'CANCELLED' })), ['custom']);

  const custom = [...messageOptionsForOrder(makeOrder({ status: 'CANCELLED' }))]
    .find((option) => option.id === 'custom');
  assert.equal(custom.label, 'Pesan custom');
});

check('a balance reminder is only offered when there is a balance to chase', () => {
  // "Tagih sisa pelunasan" on a cancelled order asked the buyer to transfer
  // money for an order that no longer exists.
  assert.ok(!optionIds(makeOrder({ status: 'CANCELLED' })).includes('remaining_balance'));
  assert.ok(!optionIds(makeOrder({ status: 'PENDING_DP' })).includes('remaining_balance'),
    'before the DP the next ask is the DP, not the balance');
  assert.ok(!optionIds(makeOrder({ status: 'DP_PAID' })).includes('remaining_balance'),
    'the status menu keeps the reminder for the post-purchase steps');
  assert.ok(!optionIds(makeOrder({ status: 'COMPLETED', remaining_amount: 0 }))
    .includes('remaining_balance'), 'nothing left to collect');
  assert.ok(optionIds(makeOrder({ status: 'COMPLETED' })).includes('remaining_balance'),
    'a finished order can still carry an unpaid balance');
});

check('the payment nudge is limited to the first-payment status', () => {
  assert.ok(optionIds(makeOrder({ status: 'PENDING_DP' })).includes('payment_reminder'));
  for (const status of ['DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED', 'CANCELLED']) {
    assert.ok(!optionIds(makeOrder({ status })).includes('payment_reminder'), status);
  }
});

check('the shipped template still refuses to quote a missing resi', () => {
  const shipped = findMessageTemplate('shipped');
  assert.ok(!messageTemplateApplies(shipped, makeOrder({ status: 'SHIPPED' })), 'no resi, no link');
  assert.ok(messageTemplateApplies(shipped, makeOrder({ status: 'SHIPPED', tracking_number: 'JNE1' })));
  assert.ok(messageTemplateApplies(shipped, makeOrder({ status: 'SHIPPED', tracking_url: 'https://jne.co.id/x' })));
  assert.ok(!messageTemplateApplies(shipped, makeOrder({ status: 'CANCELLED', tracking_number: 'JNE1' })));
});

check('info biaya tambahan appears only when the order carries fees and still needs them', () => {
  const fees = [{ label: 'Parkir', amount: 5000 }];
  // Active orders keep the recap.
  assert.deepEqual(
    optionIds(makeOrder({ status: 'DP_PAID', order_fees: fees })),
    ['fees_info', 'custom']
  );
  assert.ok(optionIds(makeOrder({ status: 'PENDING_DP', order_fees: fees })).includes('fees_info'));
  assert.ok(optionIds(makeOrder({ status: 'PURCHASED', order_fees: fees })).includes('fees_info'));

  // A cancelled order owes nothing, so the recap is noise there.
  assert.deepEqual(
    optionIds(makeOrder({ status: 'CANCELLED', order_fees: fees })),
    ['custom']
  );

  // A finished order keeps it only while a balance is still collectable.
  assert.ok(optionIds(makeOrder({ status: 'COMPLETED', order_fees: fees, remaining_amount: 19000 }))
    .includes('fees_info'));
  assert.deepEqual(
    optionIds(makeOrder({ status: 'COMPLETED', order_fees: fees, remaining_amount: 0 })),
    ['custom']
  );

  // No fees (or only zero-value fees) means nothing to recap.
  assert.ok(!optionIds(makeOrder({ status: 'DP_PAID', order_fees: [] })).includes('fees_info'));
  assert.ok(!optionIds(makeOrder({ status: 'DP_PAID', order_fees: [{ label: 'Gratis', amount: 0 }] })).includes('fees_info'));
  assert.ok(hasAdditionalFees(makeOrder({ status: 'DP_PAID', order_fees: fees })));
  assert.ok(!hasAdditionalFees(makeOrder({ status: 'DP_PAID' })));
});

check('the fee info template and token are registered', () => {
  const template = findMessageTemplate('fees_info');
  assert.ok(template, 'fees_info must exist');
  assert.equal(template.label, 'Info biaya tambahan');
  assert.match(template.body, /\{\{rincian_biaya\}\}/);
  assert.ok(MESSAGE_TOKENS.some((entry) => entry.token === 'rincian_biaya'));
  assert.deepEqual([...unknownMessageTokens(template.body)], [], 'the default body has no unknown tokens');
  assert.notEqual(messageTemplateFor('CANCELLED'), 'fees_info', 'not picked as the status default');
});

check('a receipt link is only offered while it is live and http(s)', () => {
  const future = new Date(Date.now() + 86400000).toISOString();
  const past = new Date(Date.now() - 86400000).toISOString();
  assert.equal(feeReceiptUrl({ receipt: { url: 'https://example.com/a.jpg', expires_at: future } }), 'https://example.com/a.jpg');
  assert.equal(feeReceiptUrl({ receipt: { url: 'https://example.com/a.jpg', expires_at: past } }), '');
  assert.equal(feeReceiptUrl({ receipt: { url: 'https://example.com/a.jpg', expired: true } }), '');
  assert.equal(feeReceiptUrl({ receipt: { url: 'javascript:alert(1)', expires_at: future } }), '');
  assert.equal(
    feeReceiptUrl({ order_fee_receipts: [{ signed_url: 'https://example.com/b.pdf', signed_url_expires_at: future }] }),
    'https://example.com/b.pdf'
  );
  // PostgREST embeds a one-to-one receipt as an object, not a one-element array.
  assert.equal(
    feeReceiptUrl({ order_fee_receipts: { signed_url: 'https://example.com/c.pdf', signed_url_expires_at: future } }),
    'https://example.com/c.pdf'
  );
  assert.equal(feeReceiptUrl({}), '');
});

check('the render cap leaves room for several signed receipt URLs', () => {
  const url = `https://example.supabase.co/storage/v1/object/sign/order-receipts/${'a'.repeat(2000)}`;
  const rendered = renderMessageTemplate('{{rincian_biaya}}', { rincian_biaya: url });
  assert.equal(rendered, url);
  assert.ok(rendered.length > MESSAGE_TEMPLATE_MAX * 2);
  assert.ok(MESSAGE_RENDER_MAX >= rendered.length);
});

check('Pesan custom opens a WhatsApp chat with no prefilled text', () => {
  assert.equal(CUSTOM_MESSAGE_ID, 'custom');
  const link = blockAt(adminSrc, 'const buildContactLink = (order, digits, templateId) => {');
  assert.match(link, /if \(templateId === CUSTOM_MESSAGE_ID\) return `https:\/\/wa\.me\/\$\{digits\}`;/);

  const ctx = vm.createContext({ CUSTOM_MESSAGE_ID });
  vm.runInContext(`${link}\n;globalThis.__link = buildContactLink;`, ctx);
  const custom = ctx.__link({}, '628123456789', 'custom');
  assert.equal(custom, 'https://wa.me/628123456789');
  assert.ok(!custom.includes('text='), 'custom means an empty chat, not a default message');
});

check('a template with an unknown placeholder cannot be saved', () => {
  // The renderer leaves {{typo}} in the message as typed, so it would reach the
  // customer. saveTemplates() refuses the save instead.
  // Spread, because the helper returns an array from the VM realm.
  assert.deepEqual([...unknownMessageTokens('Halo {{nama}}, sisa {{sisa_pelunasan}}')], ['sisa_pelunasan']);
  assert.deepEqual([...unknownMessageTokens('{{Sisa}} dan {{sisa}}')], ['Sisa'], 'case matters to the renderer');
  assert.deepEqual([...unknownMessageTokens('{{ sisa }} {{link_cek}}')], [], 'spacing is fine');
  assert.deepEqual([...unknownMessageTokens('')], []);
  assert.match(adminSrc, /const unknown = unknownMessageTokens\(body\);/, 'the save path must validate');
});

check('the message picker stages its choice instead of firing on every arrow key', () => {
  // A native select fires `change` per keypress; sending from there opened one
  // WhatsApp tab per arrow, the same trap the status select already avoids.
  assert.ok(/data-message-send/.test(adminHtml), 'the row needs a send button');
  assert.match(
    adminSrc,
    /closest\('\[data-message\]'\)[\s\S]{0,200}?syncMessageAction\(/,
    'change must only stage the choice'
  );
  assert.ok(
    !/closest\('\[data-message\]'\)[\s\S]{0,200}?openMessage\(/.test(adminSrc),
    'change must not open WhatsApp'
  );
  assert.match(
    adminSrc,
    /closest\('\[data-message-send\]'\)[\s\S]{0,120}?openMessage\(/,
    'the button is what sends'
  );
});

check('the customer hint names the next action, not the workflow', () => {
  assert.match(statusHint('PENDING_DP', 'DP'), /transfer DP/);
  assert.match(statusHint('PENDING_DP', 'FULL'), /transfer lunas/);
  assert.match(statusHint('SHIPPED', 'DP'), /perjalanan/);
  assert.match(statusHint('CANCELLED', 'DP'), /dibatalkan/);
  assert.match(statusHint('DP_PAID', 'DP'), /DP sudah diterima/);
});

check('the lookup page asks for a code and a phone, nothing else', () => {
  const lookupDoc = new JSDOM(read('cek.html')).window.document;
  const inputs = [...lookupDoc.querySelectorAll('#lookup-form input')];
  assert.equal(inputs.length, 2, 'extra fields would invite collecting more than needed');
  assert.deepEqual(inputs.map((input) => input.name), ['code', 'wa']);
  assert.ok(lookupDoc.getElementById('lookup-error')?.getAttribute('role') === 'alert');
});

check('the lookup page validates before it calls the server', () => {
  const src = read('js/cek.js');
  assert.ok(!/\.innerHTML\s*=/.test(src), 'cek.js must not assign innerHTML');
  assert.ok(/isValidWaNumber\(wa\)/.test(src), 'the phone is checked in the browser too');
  assert.ok(/isSubmitting/.test(src), 'double submits must be blocked');
  assert.ok(/rpc\('lookup_order'/.test(src), 'one call, through the RPC');
  assert.ok(/PGRST202/.test(src) && /42883/.test(src), 'an unapplied migration must explain itself');
});

check('the storefront points at the lookup page', () => {
  assert.ok(/href="cek\.html"/.test(html), 'the header or footer needs a way in');
  assert.ok(/id="success-track"/.test(html), 'the success screen is where the code is shown');
  assert.ok(/successTrack/.test(appSrc), 'the success link must carry the order code');
  assert.ok(/searchParams\.set\('kode'/.test(blockAt(adminSrc, 'const buildContactLink = (order, digits, templateId) =>')), 
    'the admin WhatsApp message should link to the page');
});

/* ==========================================================================
 * Admin order list — paging, filtering, and the filter string itself
 * ==========================================================================*/
section('admin orders');

check('the order list pages instead of silently truncating', () => {
  assert.ok(!/\.limit\(\s*200\s*\)/.test(adminSrc), 'the 200-row cap hid every order after the 200th');
  assert.ok(/\.range\(from, to\)/.test(adminSrc), 'paging must come from range(), not a bigger limit');
  assert.ok(/count: 'exact'/.test(adminSrc), 'without a count the panel cannot say how many there are');
  assert.match(adminSrc, /const ORDER_PAGE_SIZE = 25;/, '25 rows is the page size');
  assert.ok(/ORDER_PAGE_SIZE/.test(adminSrc), 'the page size must be one constant, not a number in three places');
  assert.match(adminSrc, /Number\(AdminApi\.ORDER_PAGE_SIZE\) \|\| 25/, 'the fallback matches the constant');
});

check('the pending badge counts the whole table, not the page on screen', () => {
  assert.ok(/head: true[\s\S]{0,80}PENDING_DP/.test(adminSrc), 'a slice-based count would shrink as orders age');
  assert.ok(!/list\.filter\(\(order\) => order\.status === 'PENDING_DP'\)/.test(adminSrc),
    'counting the loaded rows was the bug');
});

check('the search box cannot break the PostgREST filter', () => {
  // PostgREST's or() is comma-separated: a comma or paren inside a value shifts
  // the filter, and * % _ are ILIKE wildcards.
  assert.equal(sanitizeFilterTerm('Budi, (x)"%*_'), 'Budi x');
  assert.equal(sanitizeFilterTerm("Ma'ruf S."), "Ma'ruf S.", 'apostrophes are ordinary text');
  assert.equal(sanitizeFilterTerm('  '), '');
  assert.equal(sanitizeFilterTerm('a'.repeat(200)).length, 60, 'a pasted wall of text is capped');
  assert.ok(adminSrc.includes("request.or(conditions.join(','))"), 'one or() of plain conditions');
  assert.ok(/sanitizeFilterTerm\(query\.search\)/.test(adminSrc), 'the term must pass through it');
  assert.match(adminSrc, /queueOrderSearch\.cancel\(\)/,
    'Enter/Reset must drop a queued keystroke before applying the new filter');
});

check('a phone typed as 08… still finds a 62… row', () => {
  assert.ok(/replace\(\/\^0\+\/, ''\)/.test(adminSrc), 'numbers are stored as 62…, not 08…');
  assert.ok(/customer_wa\.ilike/.test(adminSrc), 'the phone is searchable');
  assert.ok(/order_code\.ilike/.test(adminSrc) && /customer_name\.ilike/.test(adminSrc),
    'code and name are searchable too');
});

check('page bounds stay inside the list', () => {
  // Spread first: the helper lives in another VM realm, so its objects carry a
  // different prototype and deepEqual would reject them for the wrong reason.
  assert.deepEqual({ ...pageBounds(1, 50) }, { page: 1, pageSize: 50, from: 0, to: 49 });
  assert.deepEqual({ ...pageBounds(3, 50) }, { page: 3, pageSize: 50, from: 100, to: 149 });
  assert.equal(pageBounds(0, 50).page, 1, 'page 0 must not ask for negative rows');
  assert.equal(pageBounds(-4, 50).from, 0);
  assert.equal(pageBounds('x', 'y').pageSize, 1, 'garbage must not produce NaN offsets');
});

check('a status change updates the filtered list, not just the row', () => {
  const block = blockAt(adminSrc, 'const applyStatusLocally = (orderId, nextStatus) => {');
  assert.ok(block, 'applyStatusLocally must exist');
  assert.ok(/ordersQuery\.status !== 'ALL'/.test(block), 'a row that no longer matches the filter must leave');
  assert.ok(/ordersTotal/.test(block) && /ordersPending/.test(block), 'the totals must follow');
});

check('the order panel ships the controls it renders into', () => {
  const adminDoc = new JSDOM(adminHtml).window.document;
  ['orders-status', 'orders-kurir', 'orders-sort', 'orders-search', 'orders-search-clear', 'orders-summary',
   'orders-prev', 'orders-next', 'orders-page-info'].forEach((id) => {
    assert.ok(adminDoc.getElementById(id), `#${id} is missing from admin.html`);
  });
  assert.equal(adminDoc.querySelectorAll('#orders-status option').length, 0,
    'options are built in JS so the labels cannot drift from config.js');
});

check('the order list sorts in the query, not on the page', () => {
  const adminDoc = new JSDOM(adminHtml).window.document;
  const sort = adminDoc.getElementById('orders-sort');
  assert.ok(sort, '#orders-sort is missing from admin.html');
  assert.equal(sort.options.length, 0, 'options are built in JS from AdminApi.ORDER_SORTS');

  assert.ok(/const ORDER_SORT_DEFAULT = 'NEWEST'/.test(adminSrc), 'Terbaru stays the default order');
  [['NEWEST', 'Terbaru'], ['OLDEST', 'Terlama'],
   ['TOTAL_DESC', 'Tagihan tertinggi'], ['TOTAL_ASC', 'Tagihan terendah']].forEach(([value, label]) => {
    assert.ok(adminSrc.includes(`{ value: '${value}', label: '${label}', by:`), `${label} option`);
  });
  assert.ok(!/COURIER_ASC|COURIER_DESC/.test(adminSrc), 'courier is a filter, not a sort');

  // Re-sorting the loaded rows would order 25 of N; the request must do it.
  const pageBlock = blockAt(adminSrc, 'const buildPage = (withTrip, withTracking, withFees, withReceipts, withSettlement, withOrderTimezone, withChannel) => {');
  assert.ok(/sortBy\.forEach\(\(\[column, ascending\]\)/.test(pageBlock), 'the sort must reach PostgREST');
  assert.ok(/range\(from, to\)/.test(pageBlock), 'sorting must not bypass paging');
  assert.ok(!/rows\.sort\(|list\.sort\(/.test(adminSrc), 'no client-side sort of a single page');

  // Every sort ends with an id tiebreak, or a page boundary can repeat a row.
  const sorts = [...adminSrc.matchAll(/\{ value: '(\w+)', label: '[^']+', by: \[(.*?)\] \}/g)];
  assert.equal(sorts.length, 4, 'four sorts: newest, oldest, highest and lowest total');
  sorts.forEach(([, value, by]) => {
    assert.ok(/\['id', (true|false)\]$/.test(by), `${value} needs an id tiebreak`);
  });
});

check('the courier filter narrows the query', () => {
  const adminDoc = new JSDOM(adminHtml).window.document;
  assert.ok(adminDoc.getElementById('orders-kurir'), '#orders-kurir is missing from admin.html');
  assert.equal(adminDoc.querySelectorAll('#orders-kurir option').length, 0, 'options are built in JS');

  // The menu comes from COURIERS, so it cannot offer a label the shop never writes.
  const builder = blockAt(adminSrc, 'const renderCourierFilterOptions = () => {');
  assert.ok(/courierList\(\)/.test(builder), 'the options must come from the editable courier list');
  assert.ok(/Semua kurir/.test(builder), 'the clear choice must be there');

  const pageBlock = blockAt(adminSrc, 'const buildPage = (withTrip, withTracking, withFees, withReceipts, withSettlement, withOrderTimezone, withChannel) => {');
  assert.ok(/if \(courier !== 'ALL'\) request = request\.eq\('courier', courier\)/.test(pageBlock),
    'the filter must narrow the request, not the rows on screen');
  assert.ok(/const courier = String\(query\.courier \|\| 'ALL'\)/.test(adminSrc), 'read from the query');

  // Filtering, not sorting: the summary and the empty state must say so.
  assert.ok(/const courier = String\(meta\.courier \|\| ORDER_FILTER_ALL\)/.test(adminSrc)
    && /courier !== ORDER_FILTER_ALL/.test(adminSrc),
  'a courier filter counts as filtering for the "(difilter)" summary');

  const applyBlock = blockAt(adminSrc, 'const applyOrderFilters = () => {');
  assert.ok(/els\.ordersKurir\?\.value/.test(applyBlock), 'the control feeds the query');
  assert.ok(/String\(els\.ordersKurir\?\.value \|\| 'ALL'\)/.test(applyBlock),
    'an empty select must mean "Semua kurir", not a filter on ""');
  assert.ok(/ordersQuery: \{ status, search, trip, courier, sort, page: 1 \}/.test(applyBlock),
    'and it is kept alongside the other filters');
  assert.ok(/els\.ordersKurir\?\.addEventListener\('change', applyOrderFilters\)/.test(adminSrc),
    'the control must be wired like status and trip');
});

check('a filter change keeps the chosen sort', () => {
  const block = blockAt(adminSrc, 'const applyOrderFilters = () => {');
  assert.ok(/normalizeOrderSort\(els\.ordersSort\?\.value\)/.test(block), 'the sort is read from the control');
  assert.ok(/ordersQuery: \{ status, search, trip, courier, sort, page: 1 \}/.test(block),
    'a filter change must not drop the sort');
  assert.ok(/renderOrderQuery\(\{ status, search, trip, courier, sort \}\)/.test(block),
    'and the control must keep showing it');
  assert.ok(/els\.ordersSort\?\.addEventListener\('change', applyOrderFilters\)/.test(adminSrc),
    'the control must be wired to the same handler as status and trip');
});

check('.hidden actually hides, even on a .btn', () => {
  // The custom block is emitted after the utilities, so .btn-ghost's inline-flex
  // beat .hidden: the Reset button and the WhatsApp link both stayed visible.
  assert.ok(/\.hidden\s*\{\s*display:\s*none\s*!important;/.test(adminHtml), 'admin.html needs the guard');
  assert.ok(/\.hidden\s*\{\s*display:\s*none\s*!important;/.test(read('cek.html')), 'cek.html needs it too');
});

check('Reset appears for a courier or sort change too', () => {
  const block = arrowBlockAt(adminSrc, 'const renderOrderQuery = (query = {}) => {');
  assert.ok(/courier === ORDER_FILTER_ALL/.test(block), 'the courier filter must count as a change');
  assert.ok(/sort === AdminApi\.ORDER_SORT_DEFAULT/.test(block), 'a non-default sort must count as a change');
});

check('the order list asks for the resi columns it renders', () => {
  assert.match(adminSrc, /tracking_number, tracking_url/,
    'fetching without these columns made a shipped order print "—" for its resi');
  const rowBlock = blockAt(adminSrc, 'const buildOrderRow = (order, productsById, tripsById = new Map()) => {');
  assert.match(rowBlock, /order\.tracking_number/);
  assert.match(rowBlock, /order\.tracking_url/);
});

check('a search term that sanitises away does not claim to filter', () => {
  const block = arrowBlockAt(adminSrc, 'const renderOrders = (orders, products, meta = {}) => {');
  assert.match(block, /Boolean\(sanitizeFilterTerm\(search\)\)/,
    'a "%" search is stripped to nothing before the request');
});

check('a filter change during a request is queued, not dropped', () => {
  const block = arrowBlockAt(adminSrc, 'const loadOrders = async ({ quiet = false } = {}) => {');
  assert.match(block, /ordersReloadQueued = true/, 'a busy load must remember the newer query');
  assert.match(block, /orderQueryKey\(AdminStore\.get\(\)\.ordersQuery\) !== requestedKey/,
    'an older response must not paint over the newer controls');
  assert.match(block, /revision !== ordersRevision/,
    'a status change during the fetch must win over the stale response');
  assert.match(block, /loadOrders\(\{ quiet: true \}\)/, 'the queued load must run after the request');
});

check('a filtered page reloads when its last row leaves', () => {
  const local = blockAt(adminSrc, 'const applyStatusLocally = (orderId, nextStatus) => {');
  assert.match(local, /return \{ removed, remaining: rows\.length, total \}/);
  const apply = blockAt(adminSrc, 'const applyStatus = async (orderId, status, control, tracking = null) => {');
  assert.match(apply, /local\.removed && local\.remaining === 0 && local\.total > 0/);
  assert.match(apply, /loadOrders\(\{ quiet: true \}\)/, 'an empty page must fetch the next match');
});

check('a renamed courier resets an active courier filter', () => {
  const block = blockAt(adminSrc, 'const refreshLookups = async () => {');
  assert.match(block, /const courier = String\(els\.ordersKurir\?\.value/);
  assert.match(block, /courier !== query\.courier/);
  assert.match(block, /loadOrders\(\{ quiet: true \}\)/, 'the table must not stay filtered by the old label');
});

check('unrelated store updates do not rebuild the order rows', () => {
  const block = arrowBlockAt(adminSrc, 'const renderOrders = (orders, products, meta = {}) => {');
  assert.match(block, /lastOrdersRender\.orders === orders/);
  assert.match(block, /if \(sameRender\) return;/, 'a staged status or message must survive');
});

check('sign-out closes the tracking dialog and drops queued work', () => {
  assert.match(adminSrc, /trackingRequest\.orderId = ''/);
  assert.match(adminSrc, /trackingDialog\?\.close/);
  assert.match(adminSrc, /ordersReloadQueued = false/);
  assert.match(adminSrc, /const session = AdminStore\.get\(\)\.session;[\s\S]{0,80}if \(!session\) return false/,
    'a signed-out panel must not fetch orders');
  assert.match(adminSrc, /result = await AdminApi\.fetchOrders\(query\);[\s\S]{0,120}AdminStore\.get\(\)\.session !== session/,
    'an in-flight response from the old session must be discarded');
});

/* ==========================================================================
 * trip attribution (0.11.0)
 * ==========================================================================*/
section('trip attribution');

const tripsMigration = read('supabase/migrations/0.11.0-trip-attribution.sql');

check('an order is stamped with the trip that was active', () => {
  const fn = sqlBlock(sql, 'create or replace function public.submit_jastip_order');
  assert.match(fn, /from public\.trips t\s+where t\.is_active/, 'the RPC must look up the active trip');
  assert.match(fn, /insert into public\.orders \([\s\S]*trip_id, trip_city/, 'the order row must carry the trip');
  // No trip to belong to is a refusal, not a null column: an unattributed order
  // is the exact problem this column exists to prevent.
  assert.match(fn, /if v_trip_id is null then[\s\S]*TRIP_NOT_CONFIGURED/);
});

check('only one trip can be active at a time', () => {
  for (const [name, src] of [['schema.sql', sql], ['migration', tripsMigration]]) {
    assert.match(
      src,
      /create unique index if not exists trips_one_active_idx\s+on public\.trips \(is_active\)\s+where is_active/,
      `${name}: the partial unique index is what makes "active" unambiguous`
    );
  }
});

check('anon cannot read trips', () => {
  for (const [name, src] of [['schema.sql', sql], ['migration', tripsMigration]]) {
    assert.match(src, /alter table public\.trips\s+enable row level security/, `${name}: RLS off is a leak`);
  }
  const policies = sql.slice(sql.indexOf('-- trips ---'), sql.indexOf('-- products ---'));
  assert.ok(policies.length > 0, 'trips policies are missing');
  assert.ok(!/to anon/.test(policies), 'trips must never be readable by anon');
  assert.match(sql, /grant select, insert, update, delete on table public\.trips to authenticated;/);
  assert.ok(!/grant[^;]*on table public\.trips[^;]*to anon/.test(sql));
});

check('saving a trip writes the row and the storefront mirror together', () => {
  const save = sqlBlock(sql, 'create or replace function public.admin_save_trip');
  assert.match(save, /perform public\.assert_admin\(\)/);
  assert.match(
    save,
    /update public\.trip_settings[\s\S]*destination_city\s+= v_trip\.city/,
    'the mirror is what keeps the banner and the cached storefront correct'
  );
  const start = sqlBlock(sql, 'create or replace function public.admin_start_trip');
  assert.match(start, /perform public\.assert_admin\(\)/);
  assert.match(start, /set is_active\s+= false[\s\S]*where is_active/, 'starting a trip archives the old one');
  assert.match(start, /update public\.trip_settings/);
});

check('every migration and schema.sql define the same functions', () => {
  // Each function is compared against the delta that defined it *last*: an
  // older migration is history and must not be edited to keep a test happy.
  const owners = {
    submit_jastip_order: migration038,
    admin_save_trip: migration037,
    admin_start_trip: migration037,
    admin_copy_products: migration021,
  };
  for (const [name, migration] of Object.entries(owners)) {
    const marker = `create or replace function public.${name}`;
    assert.ok(sqlBlock(migration, marker), `${name} is missing from its migration`);
    assert.equal(sqlBlock(migration, marker), sqlBlock(sql, marker), `${name} has drifted`);
  }
});

check('the backfill attributes old orders once, never twice', () => {
  for (const [name, src] of [['schema.sql', sql], ['migration', tripsMigration]]) {
    assert.match(src, /update public\.orders o\s+set trip_id\s+= t\.id/, `${name}: no backfill`);
    assert.match(src, /and o\.trip_id is null/, `${name}: the backfill must be idempotent`);
  }
});

check('two trips to the same city are distinguishable', () => {
  const first = tripLabel({ city: 'Bandung', close_date: '2026-11-01T10:00:00Z' });
  const second = tripLabel({ city: 'Bandung', close_date: '2026-12-01T10:00:00Z' });
  assert.notEqual(first, second, 'same city, different trips, same label');
  assert.match(first, /^Bandung/);
  assert.equal(tripLabel(null), 'Trip tanpa lokasi');
});

check('the order list still renders without 0.11.0 or 0.15.0', () => {
  // Each optional column pair cannot be asked for before it exists: the list
  // must walk back to the oldest shape instead of blanking the panel.
  assert.match(adminSrc, /const ORDER_SELECT_BASE =/);
  assert.match(adminSrc, /const ORDER_SELECT_TRIP = ', trip_id, trip_city'/);
  assert.match(adminSrc, /const ORDER_SELECT_TRACKING = ', tracking_number, tracking_url'/);
  assert.match(adminSrc, /const ORDER_SELECT_FEES_BASE = ', order_fees\(id, label, amount\)'/);
  assert.match(
    adminSrc,
    /const ORDER_SELECT_FEES = ', order_fees\(id, label, amount, order_fee_receipts\(/,
    '0.26.0 receipts are an optional embedded relation'
  );
  assert.match(
    adminSrc,
    /SCHEMA_ERROR_CODES = \[[^\]]*'PGRST200'/,
    'a missing embedded relationship (order_fees) must retry too'
  );
  assert.match(
    adminSrc,
    /candidate\.withOrderTimezone, candidate\.withChannel,/,
    'the attempt ladder must carry every optional pair, including the 0.39.0 channel snapshot'
  );
  assert.match(adminSrc, /withFees: false, withTracking: false, withTrip: false \}/, 'the fallback ladder must include the oldest shape');
  assert.match(
    adminSrc,
    /isMissingSchema\(pageResult\.error\)[\s\S]*chosen = attempts\[index\][\s\S]*runAttempt\(chosen\)/,
    'a missing column must retry, not blank the panel'
  );
  assert.match(adminSrc, /trackingColumns = chosen\.withTracking/, 'the successful shape is remembered');
  assert.match(adminSrc, /orderTimezoneColumns = chosen\.withOrderTimezone/, 'the order-zone shape is remembered');
  assert.match(adminSrc, /feesColumns = chosen\.withFees/, 'the fee shape is remembered');
  assert.match(adminSrc, /feeReceiptColumns = chosen\.withReceipts/, 'the receipt shape is remembered');
  assert.match(adminSrc, /settlementColumns = chosen\.withSettlement/, 'the settlement shape is remembered');
  assert.match(adminSrc, /order_fee_receipts: receipt \? \[receipt\] : \[\]/, 'the one-to-one embed is normalised to an array');
  assert.match(adminSrc, /\.map\(normalizeOrderFees\)/, 'the order page normalises receipt embeds on read');
  assert.match(adminSrc, /attribution: tripAttribution !== false/);
});

check('a failed trips read does not claim 0.11.0 is missing', () => {
  // The orders select proves the columns exist; the Trips list is a separate
  // read and can fail on its own without meaning the migration is missing.
  assert.match(adminSrc, /const attribution = orders\.attribution !== false;/);
  assert.doesNotMatch(
    adminSrc,
    /attribution = orders\.attribution !== false && tripsResult\.status === 'fulfilled'/,
    'the trips read must not gate attribution'
  );
  assert.match(adminSrc, /setMigrationNote\(els\.ordersTripNote, els\.tplOrdersTripNote, !available\)/);
  assert.match(adminHtml, /<p id="orders-trip-note"[^>]*><\/p>/, 'no warning text in the static markup');
  assert.match(adminHtml, /<template id="tpl-orders-trip-note">/);
});

check('orders can be filtered by trip', () => {
  assert.match(adminSrc, /if \(withTrip && trip !== 'ALL'\) request = request\.eq\('trip_id', trip\)/);
  assert.match(adminHtml, /id="orders-trip"/);
  assert.match(adminHtml, /id="orders-trip-field"/);
  // The filter is hidden, not shown empty, when the schema is older.
  assert.match(adminSrc, /els\.ordersTripField\?\.classList\.toggle\('hidden', !available\)/);
});

check('the trip filter is a combobox with the search inside its panel', () => {
  const tripDoc = new JSDOM(adminHtml).window.document;
  const field = tripDoc.getElementById('orders-trip-field');
  const panel = tripDoc.getElementById('orders-trip-panel');
  const search = tripDoc.getElementById('orders-trip-search');
  const button = tripDoc.getElementById('orders-trip-button');
  const select = tripDoc.getElementById('orders-trip');

  assert.ok(field && panel && search && button && select, 'the combobox parts all exist');
  assert.ok(field.contains(panel), 'the panel is anchored inside the field');
  assert.ok(panel.contains(search), 'the search input sits inside the open panel');
  assert.equal(search.getAttribute('role'), 'combobox');
  assert.equal(search.getAttribute('aria-controls'), 'orders-trip-options');
  assert.equal(button.getAttribute('aria-haspopup'), 'listbox');
  assert.equal(button.getAttribute('aria-controls'), 'orders-trip-panel');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.ok(tripDoc.getElementById('orders-trip-label'), 'the button carries the selected label');
  assert.ok(select.classList.contains('hidden'), 'the native select is the hidden value holder');
  assert.equal(select.getAttribute('aria-hidden'), 'true');
  assert.ok(tripDoc.querySelector('#orders-trip-options[role="listbox"]'));
  assert.ok(tripDoc.getElementById('orders-trip-empty'));
  assert.doesNotMatch(adminHtml, /<option[^>]*>\s*-{3,}/, 'no ---------- separator row');

  assert.match(adminSrc, /const selectTripFilterValue = /, 'one selection path');
  assert.match(adminSrc, /const moveTripFilterActive = /);
  assert.match(adminSrc, /event\.key === 'Escape'/);
  assert.match(adminSrc, /document\.addEventListener\('click'[\s\S]{0,160}contains\(event\.target\)/,
    'a click outside closes the panel');
});

check('the combobox filters live and keeps the selected trip label', () => {
  const dom = new JSDOM(adminHtml);
  const document = dom.window.document;
  const uiBody = blockAt(adminSrc, 'const AdminUI = (() => {');
  assert.ok(uiBody, 'AdminUI is where the tests expect it');
  const ctx = vm.createContext({
    console,
    document,
    window: dom.window,
    AdminApi: { supportsTripScaling: () => true, tripScalingMissing: () => false },
    AdminStore: { get: () => ({}) },
  });
  vm.runInContext(`${configSrc}\n${uiBody})();\nglobalThis.__ui = AdminUI;`, ctx);
  const ui = ctx.__ui;
  ui.cacheElements();

  const trips = [
    { id: 't1', city: 'Jastip Bangkok', close_date: '2027-01-10T00:00:00Z', is_active: true },
    { id: 't2', city: 'Jastip China', close_date: '2026-12-01T00:00:00Z' },
  ];
  const options = () => [...document.querySelectorAll('#orders-trip-options [role="option"]')];
  const panel = document.getElementById('orders-trip-panel');
  const label = document.getElementById('orders-trip-label');

  ui.renderTripFilterOptions(trips, { selected: 'ALL' });
  assert.deepEqual(options().map((item) => item.dataset.value), ['ALL', 't1', 't2']);
  assert.equal(options()[0].textContent, 'Semua trip', '"Semua trip" stays first');
  assert.equal(label.textContent, 'Semua trip');

  ui.setTripFilterOpen(true);
  assert.equal(panel.classList.contains('hidden'), false, 'opening shows the panel');
  assert.equal(document.getElementById('orders-trip-button').getAttribute('aria-expanded'), 'true');
  assert.equal(document.activeElement, document.getElementById('orders-trip-search'), 'the search is focused on open');

  ui.filterTripOptionList('china');
  assert.deepEqual(options().map((item) => item.dataset.value), ['t2'], 'typing narrows the visible list');
  assert.equal(document.getElementById('orders-trip-empty').classList.contains('hidden'), true);

  ui.filterTripOptionList('zzz');
  assert.equal(options().length, 0);
  assert.equal(document.getElementById('orders-trip-empty').classList.contains('hidden'), false);
  assert.match(document.getElementById('orders-trip-empty').textContent, /Tidak ada trip/);

  // A selected trip outside the new page keeps its label instead of resetting.
  ui.renderTripFilterOptions([trips[1]], { selected: 't1' });
  assert.equal(document.getElementById('orders-trip').value, 't1');
  assert.match(label.textContent, /Jastip Bangkok/);

  // The list is a view: filtering never rewrites the value holder.
  ui.filterTripOptionList('china');
  assert.equal(document.getElementById('orders-trip').value, 't1');

  ui.setTripFilterOpen(false);
  assert.equal(panel.classList.contains('hidden'), true);
  assert.equal(document.getElementById('orders-trip-button').getAttribute('aria-expanded'), 'false');
});

check('the customer lookup learns nothing about trips', () => {
  const fn = sqlBlock(sql, 'create or replace function public.lookup_order');
  assert.ok(!/trip_id|trip_city/.test(fn), 'the public lookup must not expose trip internals');
});

/* ==========================================================================
 * trip quotas (0.12.0)
 * ==========================================================================*/
section('trip quotas');

const quotMigration = read('supabase/migrations/0.12.0-trip-quotas.sql');

check('starting a trip defaults to archiving the old catalogue', () => {
  const fn = sqlBlock(sql, 'create or replace function public.admin_start_trip');
  assert.match(fn, /p_product_mode\s+text default 'FRESH'/, 'FRESH is the default');
  assert.match(fn, /if v_mode = 'FRESH' then[\s\S]*set archived_at = now\(\)/, 'FRESH archives');
  assert.match(fn, /where archived_at is null/, 'only active rows are archived');
  assert.match(fn, /'archived',\s+v_archived/, 'the panel is told how many were archived');
});

check('KEEP mode still restocks the active catalogue', () => {
  const fn = sqlBlock(sql, 'create or replace function public.admin_start_trip');
  assert.match(
    fn,
    /set quota_available = quota_per_trip\s+where archived_at is null/,
    'KEEP restocks only rows still on sale'
  );
  assert.match(fn, /'restocked',\s+v_restocked/);
});

check('the order path refuses archived products', () => {
  const submit = sqlBlock(sql, 'create or replace function public.submit_jastip_order');
  assert.match(
    submit,
    /where p\.id = any \(v_seen\)\s+and p\.archived_at is null/,
    'an archived product must look missing to a stale cart'
  );
  assert.match(submit, /and p\.archived_at is null\s+order by p\.id/, 'the lock query skips archived rows');
  assert.match(submit, /if v_locked <> array_length\(v_seen, 1\)/, 'a row that vanished must not shrink the order');
  assert.match(submit, /set quota_available = quota_available - v_row\.quantity/, 'ordering still deducts');
  assert.ok(!/quota_per_trip/.test(submit), 'ordering must not read the allowance');
});

check('the public catalogue hides archived products', () => {
  assert.match(
    sql,
    /create policy products_public_read[\s\S]{0,200}using \(archived_at is null\)/,
    'buyers must not see archived rows'
  );
  assert.match(
    sql,
    /create policy products_admin_read[\s\S]{0,200}using \(public\.is_admin\(\)\)/,
    'admins still read the archive'
  );
});

check('copying products creates fresh rows in the active trip', () => {
  const fn = sqlBlock(sql, 'create or replace function public.admin_copy_products');
  assert.ok(fn, 'missing public.admin_copy_products()');
  assert.match(fn, /perform public\.assert_admin\(\)/);
  assert.match(fn, /select t\.id into v_active_trip from public\.trips t where t\.is_active/);
  assert.match(
    fn,
    /quota_available, quota_per_trip, image_url, description,\s+trip_id, archived_at/,
    'the copy carries the catalogue fields'
  );
  assert.match(
    fn,
    /v_quota, v_quota, v_src\.image_url, v_src\.description,\s+v_active_trip, null/,
    'fresh quota and active trip'
  );
  assert.match(fn, /Produk yang sama dipilih lebih dari sekali/, 'duplicate ids are rejected');
});

check('the panel offers FRESH/KEEP and an archive view', () => {
  assert.match(adminHtml, /name="trip-start-products" value="FRESH"/);
  assert.match(adminHtml, /name="trip-start-products" value="KEEP"/);
  assert.match(adminHtml, /data-products-view="archived"/);
  assert.match(adminHtml, /data-action="copy"/);
  assert.match(adminHtml, /data-action="restore"/, 'archived rows can be restored');
  assert.match(adminSrc, /restoreProduct\(productId, button\)/, 'the restore action is wired');
  assert.match(adminSrc, /update\(\{ archived_at: null \}\)/, 'restore clears archived_at');
  assert.match(adminSrc, /Pulihkan \$\{name\} ke katalog aktif/, 'the restore button is labelled');
  assert.match(adminSrc, /product_mode: mode/);
  assert.match(adminSrc, /p_product_mode = trip\.product_mode/, 'the mode is only sent when 0.21.0 is present');
  assert.match(adminSrc, /copyProducts\(values\.sourceTripId, items\)/);
  assert.match(adminSrc, /isArchived\(product\) === showArchived/, 'the Produk tab filters the archive view');
  assert.match(adminSrc, /PRODUCT_COLUMNS_BASE/, 'the old column list is the fallback');
  assert.match(adminSrc, /isMissingSchema\(result\.error\)/, 'a pre-0.21 database still lists products');
});

check('the 0.21.0 note only appears on a confirmed schema miss', () => {
  assert.match(adminSrc, /let productCatalogCapability = null/);
  assert.match(adminSrc, /const productCatalogMissing = \(\) => productCatalogCapability === false/);
  assert.match(adminSrc, /const setProductCatalogAvailable = \(available, missing = false\)/);
  assert.match(adminSrc, /setMigrationNote\(els\.productsCatalogNote, els\.tplProductsCatalogNote, missing\)/);
  assert.match(adminSrc, /setMigrationNote\(els\.tripStartProductsNote, els\.tplTripStartProductsNote, missing\)/);
  assert.match(adminSrc, /AdminApi\.productCatalogMissing\(\)/);
  assert.match(adminSrc, /productCatalogCapability !== false/, 'a transient failure must not force the old columns');
  assert.match(adminHtml, /<p id="products-catalog-note"[^>]*><\/p>/, 'no warning text in the static markup');
  assert.match(adminHtml, /<template id="tpl-products-catalog-note">/);
  assert.match(adminHtml, /<template id="tpl-trip-start-products-note">/);
});

section('trip scaling and product paging (0.22.0)');

check('the trip list is one server page with search, counts and an archive flag', () => {
  for (const [name, src] of [['schema.sql', sql], ['migration', migration022]]) {
    const fn = sqlBlock(src, 'create or replace function public.admin_list_trips');
    assert.ok(fn, `${name}: missing admin_list_trips()`);
    assert.match(fn, /perform public\.assert_admin\(\)/);
    assert.match(fn, /p_include_archived/);
    assert.match(fn, /least\(greatest\(coalesce\(p_limit, 50\), 1\), 200\)/, `${name}: the page size is bounded`);
    assert.match(fn, /t\.archived_at is null or t\.is_active/, `${name}: the active trip is always listed`);
    assert.match(fn, /order_count/, `${name}: the list shows order counts`);
    assert.match(fn, /product_count/, `${name}: the list shows product counts`);
    assert.match(fn, /'rows', v_rows, 'total', v_total/, `${name}: returns the page and the total`);
    assert.match(src, /grant execute on function public\.admin_list_trips[\s\S]{0,80}to authenticated/);
  }
});

check('the active trip cannot be archived, and restoring clears the flag', () => {
  for (const [name, src] of [['schema.sql', sql], ['migration', migration022]]) {
    const fn = sqlBlock(src, 'create or replace function public.admin_set_trip_archive');
    assert.ok(fn, `${name}: missing admin_set_trip_archive()`);
    assert.match(fn, /perform public\.assert_admin\(\)/);
    assert.match(fn, /v_trip\.is_active and coalesce\(p_archived, false\)/);
    assert.match(fn, /hint = 'TRIP_ACTIVE'/);
    assert.match(fn, /set archived_at = case when coalesce\(p_archived, false\) then now\(\) else null end/);
  }
});

check('the recent-trip index matches the default list query', () => {
  for (const [name, src] of [['schema.sql', sql], ['migration', migration022]]) {
    assert.match(
      src,
      /create index if not exists trips_recent_idx[\s\S]{0,80}where archived_at is null/,
      `${name}: missing the partial index`
    );
  }
});

check('the panel pages trips, products and the copy source', () => {
  assert.match(adminHtml, /id="trips-body"/);
  assert.match(adminHtml, /id="trips-search"/);
  assert.match(adminHtml, /id="trips-show-archived"/);
  assert.match(adminHtml, /id="trips-prev"/);
  assert.match(adminHtml, /id="trips-note"/);
  assert.match(adminHtml, /id="products-prev"/);
  assert.match(adminHtml, /id="copy-trip-search"/);
  assert.match(adminHtml, /id="orders-trip-search"/);
  assert.match(adminHtml, /id="tpl-trip-row"/);

  assert.match(adminSrc, /admin_list_trips/);
  assert.match(adminSrc, /TRIP_PAGE_SIZE = 10/);
  assert.match(adminSrc, /PRODUCT_PAGE_SIZE = 25/);
  assert.match(adminSrc, /const fetchTripsByIds = async/);
  assert.match(adminSrc, /const setTripArchived = async/);
  assert.match(adminSrc, /const fetchProductsByTrip = async/);
  assert.match(adminSrc, /const fetchProductsByIds = async/);
  assert.match(adminSrc, /const countProducts = async/);
  assert.match(adminSrc, /const renderTripsList =/);
  assert.match(adminSrc, /count: 'exact'/, 'the product page asks for the total');
  assert.match(adminSrc, /\.range\(from, from \+ size - 1\)/, 'the product page is a range');
  assert.match(adminSrc, /orderProducts: result\.orderProducts/, 'order rows get their own product names');
  assert.match(adminSrc, /fetchProductsByTrip\(source\)/, 'the copy dialog loads one source trip');
  assert.match(adminSrc, /renderTripsList\(state\.trips/, 'the store paints the Trips page');
  assert.match(adminSrc, /els\.tripsNote/, 'a pre-0.22 database gets a note');
});

check('a pre-0.22 database keeps the old unbounded read and disables the search', () => {
  assert.match(adminSrc, /Pre-0\.22 has no server-side paging\/search/);
  assert.match(adminSrc, /els\.tripsSearch\.disabled = !scalingSupported/);
  assert.match(adminSrc, /scaling: false/);
  assert.match(adminSrc, /tripScalingSupported/);
  assert.match(adminSrc, /supportsTripScaling/);
});

check('the Produk tab filters and sorts on the server, not the loaded page', () => {
  ['products-category', 'products-availability', 'products-sort', 'products-search', 'products-filter-clear']
    .forEach((id) => assert.match(adminHtml, new RegExp(`id="${id}"`), `#${id} is missing`));

  assert.match(adminSrc, /sanitizeFilterTerm\(search\)/, 'the search term is sanitized');
  assert.match(adminSrc, /\.or\(`name\.ilike\.%\$\{term\}%,store_location\.ilike\.%\$\{term\}%`\)/,
    'the search covers the name and the store');
  assert.match(adminSrc, /\.eq\('category', category\)/, 'the category filter is a server filter');
  assert.match(adminSrc, /\.gt\('quota_available', 0\)/, 'Tersedia means quota > 0');
  assert.match(adminSrc, /\.eq\('quota_available', 0\)/, 'Habis means quota = 0');
  assert.match(adminSrc, /sortSpec\.orders\.forEach/, 'the sort is applied in the request, not the page');

  assert.match(adminSrc, /PRODUCT_SORTS = Object\.freeze/);
  for (const id of ['NEWEST', 'OLDEST', 'QUOTA_ASC', 'QUOTA_DESC', 'PRICE_ASC', 'PRICE_DESC', 'FEE_ASC', 'FEE_DESC']) {
    assert.match(adminSrc, new RegExp(`id: '${id}'`), `missing sort ${id}`);
  }
  assert.match(adminSrc, /PRODUCT_SORT_DEFAULT = 'NEWEST'/);
  assert.match(adminSrc, /const normalizeProductSort =/, 'an unknown sort value must fall back');

  assert.match(adminSrc, /const requestId = \+\+productsRequestId/, 'a product request carries an id');
  assert.match(adminSrc, /requestId !== productsRequestId/, 'a stale product response is discarded');
  assert.match(
    adminSrc,
    /const applyProductFilters = \(\) => \{[\s\S]*?productsQuery:[\s\S]*?productsPage: 1[\s\S]*?loadProducts\(\);/,
    'a filter change resets the page and re-reads'
  );
  assert.match(adminSrc, /renderProductQuery\(state\.productsQuery\)/);
  assert.match(adminSrc, /queueProductSearch = debounce\(applyProductFilters, 300\)/);
  assert.match(adminSrc, /Tidak ada produk yang cocok dengan filter/, 'an empty filtered list explains itself');
});

check('the 0.22.0 note only appears on a confirmed schema miss', () => {
  assert.match(adminSrc, /const tripScalingKnown = \(\) => tripScaling !== null/);
  assert.match(adminSrc, /const tripScalingMissing = \(\) => tripScaling === false/);
  assert.match(adminSrc, /scalingMissing = false/);
  assert.match(
    adminSrc,
    /setMigrationNote\(els\.tripsNote, els\.tplTripsNote, !scalingSupported && scalingMissing\)/,
    'an unknown capability must keep the migration note hidden'
  );
  assert.match(adminSrc, /AdminApi\.tripScalingMissing\(\)/);
  assert.match(adminSrc, /scalingSupported: state\.tripScalingSupported \|\| AdminApi\.supportsTripScaling\(\)/);
  assert.match(adminHtml, /<p id="trips-note"[^>]*><\/p>/, 'no warning text in the static markup');
  assert.match(adminHtml, /<template id="tpl-trips-note">/);
});

check('a trip code is short, stable and timezone-aware', () => {
  assert.equal(tripCode({ city: 'Yogyakarta', close_date: '2027-01-10T06:15:00Z' }), 'YOG-2027-01');
  assert.equal(tripCode({ city: 'Bandung', created_at: '2026-12-10T06:15:00Z' }), 'BAN-2026-12');
  assert.equal(tripCode({ city: '' }), 'TRIP');
});

check('the allowance survives a re-run and a fresh install', () => {
  for (const [name, src] of [['schema.sql', sql], ['migration', quotMigration]]) {
    assert.match(src, /add column if not exists quota_per_trip int/, `${name}: no additive column`);
    assert.match(
      src,
      /update public\.products set quota_per_trip = quota_available where quota_per_trip is null/,
      `${name}: the backfill must be idempotent`
    );
    assert.match(src, /alter column quota_per_trip set not null/, `${name}: nullable allowance`);
    assert.match(src, /check \(quota_per_trip >= 0\)/, `${name}: negative allowance allowed`);
  }
  assert.match(sql, /quota_per_trip   int         not null/, 'a fresh install needs the column too');
});

check('a new trip does not touch orders', () => {
  const fn = sqlBlock(sql, 'create or replace function public.admin_start_trip');
  assert.ok(!/update public\.orders/.test(fn), 'starting a trip must not rewrite history');
});

check('changing the allowance moves what is left by the same amount', () => {
  // Nothing taken yet, allowance 10 -> 15: five more available.
  assert.equal(quotaAvailableForCapacity(10, 10, 15), 15);
  // Three taken (10 left of 13), allowance 13 -> 10: takes three away.
  assert.equal(quotaAvailableForCapacity(10, 13, 10), 7);
  // Saving the form without touching the number changes nothing.
  assert.equal(quotaAvailableForCapacity(7, 10, 10), 7);
  // Lowering below what is already sold stops at zero, never negative.
  assert.equal(quotaAvailableForCapacity(1, 10, 2), 0);
  // Junk in, zero out — never NaN.
  assert.equal(quotaAvailableForCapacity(undefined, null, '7'), 7);
  assert.equal(quotaAvailableForCapacity(3, 3, undefined), 0);
});

check('the panel edits the allowance, not the remainder', () => {
  assert.match(adminSrc, /quota_per_trip: Math\.trunc\(quota\)/, 'the form field writes quota_per_trip');
  assert.match(adminSrc, /quotaAvailableForCapacity\(\s*previous\.quota_available/, 'the edit adjusts the remainder');
  assert.match(adminSrc, /quota_available: values\.row\.quota_per_trip/, 'a new product starts full');
  assert.match(adminHtml, /for="product-quota">Kuota per trip</, 'the label must say what the number is');
});

check('two admins editing the same allowance cannot lose stock', () => {
  // The remainder is written as a difference, so it is only correct if the
  // allowance it was computed from is still there.
  assert.match(adminSrc, /if \(Number\.isFinite\(expectedPerTrip\)\) request = request\.eq\('quota_per_trip', expectedPerTrip\)/);
  assert.match(adminSrc, /error\?\.code === 'KUOTA_BERUBAH'/);
});

check('the Produk tab is repainted after a restock', () => {
  const start = blockAt(adminSrc, 'const handleStartTrip = async');
  assert.match(start, /await refreshProductQuotas\(\)/, 'otherwise the quotas on screen are one trip old');
});

/* ==========================================================================
 * Footer tagline — admin-editable, and blank means nothing (0.13.0)
 * ==========================================================================*/
section('footer tagline');

const cekHtml = read('cek.html');
const cekSrc = read('js/cek.js');
const schemaSql = read('supabase/schema.sql');
const taglineMigration = read('supabase/migrations/0.13.0-footer-tagline.sql');

const footerDoc = new JSDOM('<footer><p id="footer-tagline" class="mt-1 hidden"></p></footer>').window.document;
const footerCtx = vm.createContext({
  console,
  document: footerDoc,
  window: { location: { href: 'https://example.test/' } },
});
vm.runInContext(`${configSrc}\n;globalThis.__paintFooter = renderFooterTagline;`, footerCtx);
const paintFooter = footerCtx.__paintFooter;
const footerEl = footerDoc.getElementById('footer-tagline');

check('the footer line comes from the database, not from the markup', () => {
  for (const [name, page] of [['index.html', html], ['cek.html', cekHtml]]) {
    assert.match(page, /<p id="footer-tagline" class="[^"]*hidden[^"]*"><\/p>/, `${name} needs an empty, hidden slot`);
    assert.doesNotMatch(page, /Titip beli produk lokal langsung dari kota tujuan\. Bayar/, `${name} must not hard-code the sentence`);
  }
});

check('a blank tagline renders nothing at all', () => {
  for (const blank of [null, undefined, '', '   ', '\n\t ']) {
    paintFooter(blank);
    assert.equal(footerEl.classList.contains('hidden'), true, `"${blank}" must hide the element`);
    assert.equal(footerEl.textContent, '', 'and leave nothing behind');
  }
});

check('a tagline is painted as text, never as markup', () => {
  paintFooter('  Titip dari Bandung  ');
  assert.equal(footerEl.classList.contains('hidden'), false, 'visible once there is text');
  assert.equal(footerEl.textContent, 'Titip dari Bandung', 'trimmed before display');

  paintFooter('<img src=x onerror=alert(1)>');
  assert.equal(footerEl.querySelector('img'), null, 'markup must not become elements');
  assert.equal(footerEl.textContent, '<img src=x onerror=alert(1)>');
});

check('the storefront reads the tagline with the rest of the settings', () => {
  assert.match(appSrc, /pending_dp_expiry_minutes, footer_tagline/, 'the select must ask for it');
  assert.match(appSrc, /renderFooterTagline\(trip\?\.footer_tagline\)/);
});

check('cek.html reads the tagline without risking the lookup', () => {
  const api = blockAt(cekSrc, 'const fetchFooterTagline = async');
  assert.match(api, /select\('footer_tagline'\)/);
  assert.match(api, /catch \(error\)[\s\S]*return null/, 'a missing column must not throw');
  assert.match(cekSrc, /LookupApi\.fetchFooterTagline\(\)\.then\(renderFooterTagline\)/);
});

check('the panel saves store-wide settings apart from the trip RPC', () => {
  const save = blockAt(adminSrc, 'const saveSettings = async (patch)');
  assert.doesNotMatch(save, /footer_tagline/, 'the tagline moved to the Tampilan tab');
  assert.match(save, /if \(termsSupported\) values\.terms_text = patch\.terms_text \?\? null/, 'skipped when 0.17.0 is absent');
  assert.match(save, /update\(values\)/, 'one write for every supported setting');

  const trip = blockAt(adminSrc, 'const saveTrip = async');
  assert.doesNotMatch(trip, /footer_tagline|admin_whatsapp/, 'store-wide fields must not ride along with a trip save');
});

check('the tagline is saved with the brand bundle in one update', () => {
  const save = blockAt(adminSrc, 'const saveBranding = async');
  assert.match(save, /const \{ footer_tagline: tagline, \.\.\.branding \} = patch/, 'the column is split off the bundle');
  assert.match(save, /branding: normalizeBranding\(branding\)/, 'normalizeBranding() never sees the column');
  assert.match(save, /if \(taglineSupported && 'footer_tagline' in patch\)/, 'skipped when 0.13.0 is absent, and never cleared by omission');
  assert.match(save, /values\.footer_tagline = String\(tagline \?\? ''\)\.trim\(\) \|\| null/, 'blank is stored as null');
  assert.match(save, /update\(values\)/, 'one write for the bundle and the tagline');

  assert.match(
    adminSrc,
    /if \(AdminApi\.supportsTagline\(\)\) patch\.footer_tagline = tagline \|\| null/,
    'the form sends it only when the column exists'
  );
  assert.match(adminSrc, /over\('Teks footer', tagline, 200, els\.brandTagline\)/, 'the 200-character limit is re-checked before saving');
});

check('the panel hides the field on a database without the column', () => {
  const fetchBlock = blockAt(adminSrc, 'const fetchTrip = async');
  assert.match(fetchBlock, /if \(!result\.error\) \{[\s\S]*?applyTripCapabilities\(set\.flags\)/);
  assert.match(fetchBlock, /if \(!isMissingSchema\(error\)\) break;/, 'only a schema error disables it');
  assert.match(adminSrc, /TRIP_COLUMN_SETS[\s\S]*?TRIP_COLUMNS_BASE/, 'degrades instead of blanking the tab');
  assert.match(fetchBlock, /set\.warning/, 'a missing column names the migration to run');
  assert.match(adminSrc, /setTaglineAvailable\(AdminApi\.supportsTagline\(\)\)/);
  assert.match(adminHtml, /id="brand-tagline"[^>]*maxlength="200"/);
  assert.match(adminHtml, /id="brand-tagline-note"/);
  assert.doesNotMatch(adminHtml, /setting-tagline/, 'the Setting tab no longer owns the field');
  assert.match(
    adminSrc,
    /const locked = !available \|\| !brandingReady/,
    'a locked Tampilan tab must not re-enable the field'
  );
});

check('the column and its one-time carry-over are in the SQL', () => {
  assert.match(schemaSql, /footer_tagline\s+text/);
  assert.match(schemaSql, /trip_settings_tagline_len_chk check \(footer_tagline is null or length\(btrim\(footer_tagline\)\) <= 200\)/);
  assert.match(
    schemaSql,
    /if not exists \([\s\S]*column_name  = 'footer_tagline'[\s\S]*add column footer_tagline text;/,
    'the backfill must only run when the column is new'
  );
  assert.match(taglineMigration, /if not exists \(/);
  assert.match(taglineMigration, /add column footer_tagline text/);
});

check('the buyer reads "Full Payment" in the cart and at checkout', () => {
  assert.match(appSrc, /Pilih DP 50% \/ Full Payment di langkah berikutnya/);
  assert.match(html, />Full Payment</, 'the checkout radio label');
  assert.doesNotMatch(html, /Lunas 100%/, 'the old label must be gone');
});


/* ==========================================================================
 * Default payment method, and the copy around it (0.14.0)
 * ==========================================================================*/
section('default payment method');

const adminDoc = new JSDOM(adminHtml).window.document;
const schemeMigration = read('supabase/migrations/0.14.0-default-payment-scheme.sql');
const seedSql = read('supabase/seed.sql');
const resetSql = read('supabase/reset-demo.sql');

check('a scheme value can only ever be DP or FULL', () => {
  assert.equal(normalizePaymentScheme('FULL'), PAYMENT.FULL);
  assert.equal(normalizePaymentScheme('DP'), PAYMENT.DP);
  // Anything else is DP: the admin select, a stale row and a hand-written RPC
  // payload all pass through here.
  for (const value of [null, undefined, '', 'full', 'Full', 'CASH', 0, {}]) {
    assert.equal(normalizePaymentScheme(value), PAYMENT.DP, `normalizePaymentScheme(${JSON.stringify(value)})`);
  }
});

check('the panel offers the choice instead of a locked note', () => {
  const select = adminDoc.getElementById('trip-default-scheme');
  assert.ok(select, 'the Trip tab needs a default payment select');
  const values = [...select.querySelectorAll('option')].map((option) => option.value);
  assert.deepEqual(values, ['DP', 'FULL'], 'exactly two options, DP first');
  assert.equal(select.getAttribute('name'), 'default_payment_scheme');
  assert.doesNotMatch(adminHtml, /Metode pembayaran pembeli tetap/, 'the locked note must be gone');
  assert.doesNotMatch(adminHtml, /Persentase tidak bisa diubah dari panel/);
});

check('the DP/FULL choice is called Skema Pembayaran, not Metode Pembayaran', () => {
  // 0.38.0 reserves "Metode Pembayaran" for the manual destination (bank/QRIS/
  // e-wallet), so only the old scheme label is forbidden now.
  assert.doesNotMatch(cekSrc, /Metode [Pp]embayaran/, 'the lookup still calls the scheme a payment method');
  assert.doesNotMatch(html, /<legend[^>]*>Metode [Pp]embayaran/, 'the checkout scheme legend still calls it a payment method');
  assert.doesNotMatch(adminHtml, /for="trip-default-scheme">Metode [Pp]embayaran/, 'the Trip setting still calls the scheme a payment method');
  assert.match(adminHtml, /for="trip-default-scheme">Skema pembayaran default</, 'the Trip setting needs the new label');
  assert.match(html, />Skema Pembayaran</, 'the banner stat needs the new label');
  assert.match(html, />Skema pembayaran</, 'the checkout legend needs the new label');
  assert.match(adminHtml, />Skema pembayaran default</, 'the Trip setting needs the new label');
  assert.match(adminHtml, />Skema pembayaran</, 'the order scheme dialog needs the new label');
  assert.match(adminHtml, />Simpan skema</, 'the order scheme save button needs the new label');
  assert.match(cekSrc, /invoiceRow\(`Skema: /, 'the lookup invoice prints Skema');
  assert.match(configSrc, /out\.push\(`Skema: /, 'the shared invoice text prints Skema');
});

check('payment channels have an admin tab and buyer radio cards', () => {
  for (const id of [
    'tab-metode', 'panel-metode', 'channel-form', 'channel-kind', 'channel-provider',
    'channel-qr-file', 'channel-qr-url', 'channel-error', 'channels-body',
    'channels-default', 'channel-submit',
  ]) {
    assert.ok(adminDoc.getElementById(id), `#${id} is missing from admin.html`);
  }
  assert.ok(doc.getElementById('checkout-channels'), 'the buyer channel block is missing');
  assert.ok(doc.getElementById('tpl-payment-channel'), 'the buyer channel template is missing');
  assert.match(appSrc, /fetchPaymentChannels/, 'the storefront reads the channel list');
  assert.match(adminSrc, /admin_save_payment_channel/, 'the panel saves through the RPC');
  assert.match(adminSrc, /setChannelAvailable/, 'the panel hides the tab on a pre-0.38 database');
});

check('the panel disables the select when 0.14.0 is missing', () => {
  assert.ok(adminDoc.getElementById('trip-scheme-note'), 'needs the amber note');
  assert.match(adminSrc, /setSchemeAvailable/, 'the note is driven by a setter');
  assert.match(adminSrc, /AdminUI\.setSchemeAvailable\(AdminApi\.supportsScheme\(\)\)/);
});

check('a supported settings row carries no static migration note text', () => {
  for (const [note, template] of [
    ['trip-scheme-note', 'tpl-trip-scheme-note'],
    ['setting-timezone-note', 'tpl-setting-timezone-note'],
    ['brand-tagline-note', 'tpl-branding-tagline-note'],
    ['setting-terms-note', 'tpl-setting-terms-note'],
  ]) {
    assert.match(adminHtml, new RegExp(`<p id="${note}"[^>]*><\\/p>`), `${note} still has static text`);
    assert.match(adminHtml, new RegExp(`<template id="${template}">`), `${template} is missing`);
  }
  assert.match(
    adminSrc,
    /setMigrationNote\(els\.brandTaglineNote, els\.tplBrandingTaglineNote, !available && brandingReady\)/
  );
  assert.match(adminSrc, /setMigrationNote\(els\.settingTermsNote, els\.tplSettingTermsNote, !available\)/);
  assert.match(adminSrc, /setMigrationNote\(els\.tripSchemeNote, els\.tplTripSchemeNote, !available\)/);
  assert.match(adminSrc, /setMigrationNote\(els\.settingTimezoneNote, els\.tplSettingTimezoneNote, !available\)/);
});

check('the panel reads the newest column list and walks back five times', () => {
  assert.match(adminSrc, /const TRIP_COLUMNS = `\$\{TRIP_COLUMNS_NO_DEFAULT_COURIER\}, default_courier`/,
    'the newest list adds the default courier');
  assert.match(adminSrc, /const TRIP_COLUMNS_NO_DEFAULT_COURIER = `\$\{TRIP_COLUMNS_NO_TIMEZONE\}, admin_timezone`/,
    'the next list keeps the timezone');
  assert.match(adminSrc, /const TRIP_COLUMNS_NO_TIMEZONE = `\$\{TRIP_COLUMNS_NO_TERMS\}, terms_text`/,
    'the next list keeps the terms');
  assert.match(adminSrc, /const TRIP_COLUMNS_NO_TERMS = `\$\{TRIP_COLUMNS_NO_SCHEME\}, default_payment_scheme`/,
    'the next list keeps the scheme');
  assert.match(adminSrc, /const TRIP_COLUMNS_NO_SCHEME = `\$\{TRIP_COLUMNS_BASE\}, footer_tagline`/,
    'the oldest list still carries the tagline');
  assert.match(adminSrc, /read\(set\.columns\)/, 'the loop reads each list in turn');
  assert.match(adminSrc, /defaultCourier: false/, 'a missing default courier demotes one step');
  assert.match(adminSrc, /timezone: false/, 'a missing timezone column demotes another step');
  assert.match(adminSrc, /terms: false/, 'a missing terms column demotes another step');
  assert.match(adminSrc, /scheme: false/, 'a missing scheme column demotes one step further');
});

check('the payment default is written on its own, apart from the trip RPC', () => {
  const block = blockAt(adminSrc, 'const saveTrip = async (patch)');
  assert.match(block, /default_payment_scheme: normalizePaymentScheme\(scheme\)/);
  assert.match(block, /update\(\{ default_payment_scheme/);
  assert.doesNotMatch(block, /footer_tagline|terms_text|admin_whatsapp/, 'store-wide fields have their own write');
  assert.doesNotMatch(block, /p_patch: \{[^}]*default_payment_scheme/, 'the RPC must not carry site settings');
});

check('the form fills and reads the select', () => {
  assert.match(adminSrc, /els\.tripDefaultScheme\.value = normalizePaymentScheme\(trip\.default_payment_scheme\)/);
  assert.match(adminSrc, /default_payment_scheme: scheme,/);
});

check('the payment window falls back to 60 minutes, not 120', () => {
  assert.match(adminSrc, /pending_dp_expiry_minutes \?\? 60/);
  assert.equal(adminDoc.getElementById('trip-expiry').getAttribute('placeholder'), '60');
  assert.match(schemaSql, /pending_dp_expiry_minutes int not null default 60/);
  assert.match(schemaSql, /alter column pending_dp_expiry_minutes set default 60/);
  assert.match(seedSql, /'DP', 60/, 'the seed must insert the new defaults');
});

check('the column exists in the schema, guarded, with a two-value check', () => {
  assert.match(schemaSql, /default_payment_scheme text not null default 'DP'/);
  assert.match(schemaSql, /trip_settings_default_scheme_chk check \(default_payment_scheme in \('DP', 'FULL'\)\)/);
  assert.match(schemaSql, /add column if not exists default_payment_scheme text not null default 'DP'/);
});

check('the migration backfills with DP and is safe to re-run', () => {
  assert.match(schemeMigration, /information_schema\.columns/);
  assert.match(schemeMigration, /add column default_payment_scheme text not null default 'DP'/);
  assert.match(schemeMigration, /drop constraint if exists trip_settings_default_scheme_chk/);
  assert.match(schemeMigration, /set default 60/);
});

check('the storefront asks for the default alongside the other settings', () => {
  const sets = blockAt(appSrc, 'const TRIP_COLUMN_SETS');
  assert.match(sets, /footer_tagline, default_payment_scheme, terms_text, default_courier/);
  assert.match(sets, /footer_tagline, default_payment_scheme, terms_text/);
  assert.match(sets, /footer_tagline, default_payment_scheme/);
  assert.match(sets, /'id, destination_city, is_open, close_date, arrival_estimate, admin_whatsapp',/,
    'the oldest list must stay as the last fallback');
});

check('the trip default preselects, and a buyer choice wins', () => {
  assert.match(appSrc, /Store\.applyDefaultScheme\(trip\?\.default_payment_scheme\)/);
  const block = blockAt(appSrc, 'const applyDefaultScheme = (scheme)');
  assert.match(block, /state\.defaultScheme = next/);
  assert.match(block, /if \(state\.schemeChosen\) \{[\s\S]*return;/, 'must not overwrite a buyer choice');
  const setter = blockAt(appSrc, 'const setPaymentScheme = (scheme)');
  assert.match(setter, /state\.schemeChosen = true/);
});

check('an emptied cart goes back to the admin default', () => {
  const block = blockAt(appSrc, 'const clearCart = () =>');
  assert.match(block, /state\.paymentScheme = state\.defaultScheme/);
  assert.match(block, /state\.schemeChosen = false/);
});

check('buyers still get both options at checkout', () => {
  assert.ok(doc.getElementById('pay-dp'), 'DP radio');
  assert.ok(doc.getElementById('pay-full'), 'full radio');
  assert.ok(doc.getElementById('co-due'), 'the checkout summary still shows what is due');
  assert.ok(doc.getElementById('co-remaining'));
});

/* ------------------------------------------------------------- couriers */
section('couriers');

check('the courier menu is alphabetical', () => {
  const values = COURIERS.map((courier) => courier.value);
  assert.ok(values.includes('Lalamove'), `values: ${values.join(', ')}`);
  assert.ok(values.includes('Grab Express'), `values: ${values.join(', ')}`);
  // Joined, not deepEqual: the array comes from another VM realm.
  assert.equal(values.join('|'),
    'GoSend|Grab Express|J&T|JNE|Lalamove|Paxel|Tanpa kurir (Ambil sendiri)|Tanpa kurir (Diantar langsung)');
  assert.equal(values.join('|'), [...values].sort().join('|'), 'keep COURIERS sorted');
});

check('checkout preselects the admin default, falling back to GoSend by name', () => {
  assert.equal(COURIER_DEFAULT, 'GoSend');
  assert.ok(COURIERS.some((courier) => courier.value === COURIER_DEFAULT), 'fallback must be selectable');
  assert.match(appSrc, /const saved = String\(state\.trip\?\.default_courier \?\? ''\)\.trim\(\)/,
    'the trip setting is the first choice');
  assert.match(appSrc, /option\.selected = courier\.value === preferred/,
    'fillCouriers() marks the option; the markup itself ships an empty select');
  const select = doc.getElementById('co-courier');
  assert.equal(select.options.length, 0, 'the list is built in JS, so index.html must stay empty');
});

check('every courier label survives the server rule', () => {
  // submit_jastip_order() rejects anything shorter than 2 or longer than 60
  // characters, so a label outside that window would fail at checkout only.
  COURIERS.forEach((courier) => {
    const length = courier.value.trim().length;
    assert.ok(length >= 2 && length <= 60, `${courier.value} is ${length} chars`);
    assert.equal(courier.label, courier.value);
  });
});

check('manual couriers are explained at checkout and need no fake receipt', () => {
  assert.equal(COURIER_MANUAL_PICKUP, 'Tanpa kurir (Ambil sendiri)');
  assert.equal(COURIER_MANUAL_DELIVERY, 'Tanpa kurir (Diantar langsung)');
  assert.ok(isManualCourier(COURIER_MANUAL_PICKUP));
  assert.ok(isManualCourier(COURIER_MANUAL_DELIVERY));
  assert.equal(isManualCourier('JNE'), false);
  assert.match(courierHint(COURIER_MANUAL_PICKUP), /Ambil sendiri/);
  assert.match(courierHint(COURIER_MANUAL_DELIVERY), /Diantar langsung/);
  assert.equal(courierHint('JNE'), '');
  assert.equal(manualCourierTrackingLabel(COURIER_MANUAL_PICKUP), 'Ambil sendiri');
  assert.equal(manualCourierTrackingLabel(COURIER_MANUAL_DELIVERY), 'Diantar langsung');
  assert.equal(manualCourierTrackingLabel('JNE'), '');
  assert.notEqual(COURIER_DEFAULT, COURIER_MANUAL_PICKUP, 'checkout must not default to a manual option');

  assert.ok(doc.getElementById('co-courier-hint'));
  assert.match(appSrc, /const renderCourierHint = \(\) =>/);
  assert.match(appSrc, /els\.coCourierHint\.textContent = hint/);
  assert.match(appSrc, /UI\.renderCourierHint\(\)/, 'a change repaints the hint');
  assert.match(appSrc, /renderCourierHint\(\);/, 'fillCouriers() paints it after selecting');
  const resetCheckout = appSrc.match(/const resetCheckoutForm = \(\) => \{[\s\S]*?\n  \};/)?.[0] ?? '';
  assert.match(resetCheckout, /renderCourierHint\(\)/,
    'resetting the form must clear a stale hint');

  assert.ok(new JSDOM(adminHtml).window.document.getElementById('tracking-manual-hint'));
  assert.match(adminSrc, /const manualLabel = manualCourierTrackingLabel\(order\?\.courier\)/);
  assert.match(adminSrc, /els\.trackingNumber\.value = storedNumber \|\| manualLabel/,
    'the resi guard gets a label, not an invented number');
  assert.match(adminSrc, /trackingManualHint/);

  for (const sql of [schemaSrc, migration029]) {
    assert.match(sql, /Tanpa kurir \(Ambil sendiri\)/);
    assert.match(sql, /Tanpa kurir \(Diantar langsung\)/);
  }
  assert.match(migration029, /v_count >= 10/, 'a full courier list is skipped, not fatal');
  assert.match(migration029, /position\('Tanpa kurir \(Ambil sendiri\)' in v_text\)/,
    'a re-run does not duplicate the terms');
  assert.match(migration029, /v_text is null or btrim\(v_text\) = ''/,
    'cleared terms are never resurrected');
  assert.match(schemaSrc, /Kurir tanpa kurir/);
});

/* ------------------------------------------------------------------ copy */
section('copy');

check('the cart stops at Grand total, with a "Fee jastip" line', () => {
  const cartStep = doc.getElementById('cart-step-cart');
  const text = cartStep.textContent.replace(/\s+/g, ' ');
  assert.match(text, /Fee jastip/);
  assert.doesNotMatch(text, /Total jastip/);
  assert.match(text, /Grand total/);
  assert.ok(doc.getElementById('cart-grand-total'));
  assert.equal(doc.getElementById('cart-dp'), null, 'the DP row must be gone');
  assert.equal(doc.getElementById('cart-remaining'), null, 'the remaining row must be gone');
  assert.doesNotMatch(appSrc, /cartDp|cartRemaining/, 'and nothing may still write to them');
});

check('the description field drops the storefront explainer', () => {
  const field = adminDoc.getElementById('product-description');
  assert.equal(field.getAttribute('placeholder'), 'Bahan, ukuran, varian atau catatan penting.');
  assert.doesNotMatch(adminHtml, /Baris baru tetap tampil di toko/);
  assert.match(adminHtml, /Maksimal 500 karakter\./);
});

check('the helper lines the admin asked to remove are gone', () => {
  assert.doesNotMatch(adminHtml, /Hanya akun admin yang dibuat di Supabase Auth/, 'login helper');
  assert.doesNotMatch(adminHtml, /Tampil di footer toko dan halaman cek pesanan/, 'tagline helper');
});

check('the payment window helper says 0 means no deadline', () => {
  const helper = adminDoc.getElementById('trip-expiry').closest('div').querySelector('p');
  assert.match(helper.textContent, /0 = tidak ada batas waktu/);
  assert.doesNotMatch(helper.textContent, /tidak pernah/);
});

check('the products table says Jastip fee', () => {
  const productsTable = adminDoc.getElementById('products-body').closest('table');
  const heads = [...productsTable.querySelectorAll('thead th')].map((th) => th.textContent.trim());
  assert.ok(heads.includes('Jastip fee'), `headers: ${heads.join(' | ')}`);
  assert.ok(!heads.includes('Jastip'));
});

/* ==========================================================================
 * 0.15.0 — Disiapkan, tracking, WhatsApp templates, editable catalogue
 * ==========================================================================*/
section('disiapkan status');

check('Disiapkan sits between Dibeli and Dikirim, in every list that names it', () => {
  const flow = ['PENDING_DP', 'DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED'];
  // The arrays sit on one or two lines, so read the literal rather than a block.
  const statuses = (src, name) => {
    const match = new RegExp(`const ${name} = Object\\.freeze\\(\\[([^\\]]*)\\]\\)`).exec(src);
    return match ? [...match[1].matchAll(/'([A-Z_]+)'/g)].map((item) => item[1]) : [];
  };

  assert.deepEqual(statuses(configSrc, 'ORDER_STATUS_FLOW'), flow, 'the admin next-step path');
  assert.deepEqual(statuses(cekSrc, 'STEP_FLOW'), flow, 'the buyer trail walks the same path');
  assert.match(
    adminSrc,
    /const ORDER_STATUS_ORDER = Object\.freeze\(\[\.\.\.ORDER_STATUS_FLOW, 'CANCELLED'\]\)/,
    'the status filter offers every value once, derived from the flow'
  );

  assert.equal(ORDER_STATUS_SHORT.DISIAPKAN, 'Disiapkan');
  assert.match(statusHint('DISIAPKAN', 'DP'), /siapkan/);
  assert.match(statusHint('PURCHASED', 'DP'), /dibeli/);

  // The buyer's trail has to show the step, or a Disiapkan order looks stuck.
  const trail = [...new JSDOM(cekHtml).window.document.querySelectorAll('#result-steps [data-step]')]
    .map((node) => node.dataset.step);
  assert.deepEqual(trail, flow, 'cek.html renders one step per status');
});

check('a cancelled order shows no balance on the lookup page', () => {
  // lookup_order still returns the stored remainder for a cancelled order, so
  // "Sisa Rp 19.000" sat next to a Dibatalkan badge and read as a bill.
  assert.equal(hasOutstandingBalance({ status: 'CANCELLED', remaining_amount: 19000 }), false);
  assert.equal(hasOutstandingBalance({ status: 'COMPLETED', remaining_amount: 0 }), false);
  assert.equal(hasOutstandingBalance({ status: 'DISIAPKAN', remaining_amount: 27500 }), true);
  assert.match(cekHtml, /id="result-remaining-row"/, 'the balance row needs a handle');
  assert.match(cekSrc, /resultRemainingRow\?\.classList\.toggle\('hidden', !owes\)/,
    'the row is hidden when nothing is owed');
});

check('the database accepts Disiapkan and rejects anything else', () => {
  for (const [name, source] of [['schema.sql', sql], ['migration 0.15.0', migration015]]) {
    assert.match(source, /orders_status_chk[\s\S]{0,220}'DISIAPKAN'/, `${name} must allow the new status`);
    assert.match(source, /order_events_to_chk[\s\S]{0,220}'DISIAPKAN'/, `${name} audit rows too`);
    assert.match(source, /v_status not in \([^)]*'DISIAPKAN'/, `${name} RPC must accept it`);
  }
  assert.match(migration015, /drop constraint if exists orders_status_chk/,
    'the old CHECK has to go before the new one can admit a value');
});

section('tracking on Dikirim');

check('a shipped order cannot be saved without a resi or a link', () => {
  const fn = sqlBlock(sql, 'create or replace function public.apply_order_status');
  assert.match(fn, /if v_status = 'SHIPPED'/, 'the rule belongs in the RPC, not only in the panel');
  assert.match(fn, /coalesce\(v_tracking, v_order\.tracking_number\) is null/,
    'an already stored resi satisfies the rule');
  assert.match(fn, /Nomor resi atau link tracking wajib diisi/);
  assert.match(fn, /errcode = '22023'/, 'a validation error, so the panel can show the message');

  // The panel asks before it writes, instead of surfacing the RPC error.
  const apply = blockAt(adminSrc, 'const applyStatus = async (orderId, status, control, tracking = null) => {');
  assert.match(apply, /status === 'SHIPPED' && !tracking/);
  assert.match(apply, /openTrackingDialog/);
  assert.ok(adminDoc.getElementById('tracking-dialog'), 'the dialog has to exist in the markup');
  assert.ok(adminDoc.getElementById('tracking-number') && adminDoc.getElementById('tracking-url'));
});

check('the tracking action is labelled Update resi', () => {
  assert.match(adminHtml, /data-tracking[\s\S]{0,250}Update resi/);
  assert.ok(!/Isi resi/.test(adminHtml), 'the old label must not linger');
});

check('the old RPC signatures are dropped, not left beside the new ones', () => {
  assert.match(migration015, /drop function if exists public\.admin_set_order_status\(uuid, text\);/);
  assert.match(migration015, /drop function if exists public\.apply_order_status\(uuid, text, uuid\);/);
  assert.match(migration015, /p_tracking_number text default null/,
    'defaults keep a two-argument call valid');
  assert.match(migration015, /grant execute on function public\.admin_set_order_status\(uuid, text, text, text\) to authenticated/);
});

check('a resi-only order still gets a readable shipped message', () => {
  const block = blockAt(adminSrc, 'const buildContactLink = (order, digits, templateId) => {');
  assert.match(block, /link: String\(order\?\.tracking_url \?\? ''\)\.trim\(\) \|\| 'halaman cek pesanan'/,
    'the shipped template must not print "Lacak paketnya di —"');
});

check('the tracking link is only ever http(s)', () => {
  assert.equal(isValidTrackingUrl(''), true, 'blank is fine: the resi alone is enough');
  assert.equal(isValidTrackingUrl('https://track.jne.co.id/abc'), true);
  assert.equal(isValidTrackingUrl('http://example.com/x'), true);
  assert.equal(isValidTrackingUrl('javascript:alert(1)'), false, 'a stored link must not become script');
  assert.equal(isValidTrackingUrl('data:text/html,<script>'), false);
  assert.equal(isValidTrackingUrl(`https://x.test/${'a'.repeat(300)}`), false, 'over 300 characters is refused');
  assert.equal(normalizeTrackingUrl('javascript:alert(1)'), null, 'and normalising drops it');
  assert.equal(normalizeTrackingNumber('  JNE 123  '), 'JNE 123');

  // cek.html re-checks before writing an href: the page trusts nothing it renders.
  const tracking = blockAt(cekSrc, 'const renderTracking = (order) => {');
  assert.match(tracking, /isValidTrackingUrl\(order\?\.tracking_url\)/);
  assert.match(tracking, /textContent = resi/, 'the resi is text, never markup');
  assert.match(cekHtml, /id="result-tracking-link"[^>]*rel="noopener noreferrer"/);

  // A cancelled order has no parcel to follow, so the card must stay hidden —
  // and a hidden card must not keep the href of the order looked up before it.
  assert.match(tracking, /=== 'CANCELLED'/, 'a cancelled order must not advertise a tracking link');
  assert.match(tracking, /removeAttribute\('href'\)/, 'a hidden card drops its link');

  // The scheme is also a table rule, so no future consumer has to remember it.
  for (const [name, source] of [['schema.sql', sql], ['migration 0.15.1', migration0151]]) {
    assert.match(source, /orders_tracking_url_scheme_chk[\s\S]{0,200}not valid/,
      `${name} must refuse a non-http(s) link at rest`);
  }
});

check('the buyer can see the resi without asking the admin', () => {
  const payload = sqlBlock(sql, 'create or replace function public.lookup_order');
  assert.match(payload, /'tracking_number',\s+v_order\.tracking_number/);
  assert.match(payload, /'tracking_url',\s+v_order\.tracking_url/);
  assert.match(cekHtml, /id="result-tracking"/, 'the card exists');
  assert.match(cekSrc, /renderTracking\(order\)/, 'and is filled from the lookup payload');
});

section('whatsapp templates');

check('every message the flow needs has a template', () => {
  const ids = MESSAGE_TEMPLATES.map((template) => template.id);
  for (const id of ['confirmed', 'payment_reminder', 'paid', 'purchased', 'preparing', 'shipped', 'remaining_balance', 'completed', 'cancelled']) {
    assert.ok(ids.includes(id), `missing template: ${id}`);
  }
  assert.equal(new Set(ids).size, ids.length, 'ids must be unique');
  MESSAGE_TEMPLATES.forEach((template) => {
    assert.ok(template.label.length > 0, `${template.id} needs a label`);
    assert.ok(template.body.length <= MESSAGE_TEMPLATE_MAX, `${template.id} is longer than the limit`);
  });
  assert.equal(messageTemplateFor('DISIAPKAN'), 'preparing');
  assert.equal(messageTemplateFor('SHIPPED'), 'shipped');
});

check('rendering a template cannot inject markup or eval', () => {
  assert.equal(
    renderMessageTemplate('Halo {{nama}}, kode {{kode}}.', { nama: 'Ana', kode: 'JL1' }),
    'Halo Ana, kode JL1.'
  );
  assert.equal(
    renderMessageTemplate('Halo {{ nama }}!', { nama: 'Ana' }),
    'Halo Ana!',
    'spacing inside the braces is tolerated'
  );
  assert.equal(
    renderMessageTemplate('Halo {{nama}} {{typo}}', { nama: 'Ana' }),
    'Halo Ana {{typo}}',
    'an unknown token stays visible instead of disappearing'
  );
  assert.equal(renderMessageTemplate('Resi: {{resi}}', { resi: null }), 'Resi: ', 'a null value is empty');
  assert.equal(
    renderMessageTemplate('{{nama}}', { nama: '<img src=x onerror=alert(1)>' }),
    '<img src=x onerror=alert(1)>',
    'it is text: escaping belongs to the consumer, and the only consumer is a URL/textarea'
  );
  assert.ok(!/innerHTML/.test(blockAt(configSrc, 'const renderMessageTemplate = (body, vars) => {')));
});

check('the admin edits overrides, and a blank one means the default', () => {
  const body = 'Halo {{nama}}';
  assert.equal(messageTemplateBody('confirmed', {}), findMessageTemplate('confirmed').body);
  assert.equal(messageTemplateBody('confirmed', { confirmed: 'Versi toko' }), 'Versi toko');
  assert.equal(messageTemplateBody('confirmed', { confirmed: '   ' }), findMessageTemplate('confirmed').body,
    'a blank override must not blank the message');
  assert.equal(messageTemplateBody('nope', {}), '');

  assert.match(migration015, /message_templates jsonb not null default '\{\}'::jsonb/);
  assert.match(migration015, /jsonb_typeof\(message_templates\) = 'object'/);
  assert.match(adminSrc, /saveMessageTemplates/);
  assert.match(adminSrc, /if \(body\) overrides\[area\.dataset\.template\] = body;/,
    'only non-blank textareas are stored');
});

check('the order row sends the template, and offers the ones that apply', () => {
  const link = blockAt(adminSrc, 'const buildContactLink = (order, digits, templateId) => {');
  assert.match(link, /messageTemplateBody\(id, AdminStore\.get\(\)\.messageTemplates\)/,
    'the wording comes from the stored overrides');
  assert.match(link, /renderMessageTemplate\(/);
  assert.match(link, /encodeURIComponent\(body\)/, 'the URL is encoded once, at the end');
  assert.match(link, /resi: String\(order\?\.tracking_number/, 'the shipped template can quote the resi');

  const row = blockAt(adminSrc, 'const buildOrderRow = (order, productsById, tripsById = new Map()) => {');
  assert.match(row, /messageOptionsForOrder\(order\)/, 'the row picker lists the status-specific options');
  assert.ok(!/MESSAGE_TEMPLATES\.map/.test(row), 'not all of them: a cancelled row must not offer a payment nudge');
  assert.match(row, /buildContactLink\(order, digits\)/, 'and the default message still matches the status');
});

section('editable categories and couriers');

check('the two lists live in the database, with public read and admin write', () => {
  for (const table of ['categories', 'couriers']) {
    assert.match(sql, new RegExp(`create table if not exists public\\.${table}`), `${table} table`);
    assert.match(sql, new RegExp(`${table}_public_read[\\s\\S]{0,120}using \\(true\\)`), `${table} is readable`);
    assert.match(sql, new RegExp(`${table}_admin_insert[\\s\\S]{0,160}public\\.is_admin\\(\\)`), `${table} is admin-writable`);
    assert.match(migration015, new RegExp(`insert into public\\.${table} \\(name\\) values`), `${table} is seeded`);
  }
  // products.category stops being a four-value CHECK and becomes a reference.
  assert.match(sql, /drop constraint if exists products_category_chk/);
  assert.match(sql, /foreign key \(category\) references public\.categories \(name\)\s+on update cascade on delete restrict/,
    'a rename must follow into products, a delete must not orphan them');
});

check('the storefront reads the lists and survives a missing table', () => {
  const fetchList = blockAt(appSrc, 'const fetchLookupList = async (table, fallback) => {');
  assert.match(fetchList, /if \(error\)[\s\S]{0,120}return fallback;/, 'a schema error falls back, never blanks');
  assert.match(fetchList, /names\.length > 0 \?/, 'an empty table falls back too');
  assert.match(appSrc, /fetchCategories\(\)/, 'load() asks for categories');
  assert.match(appSrc, /fetchCouriers\(\)/, 'load() asks for couriers');
  assert.match(appSrc, /Store\.getState\(\)\.couriers\.some/, 'checkout validates against the live list');
  assert.ok(!/const VALID_CATEGORIES/.test(appSrc), 'the hard-coded category set is gone');
});

check('the admin can add, rename and delete without touching the catalogue by hand', () => {
  for (const fn of ['createLookupRow', 'renameLookupRow', 'deleteLookupRow', 'fetchLookupRows']) {
    assert.match(adminSrc, new RegExp(`const ${fn} = async`), `missing ${fn}`);
  }
  assert.match(adminSrc, /AdminApi\.renameLookupRow\(kind, id, name\)/);
  assert.match(adminSrc, /23503[\s\S]{0,80}masih dipakai|masih dipakai/, 'a used entry explains itself');
  assert.match(adminSrc, /23505/, 'a duplicate name explains itself');
  assert.ok(adminDoc.getElementById('category-list') && adminDoc.getElementById('courier-list'));
  // Rendered through textContent/value only.
  assert.match(adminSrc, /input\.value = String\(row\?\.name \?\? ''\)/);
  assert.ok(!/\.innerHTML\s*=/.test(adminSrc));
});

check('an un-migrated database is told what to run, not left guessing', () => {
  assert.match(adminSrc, /const probeFeatures = async \(\) => \{/);
  assert.match(adminSrc, /has\('orders', 'tracking_number'\)/);
  assert.match(adminSrc, /has\('trip_settings', 'message_templates'\)/);
  assert.match(adminSrc, /has\('categories', 'id'\)/);
  assert.match(adminSrc, /0\.15\.0-disiapkan-tracking-templates-taxonomy\.sql/,
    'the note names the file to run');
  // Before the migration the RPC takes two arguments; sending four would break
  // every status change, not only Dikirim.
  assert.match(
    adminSrc,
    /const setOrderStatus = async \(id, status, tracking = \{\}\) => \{[\s\S]{0,600}if \(supportsTracking\(\)\) \{/
  );
});

/* ==========================================================================
 * Admin tabs, store-wide settings, and jastip terms (0.17.0)
 * ==========================================================================*/
section('admin tabs and store-wide settings');

check('Katalog is split into Kategori and Kurir, with a Setting tab', () => {
  const adminTabDoc = new JSDOM(adminHtml).window.document;
  assert.equal(adminTabDoc.getElementById('tab-katalog'), null, 'the Katalog tab must be gone');
  assert.equal(adminTabDoc.getElementById('panel-katalog'), null, 'and its panel too');

  for (const [tab, panel] of [
    ['tab-kategori', 'panel-kategori'],
    ['tab-kurir', 'panel-kurir'],
    ['tab-setting', 'panel-setting'],
  ]) {
    assert.ok(adminTabDoc.getElementById(tab), `missing #${tab}`);
    assert.ok(adminTabDoc.getElementById(panel), `missing #${panel}`);
  }

  // Each list tab mirrors Produk: a form card above the list card.
  for (const [form, list] of [['category-form', 'category-list'], ['courier-form', 'courier-list']]) {
    const formEl = adminTabDoc.getElementById(form);
    const listEl = adminTabDoc.getElementById(list);
    assert.ok(formEl?.classList.contains('card'), `#${form} must be a card form`);
    assert.ok(listEl?.closest('.card'), `#${list} must sit in a card`);
    assert.equal(formEl.closest('section'), listEl.closest('section'), 'form and list share a tab');
    assert.ok(formEl.compareDocumentPosition(listEl) & 4, 'the form comes before the list');
  }
});

check('trip location wording covers a city, an event and a store', () => {
  const doc = new JSDOM(adminHtml).window.document;
  for (const [labelFor, inputId] of [['trip-city', 'trip-city'], ['trip-start-city', 'trip-start-city']]) {
    assert.equal(doc.querySelector(`label[for="${labelFor}"]`)?.textContent.trim(), 'Lokasi');
    assert.equal(doc.getElementById(inputId)?.getAttribute('placeholder'), 'Nama Kota/Event/Nama Toko');
  }
  const paid = MESSAGE_TEMPLATES.find((template) => template.id === 'paid');
  assert.match(paid.body, /Barang akan dibelikan saat admin tiba di lokasi tujuan\. Terima kasih!/);
});

check('WhatsApp admin stays on Setting; the footer copy moved to Tampilan', () => {
  const adminTabDoc = new JSDOM(adminHtml).window.document;
  assert.ok(adminTabDoc.querySelector('#panel-setting #setting-wa'), 'WhatsApp lives on Setting');
  assert.ok(adminTabDoc.querySelector('#panel-tampilan #brand-tagline'), 'the tagline lives on Tampilan');
  assert.equal(adminTabDoc.querySelector('#panel-trip #trip-wa'), null, 'it must not stay on Trip');
  assert.equal(adminTabDoc.querySelector('#panel-trip #trip-tagline'), null, 'nor the tagline');
  assert.ok(adminTabDoc.querySelector('#panel-setting #setting-terms'), 'the terms editor lives there too');
});

check('the terms editor saves into the settings row, not the trip RPC', () => {
  assert.match(adminSrc, /terms_text: terms \|\| null/);
  assert.match(adminSrc, /if \(termsSupported\) values\.terms_text/);
  assert.match(adminSrc, /setTermsAvailable\(AdminApi\.supportsTerms\(\)\)/);
  assert.match(adminHtml, /id="setting-terms"[^>]*maxlength="5000"/);
  assert.match(adminHtml, /id="setting-terms-note"/);

  const setter = blockAt(adminSrc, 'const setTermsAvailable = (available) => {');
  assert.match(setter, /settingTerms\.disabled = !available/);
  assert.match(setter, /settingTermsNote/);
});

check('a product can use a category added in the Kategori tab', () => {
  const read = blockAt(adminSrc, 'const readProductForm = () =>');
  assert.match(read, /AdminUI\.categoryList\(\)\.some\(\(item\) => item\.value === category\)/,
    'validate against the live category list, not the built-in fallback');
  assert.doesNotMatch(read, /(?<!AdminUI\.)\bcategoryList\(\)/,
    'a bare call throws because the helper lives in the AdminUI IIFE');
  assert.doesNotMatch(read, /CATEGORIES\.some/, 'the built-in list would reject a new category');
  // categoryList lives in the AdminUI IIFE; a bare call from AdminApp throws
  // "categoryList is not defined" after the submit handler has already run.
  assert.match(adminSrc, /    categoryList,\n    courierList,\n    renderCategoryOptions,/,
    'AdminUI must export the list helper AdminApp validates against');
});

check('the template editor stays disabled when its column is missing', () => {
  const render = blockAt(adminSrc, 'const renderTemplates = (overrides) =>');
  assert.match(render, /area\.disabled = !AdminApi\.supportsTemplates\(\)/,
    'rebuilding the editor must not re-enable it on an un-migrated database');
});

check('store-wide saves repaint the timezone-sensitive trip filter', () => {
  const save = blockAt(adminSrc, 'const handleSettingsSubmit = async');
  assert.match(save, /setDisplayTimezone\(next\?\.timezone \|\| next\?\.admin_timezone\)/,
    'a pre-0.37 settings save must repaint in the new zone');
  assert.match(save, /AdminApi\.supportsTripTimezone\(\) \? \(currentZone \|\| saved\.admin_timezone\)/,
    'a 0.37 settings save must preserve the active trip zone instead of the hidden mirror');
  assert.match(save, /const options = AdminStore\.get\(\)\.tripOptions/,
    'the filter is one page of options, not the whole trip table');
  assert.match(save, /renderTripFilterOptions\(options, \{/,
    'trip labels carry formatted dates');
});

check('sign-out wipes payment-destination PII and the render stamps', () => {
  const clear = blockAt(adminSrc, 'const clearSensitive = () => {');
  assert.match(clear, /channelRows = \[\]/);
  assert.match(clear, /channelsBody\?\.replaceChildren\(\)/);
  assert.match(clear, /channelForm\?\.reset\(\)/);
  assert.doesNotMatch(clear, /bank/i, 'the retired roster has nothing left to wipe');
  assert.match(clear, /categoryList\.dataset\.stamp = ''/);
  assert.match(clear, /courierList\.dataset\.stamp = ''/);
  assert.match(clear, /templatesList\.dataset\.stamp = ''/);
  assert.doesNotMatch(clear, /showLoginError/, 'a rejected non-admin must keep its explanation');
  const logout = blockAt(adminSrc, 'const handleLogout = async () => {');
  assert.match(logout, /showLoginError\(''\)/, 'an explicit sign-out clears the old login error');
});

section('terms and checkout consent');

check('a terms version changes with the text and is empty for no terms', () => {
  assert.equal(termsVersion(''), '');
  assert.equal(termsVersion('   '), '');
  const a = termsVersion('Syarat A');
  const b = termsVersion('Syarat B');
  assert.match(a, /^t[0-9a-f]+-8$/, 'a version carries a hash and the length');
  assert.notEqual(a, b, 'different wording must produce a different token');
  assert.equal(a, termsVersion('  Syarat A  '), 'trimmed before hashing');
});

check('checkout asks for consent only when terms exist', () => {
  const termsDoc = new JSDOM(html).window.document;
  assert.ok(termsDoc.getElementById('checkout-terms'), 'the consent block must exist');
  assert.equal(termsDoc.getElementById('co-terms')?.type, 'checkbox');
  assert.ok(termsDoc.getElementById('terms-dialog'), 'the readable rules need a dialog');
  assert.ok(termsDoc.getElementById('terms-dialog-body'));
  assert.match(termsDoc.getElementById('terms-dialog-body').className, /whitespace-pre-line/,
    'line breaks must survive without markup');

  assert.match(appSrc, /UI\.renderTerms\(trip\?\.terms_text\)/);
  const render = blockAt(appSrc, 'const renderTerms = (text) => {');
  assert.match(render, /textContent = value/, 'terms are painted as text, never markup');
  assert.match(render, /classList\.toggle\('hidden', !value\)/, 'no terms means no consent block');
  assert.match(render, /dataset\.termsVersion/, 'the rendered wording is versioned');
  assert.match(render, /coTerms\.checked = false/, 'new wording must be accepted again');
  assert.ok(!/innerHTML/.test(render));
});

check('checkout refuses to submit without consent when terms exist', () => {
  const form = blockAt(appSrc, 'const readCheckoutForm = () => {');
  assert.match(form, /if \(termsText && !termsAccepted\)/, 'only a configured text makes consent mandatory');
  assert.match(form, /focus: 'co-terms'/);

  assert.match(appSrc, /payload\.terms_accepted = true/);
  assert.match(appSrc, /payload\.terms_version = termsVersion\(form\.values\.termsText\)/);
  assert.match(appSrc, /if \(form\.values\.termsText\) \{/, 'an order without terms sends neither key');
});

check('the terms column is seeded once and blank is allowed', () => {
  assert.match(schemaSrc, /terms_text\s+text\s+default \$terms\$/);
  assert.match(schemaSrc, /trip_settings_terms_len_chk/);
  assert.match(schemaSrc, /alter column terms_text drop default/);
  assert.match(migration017, /add column if not exists terms_text text default \$terms\$/);
  assert.match(migration017, /alter column terms_text drop default/);
  assert.match(migration017, /trip_settings_terms_len_chk/);

  for (const topic of [
    'Pembayaran, pelunasan, dan pengiriman',
    'Biaya tambahan dan penguncian tagihan',
    'Stok, perubahan harga, dan pengembalian dana',
    'Pengiriman, serah terima, dan komplain',
    'Kurir tanpa kurir',
    'Data pribadi',
  ]) {
    assert.ok(schemaSrc.includes(topic), `the default terms must cover: ${topic}`);
  }
});

check('the terms copy says "Syarat & Ketentuan", never "Aturan Main"', () => {
  assert.doesNotMatch(adminHtml, /Aturan Main/i, 'the Setting label drops the old wording');
  assert.match(adminHtml, /Syarat &amp; Ketentuan<\/label>/, 'the Setting tab label uses the new name');
  assert.doesNotMatch(adminHtml, /Tulis aturan main/i, 'the placeholder uses the new name');
  assert.match(adminHtml, /Tulis syarat &amp; ketentuan jastip:/i);

  // Buyer consent line and the readable-rules dialog title.
  assert.match(html, /Syarat &amp; Ketentuan/);
  assert.doesNotMatch(html, /Aturan Main/i);

  // The default terms opening sentence in schema.sql uses the new name.
  assert.match(schemaSrc, /menyetujui Syarat & Ketentuan berikut/);
  assert.doesNotMatch(schemaSrc, /menyetujui aturan main berikut/);
});

check('0.33.0 updates the terms only while they are still the default', () => {
  const terms = schemaSrc.match(/\$terms\$([\s\S]*?)\$terms\$/)?.[1] ?? '';
  assert.ok(terms.length > 0, 'schema.sql carries the default terms');
  assert.ok(terms.length <= 5000, `the default terms must fit the CHECK (got ${terms.length})`);
  for (const phrase of ['1x24 jam', 'DP hangus', '7 hari', '2x24 jam', 'barang menjadi milik admin']) {
    assert.ok(terms.includes(phrase), `the default terms must state: ${phrase}`);
  }

  const migrationNew = migration033.match(/\$new\$([\s\S]*?)\$new\$/)?.[1] ?? '';
  assert.equal(migrationNew, terms, 'the delta and schema.sql must carry the same default');

  assert.match(migration033, /v_old_full text := \$old_full\$/);
  assert.match(migration033, /v_old_base text := \$old_base\$/);
  assert.match(migration033, /v_new text := \$new\$/);
  assert.match(migration033, /regexp_replace\(btrim\(v_current\), '\[\[:space:\]\]\+', ' ', 'g'\)/,
    'whitespace is normalised before comparing');
  assert.match(migration033, /v_current is null or btrim\(v_current\) = ''/,
    'blank terms are never resurrected');
  assert.match(migration033, /terms_text was customized; left alone/,
    'edited terms are never overwritten');
  assert.match(migration033, /set terms_text = v_new/);
  assert.match(migration033, /where id = 1/);
});

check('the order records consent without making it a server-side gate', () => {
  const fn = sqlBlock(schemaSrc, 'create or replace function public.submit_jastip_order');
  assert.match(fn, /terms_accepted/, 'the payload key is read');
  assert.match(fn, /terms_version/, 'the version is stored');
  assert.match(fn, /case when v_terms_ok then now\(\) else null end/, 'acceptance gets a timestamp');
  assert.match(schemaSrc, /add column if not exists terms_accepted_at timestamptz/);
  assert.match(schemaSrc, /add column if not exists terms_version text/);
  assert.match(migration017, /add column if not exists terms_accepted_at timestamptz/);
  assert.match(migration017, /orders_terms_version_len_chk/);

  // A cached pre-0.17 client must still be able to check out.
  assert.doesNotMatch(fn, /terms[^\n]*raise exception/i, 'consent must not reject an order');
});

check('the newest order-RPC migration matches schema.sql', () => {
  const marker = 'create or replace function public.submit_jastip_order';
  assert.ok(sqlBlock(migration038, marker), '0.38.0 must redefine the RPC');
  assert.equal(sqlBlock(migration038, marker), sqlBlock(schemaSrc, marker), 'the delta and source have drifted');
});

/* ==========================================================================
 * Admin timezone
 * ==========================================================================*/
section('admin timezone');

check('an unknown timezone falls back to Asia/Jakarta instead of throwing', () => {
  assert.equal(isValidTimezone('Asia/Jakarta'), true);
  assert.equal(isValidTimezone('Not/AZone'), false);
  assert.equal(isValidTimezone(''), false);
  assert.equal(normalizeTimezone('Not/AZone'), 'Asia/Jakarta');
  assert.equal(normalizeTimezone(null), 'Asia/Jakarta');
  assert.equal(normalizeTimezone('Asia/Makassar'), 'Asia/Makassar');
  assert.equal(normalizeTimezone('GMT+7'), 'Asia/Jakarta');
  assert.equal(normalizeTimezone('GMT+8'), 'Asia/Makassar');
  assert.equal(normalizeTimezone('GMT+9'), 'Asia/Jayapura');
  assert.equal(normalizeTimezone('GMT-5'), 'Etc/GMT+5');
});

check('WIB, WITA and WIT resolve to their IANA zones', () => {
  assert.equal(normalizeTimezone('WIB'), 'Asia/Jakarta');
  assert.equal(normalizeTimezone('wita'), 'Asia/Makassar');
  assert.equal(normalizeTimezone('WIT'), 'Asia/Jayapura');
  assert.equal(normalizeTimezone('WIB (GMT+7)'), 'Asia/Jakarta');
  assert.equal(normalizeTimezone('WITA (GMT+8)'), 'Asia/Makassar');
  assert.equal(normalizeTimezone('WIT (GMT+9)'), 'Asia/Jayapura');
});

check('the GMT menu maps every label to a real zone with the same offset', () => {
  const byLabel = Object.fromEntries(TIMEZONE_OPTIONS.map((option) => [option.label, option.value]));
  assert.equal(byLabel['WIB (GMT+7)'], 'Asia/Jakarta');
  assert.equal(byLabel['WITA (GMT+8)'], 'Asia/Makassar');
  assert.equal(byLabel['WIT (GMT+9)'], 'Asia/Jayapura');
  assert.equal(byLabel['GMT+5:30'], 'Asia/Kolkata');
  assert.equal(byLabel['GMT-5'], 'Etc/GMT+5');
  assert.equal(timezoneOffsetMinutes('Asia/Jakarta'), 420);
  assert.equal(timezoneOffsetLabel('Asia/Jakarta'), 'GMT+7');
  assert.equal(timezoneOptionValue('Asia/Jakarta'), 'Asia/Jakarta');
  assert.equal(timezoneOptionValue('Asia/Singapore'), 'Asia/Makassar');
  for (const option of TIMEZONE_OPTIONS) {
    assert.equal(timezoneOffsetMinutes(option.value), option.offset, option.label);
  }
});

check('the relative day follows the trip zone, not WIB', () => {
  // 00.30 WITA and 01.30 WITA are the same local day; WIB has not crossed
  // midnight yet, so the old jakartaDayIndex() called this "besok".
  setDisplayTimezone('Asia/Makassar');
  const now = Date.parse('2026-12-08T00:30:00+08:00');
  const close = '2026-12-08T01:30:00+08:00';
  assert.equal(formatRelativeDays(close, now), 'Berakhir hari ini');
  assert.equal(formatTripCountdown(close, now), 'Berakhir hari ini · 1 jam lagi');
  assert.match(formatDateTimeId(close), /01[.:]30 WITA/);

  setDisplayTimezone('Asia/Jayapura');
  assert.match(formatDateTimeId('2026-12-08T01:30:00+09:00'), /01[.:]30 WIT/);
  setDisplayTimezone('Asia/Jakarta');
});

check('an explicit zone formats a date without changing the page zone', () => {
  setDisplayTimezone('Asia/Jakarta');
  assert.match(
    formatDateTimeId('2026-01-01T00:00:00Z', { timeZone: 'Asia/Jayapura' }),
    /09[.:]00 WIT/
  );
  assert.equal(getDisplayTimezone(), 'Asia/Jakarta', 'a per-row zone must not leak into the page');
  const jakarta = tripLabel({ city: 'Bandung', close_date: '2026-12-07T16:30:00Z', timezone: 'Asia/Jakarta' });
  const jayapura = tripLabel({ city: 'Bandung', close_date: '2026-12-07T16:30:00Z', timezone: 'Asia/Jayapura' });
  assert.match(jakarta, /7 Des 2026/);
  assert.match(jayapura, /8 Des 2026/);
  setDisplayTimezone('Asia/Jakarta');
});

check('0.37.0 adds per-trip and per-order zones with a mirror trigger', () => {
  for (const [name, src] of [['schema.sql', schemaSrc], ['0.37.0', migration037]]) {
    assert.match(src, /add column if not exists timezone text/, `${name}: trips.timezone`);
    assert.match(src, /add column if not exists trip_timezone text/, `${name}: orders.trip_timezone`);
    assert.match(src, /create or replace function public\.safe_timezone/, `${name}: read fallback`);
    assert.match(src, /create or replace function public\.require_timezone/, `${name}: write gate`);
    assert.match(src, /create trigger trips_validate_timezone/, `${name}: trip validation`);
    assert.match(src, /create trigger trip_settings_sync_active_timezone/, `${name}: legacy mirror`);
    assert.match(src, /orders_trip_timezone_len_chk/, `${name}: bounded snapshot`);
  }
  assert.ok(TIMEZONE_OPTIONS.some((option) => option.value === 'Asia/Tokyo'), 'Tokyo is a per-trip option');
});

check('a datetime-local value round-trips through the configured zone', () => {
  assert.equal(
    fromZonedDateTimeInput('2026-01-01T07:00', 'Asia/Jakarta'),
    '2026-01-01T00:00:00.000Z'
  );
  assert.equal(
    fromZonedDateTimeInput('2026-01-01T09:00', 'Asia/Jayapura'),
    '2026-01-01T00:00:00.000Z'
  );
  assert.equal(fromZonedDateTimeInput('2026-13-99T99:99', 'Asia/Jakarta'), null);
  assert.equal(fromZonedDateTimeInput('', 'Asia/Jakarta'), null);
});

check('the Setting tab keeps the zone as a pre-0.37 fallback', () => {
  const label = adminDoc.querySelector('label[for="setting-timezone"]');
  assert.equal(label?.textContent.trim(), 'Zona waktu trip');
  const help = label?.parentElement?.textContent ?? '';
  assert.match(help, /Pre-0\.37/);
  assert.match(help, /per trip di tab Trip/);
  assert.match(help, /Deadline tetap pada waktu yang sama/);
  assert.ok(adminDoc.getElementById('setting-timezone-field'),
    'the field needs a wrapper so 0.37 can hide it without losing the fallback');
});

check('the panel reads the active trip zone and writes it per trip', () => {
  const field = adminDoc.getElementById('setting-timezone');
  assert.ok(field, 'Setting tab still needs its pre-0.37 timezone field');
  assert.equal(field.tagName, 'SELECT');
  assert.equal(field.getAttribute('name'), 'admin_timezone');
  assert.equal(field.options[0].value, 'Asia/Jakarta');
  assert.equal(field.options[0].textContent, 'WIB (GMT+7)');
  assert.equal(adminDoc.getElementById('timezone-options'), null, 'the old datalist is gone');
  assert.equal(adminDoc.getElementById('trip-timezone')?.tagName, 'SELECT');
  assert.equal(adminDoc.getElementById('trip-start-timezone')?.tagName, 'SELECT');
  assert.match(adminSrc, /const renderTimezoneOptions = \(selectedZone = CONFIG\.TIMEZONE\)/);
  assert.match(adminSrc, /TIMEZONE_OPTIONS/);
  assert.match(adminSrc, /renderTimezoneOptions\(trip\.admin_timezone\)/);
  assert.match(adminSrc, /renderTripTimezoneOptions\(zone\)/);
  assert.match(adminSrc, /renderStartTripTimezoneOptions/);
  assert.match(adminSrc, /timezoneOffsetLabel\(zone\)/);
  assert.doesNotMatch(adminSrc, /FALLBACK_TIMEZONES/);
  assert.match(adminSrc, /admin_timezone: normalizeTimezone\(timezoneRaw\)/);
  assert.match(adminSrc, /timezoneSupported && !supportsTripTimezone\(\)/,
    '0.37 must not write the hidden settings mirror over the active trip');
  assert.match(adminSrc, /const tripZone = activeTrip\?\.timezone \|\| trip\?\.admin_timezone/,
    'the active trip row is the display authority');
  assert.match(adminSrc, /supportsTripTimezone, supportsOrderTimezone/,
    'the 0.37 probes must be part of the API surface');
  assert.match(adminSrc, /if \(supportsTripTimezone\(\) && trip\.timezone\)/,
    'a pre-0.37 function must not receive the new p_timezone argument');
});

check('the legacy Setting zone hides when the trip owns the zone', () => {
  const dom = new JSDOM(adminHtml);
  const document = dom.window.document;
  const uiBody = blockAt(adminSrc, 'const AdminUI = (() => {');
  const ctx = vm.createContext({
    console,
    document,
    window: dom.window,
    AdminApi: {},
    AdminStore: { get: () => ({}) },
  });
  vm.runInContext(`${configSrc}\n${uiBody})();\nglobalThis.__ui = AdminUI;`, ctx);
  const ui = ctx.__ui;
  ui.cacheElements();

  const field = document.getElementById('setting-timezone-field');
  assert.ok(field, 'the wrapper must exist');
  ui.setTimezoneMode(true);
  assert.ok(field.classList.contains('hidden'), '0.37 must hide the legacy zone field');
  ui.setTimezoneMode(false);
  assert.ok(!field.classList.contains('hidden'), 'a pre-0.37 database keeps the fallback visible');
});

check('the trip form reads and writes datetime-local in the trip zone', () => {
  assert.match(adminSrc, /const toLocalInput = \(value, timeZone = getDisplayTimezone\(\)\)/);
  assert.match(adminSrc, /fromZonedDateTimeInput\(closeRaw, timezone\)/);
  assert.match(adminSrc, /fromZonedDateTimeInput\(els\.tripClose\?\.value, zone\)/);
  assert.doesNotMatch(adminSrc, /new Date\(closeRaw\)\.toISOString\(\)/);
  assert.match(adminSrc, /const timezone = String\(els\.tripStartTimezone\?\.value/);
});

check('the timezone column and its migration are idempotent', () => {
  assert.match(schemaSrc, /add column if not exists admin_timezone text not null default 'Asia\/Jakarta'/);
  assert.match(schemaSrc, /trip_settings_timezone_len_chk/);
  assert.match(migration018, /add column if not exists admin_timezone text not null default 'Asia\/Jakarta'/);
  assert.match(migration018, /trip_settings_timezone_len_chk/);
  assert.match(migration020, /add column if not exists admin_timezone text not null default 'Asia\/Jakarta'/);
  assert.match(migration020, /trip_settings_timezone_len_chk/);
});

check('the storefront asks for and applies the trip timezone', () => {
  assert.match(appSrc, /default_courier, admin_timezone/,
    'the newest trip select must request the zone');
  assert.match(appSrc, /const attachAdminTimezone = async \(trip\)/,
    'older column sets need the one-column fallback');
  assert.match(appSrc, /setDisplayTimezone\(trip\?\.admin_timezone\)/,
    'the banner and countdown must use the trip zone');
  const zoneAt = appSrc.indexOf('setDisplayTimezone(trip?.admin_timezone)');
  const renderAt = appSrc.indexOf('Store.setState({', zoneAt);
  assert.ok(zoneAt >= 0 && renderAt > zoneAt,
    'the zone must be set before the render notification');
});

check('the lookup page applies the order trip zone returned by the RPC', () => {
  assert.match(lookupFn, /'trip_timezone'/);
  assert.match(lookupFn, /v_order\.trip_timezone/);
  assert.match(lookupFn, /'admin_timezone'/);
  assert.match(lookupFn, /to_jsonb\(ts\) ->> 'admin_timezone'/,
    'the legacy key keeps a pre-0.37 cached cek.js working');
  assert.match(cekSrc, /setDisplayTimezone\(order\?\.trip_timezone \|\| order\?\.admin_timezone\)/);
  assert.match(cekSrc, /setDisplayTimezone\(order\?\.trip_timezone \|\| order\?\.admin_timezone\);\s*LookupUI\.renderResult\(order\)/,
    'the zone must be set before the timestamps are formatted');
});

check('the order-code date follows the active trip zone with a WIB fallback', () => {
  const submit = sqlBlock(schemaSrc, 'create or replace function public.submit_jastip_order');
  assert.match(submit, /v_order_tz/);
  assert.match(submit, /select t\.id, t\.city, t\.timezone into v_trip_id, v_trip_city, v_trip_tz/);
  assert.match(submit, /public\.safe_timezone\(\s*coalesce\(v_trip_tz, v_settings\.admin_timezone\)/);
  assert.match(submit, /to_char\(\(now\(\) at time zone v_order_tz\), 'YYMMDD'\)/);
  assert.match(submit, /trip_timezone/);
  const safe = sqlBlock(schemaSrc, 'create or replace function public.safe_timezone');
  assert.match(safe, /pg_timezone_names/);
  assert.match(safe, /'Asia\/Jakarta'/);
});

/* ==========================================================================
 * Retired bank roster (0.39.0)
 * ==========================================================================*/
section('retired bank roster (0.39.0)');

check('the schema no longer creates the legacy bank table', () => {
  assert.doesNotMatch(schemaSrc, /create table if not exists public\.bank_accounts/);
  assert.doesNotMatch(schemaSrc, /admin_set_bank_selection/);
  assert.doesNotMatch(schemaSrc, /enforce_bank_account_limit/);
  assert.doesNotMatch(schemaSrc, /grant select on public\.bank_accounts/);
});

check('the 0.39.0 migration copies leftovers before dropping the table', () => {
  const sql = read('supabase/migrations/0.39.0-retire-bank-accounts.sql');
  assert.match(sql, /to_regclass\('public\.bank_accounts'\) is null[\s\S]{0,40}return/);
  assert.match(sql, /insert into public\.payment_channels/);
  assert.match(sql, /where not exists \(\s*select 1 from public\.payment_channels/);
  assert.match(sql, /BANK_NOT_MIGRATED/);
  assert.match(sql, /drop table if exists public\.bank_accounts;/);
  assert.match(sql, /drop function if exists public\.admin_set_bank_selection\(uuid\[\]\)/);
});

check('the 0.38.0 backfill stays replayable on a 0.39.0 database', () => {
  assert.match(migration038, /if to_regclass\('public\.bank_accounts'\) is not null/);
  assert.match(migration038, /execute 'grant select on public\.bank_accounts to anon, authenticated'/);
});

check('the admin no longer ships a Bank tab or table reads', () => {
  const doc = new JSDOM(adminHtml).window.document;
  assert.equal(doc.getElementById('tab-bank'), null);
  assert.equal(doc.getElementById('panel-bank'), null);
  assert.equal(doc.getElementById('bank-form'), null);
  assert.doesNotMatch(adminSrc, /from\('bank_accounts'\)/);
  assert.doesNotMatch(adminSrc, /fetchBankAccounts/);
  assert.doesNotMatch(adminSrc, /BANK_ACCOUNT_LIMIT/);
  assert.ok(doc.getElementById('tab-metode'));
  assert.equal(doc.getElementById('tab-metode').textContent.trim().endsWith('Pembayaran'), true);
});

check('the storefront has no legacy transfer block', () => {
  const doc = new JSDOM(html).window.document;
  assert.equal(doc.getElementById('checkout-banks'), null);
  assert.equal(doc.getElementById('checkout-bank-list'), null);
  assert.doesNotMatch(appSrc, /renderBankAccounts/);
  assert.match(appSrc, /Transfer ke: rekening admin/, 'a channel-less order still says where to pay');
});

check('the seed and reset use payment channels', () => {
  assert.match(seedSql, /insert into public\.payment_channels/);
  assert.match(seedSql, /'QRIS'/);
  assert.match(seedSql, /default_payment_channel/);
  assert.doesNotMatch(seedSql, /public\.bank_accounts/);
  assert.doesNotMatch(resetSql, /public\.bank_accounts/);
  assert.match(resetSql, /delete from public\.payment_channels/);
});

check('payment templates can name the destination from the order snapshot', () => {
  const tokens = MESSAGE_TOKENS.map((entry) => entry.token);
  for (const token of ['metode_pembayaran', 'instruksi_pembayaran', 'qris_url']) {
    assert.ok(tokens.includes(token), `missing token: ${token}`);
  }
  for (const id of ['confirmed', 'payment_reminder', 'remaining_balance']) {
    const template = MESSAGE_TEMPLATES.find((entry) => entry.id === id);
    assert.match(template.body, /\{\{metode_pembayaran\}\}/, `${id} should tell the buyer where to pay`);
  }
  const link = blockAt(adminSrc, 'const buildContactLink = (order, digits, templateId) =>');
  assert.match(link, /normalizePaymentChannel\(order\?\.payment_channel\)/);
  assert.match(link, /metode_pembayaran: channelLabel \|\| '—'/);
  assert.match(link, /instruksi_pembayaran: channel \? paymentChannelInstructions\(channel\) : '—'/);
  assert.match(link, /qris_url: channel\?\.kind === PAYMENT_CHANNEL_KINDS\.QRIS/);
  assert.doesNotMatch(link, /bankAccounts/);
});

/* ==========================================================================
 * Courier limits and default courier (0.19.0)
 * ==========================================================================*/
section('courier and admin-owned limits');

check('ten couriers is a trigger and the UI stops adding at the limit', () => {
  for (const sql of [schemaSrc, migration019]) {
    assert.match(sql, /create or replace function public\.enforce_courier_limit\(\)/);
    assert.match(sql, /count\(\*\) from public\.couriers\) >= 10/);
    assert.match(sql, /COURIER_LIMIT_REACHED/);
    assert.match(sql, /before insert on public\.couriers/);
  }
  assert.match(adminSrc, /const COURIER_LIMIT = 10;/);
  assert.match(adminSrc, /lookups\.couriers\.length >= COURIER_LIMIT/);
  assert.match(adminSrc, /input\.disabled = busy \|\| !taxonomy \|\| atLimit/);
  assert.ok(new JSDOM(adminHtml).window.document.getElementById('courier-limit-note'));
});

check('the default courier is a settings column with cascading foreign keys', () => {
  for (const sql of [schemaSrc, migration019]) {
    assert.match(sql, /add column if not exists default_courier text/);
    assert.match(sql, /trip_settings_default_courier_fk/);
    assert.match(sql, /foreign key \(default_courier\) references public\.couriers \(name\)/);
    assert.match(sql, /on update cascade on delete restrict/);
    assert.match(sql, /trip_settings_default_courier_len_chk/);
  }
});

check('the admin selects the default courier and the default row cannot be deleted', () => {
  const adminTabDoc = new JSDOM(adminHtml).window.document;
  assert.ok(adminTabDoc.getElementById('courier-default'));
  assert.ok(adminTabDoc.getElementById('courier-default-note'));
  assert.match(adminSrc, /const saveDefaultCourier = async \(name\) =>/);
  assert.match(adminSrc, /update\(\{ default_courier: name \|\| null \}\)/);
  assert.match(adminSrc, /AdminApi\.supportsDefaultCourier\(\)/);
  assert.match(adminSrc, /const renderCourierDefaultOptions = \(\) =>/);
  assert.match(adminSrc, /badge\.textContent = 'Default'/);
  assert.match(adminSrc, /Kurir default checkout\. Pilih kurir lain sebagai default sebelum menghapus/);
  assert.match(adminSrc, /const isDefaultCourier = kind === 'couriers'/);
  assert.match(adminSrc, /0\.19\.0-bank-holder-courier-limits\.sql/);
});

check('the storefront applies the admin default but keeps a buyer choice', () => {
  assert.match(appSrc, /default_courier/);
  assert.match(appSrc, /els\.coCourier\.dataset\.userChosen === '1'/);
  assert.match(appSrc, /els\.coCourier\.dataset\.userChosen = '1'/);
  assert.match(appSrc, /Store\.setState\(\{[\s\S]{0,600}trip,[\s\S]{0,200}\}\);\n    UI\.renderCategories\(\);\n    UI\.fillCouriers\(\)/,
    'the trip must be in the store before the courier menu is filled');
});

check('checkout copies a payment detail without changing the message payload', () => {
  const doc = new JSDOM(html).window.document;
  assert.ok(doc.getElementById('checkout-channel-list'));
  assert.match(appSrc, /copy\.dataset\.copyChannel = copyText/);
  assert.match(appSrc, /const copyPaymentDetail = async \(button, text, message = 'Detail pembayaran disalin\.'\) =>/);
  assert.match(appSrc, /UI\.copyPaymentDetail\(copy, copy\.dataset\.copyChannel, copy\.dataset\.copyMessage\)/);
  assert.match(configSrc, /async function copyTextToClipboard\(text\)/);
  assert.match(appSrc, /const copied = await copyTextToClipboard\(code\)/, 'order-code copy uses the same helper');
  assert.doesNotMatch(appSrc, /writeClipboard/, 'one clipboard implementation, in config.js');
});

/* ----------------------------------------------------------------- storefront cards */
const makeStorefrontUi = () => {
  const dom = new JSDOM(html);
  const { window } = dom;
  const uiBody = blockAt(appSrc, 'const UI = (() => {');
  assert.ok(uiBody, 'UI is where the tests expect it');
  const ctx = vm.createContext({
    console,
    document: window.document,
    window,
    navigator: window.navigator,
    URL: window.URL,
    Store: { get: () => ({}), isTripOpen: () => true, getCartSummary: () => ({}) },
  });
  vm.runInContext(`${configSrc}\n${uiBody})();\nglobalThis.__ui = UI;`, ctx);
  const ui = ctx.__ui;
  ui.cacheElements();
  return { window, document: window.document, ui };
};

const CHANNEL_FIXTURES = Object.freeze({
  bank: {
    id: 'bank-1', kind: 'BANK', provider: 'BCA', label: 'BCA',
    accountNumber: '1234567890', accountHolderName: 'Jastip Lokal Bali',
  },
  wallet: {
    id: 'wallet-1', kind: 'EWALLET', provider: 'GoPay', label: 'GoPay',
    accountNumber: '081200000000', accountHolderName: 'Jastip Lokal Bali',
  },
  qris: {
    id: 'qris-1', kind: 'QRIS', label: 'QRIS Toko',
    qrImageUrl: 'https://jnqpvvftuodmtgdtxooq.supabase.co/storage/v1/object/public/payment-assets/qris/a.png',
  },
});

check('the checkout card offers one action per payment kind', () => {
  const { document, ui } = makeStorefrontUi();
  ui.renderPaymentChannels({
    channels: [CHANNEL_FIXTURES.bank, CHANNEL_FIXTURES.wallet, CHANNEL_FIXTURES.qris],
    selectedId: CHANNEL_FIXTURES.bank.id,
    supported: true,
  });

  const cards = [...document.querySelectorAll('#checkout-channel-list > [data-channel-id]')];
  assert.equal(cards.length, 3, 'three destinations render');
  const [bank, wallet, qris] = cards;
  const copy = (card) => card.querySelector('[data-copy-channel]');
  const download = (card) => card.querySelector('[data-download-qr]');

  assert.equal(copy(bank).classList.contains('hidden'), false, 'a bank keeps its Salin button');
  assert.equal(copy(bank).dataset.copyChannel, 'BCA 1234567890 a.n. Jastip Lokal Bali');
  assert.equal(copy(bank).dataset.copyMessage, 'Detail pembayaran disalin.');
  assert.equal(download(bank).classList.contains('hidden'), true, 'only QRIS can be downloaded');

  assert.equal(copy(wallet).classList.contains('hidden'), false, 'an e-wallet gets a Salin button');
  assert.equal(copy(wallet).dataset.copyChannel, '081200000000', 'it copies the number, not the sentence');
  assert.equal(copy(wallet).dataset.copyMessage, 'Nomor e-wallet disalin.');
  assert.match(copy(wallet).getAttribute('aria-label'), /nomor e-wallet GoPay/);
  assert.equal(download(wallet).classList.contains('hidden'), true);

  assert.equal(copy(qris).classList.contains('hidden'), true, 'a QRIS row has no number to copy');
  assert.equal(download(qris).classList.contains('hidden'), false, 'a QRIS row can save its image');
  assert.equal(download(qris).dataset.downloadQr, CHANNEL_FIXTURES.qris.qrImageUrl);
  assert.equal(download(qris).dataset.qrLabel, 'QRIS Toko');
  assert.match(download(qris).textContent, /Unduh QRIS/);
  assert.equal(download(qris).getAttribute('type'), 'button', 'a tap never submits the checkout form');
});

check('a QRIS row without an image offers no dead download', () => {
  const { document, ui } = makeStorefrontUi();
  ui.renderPaymentChannels({
    channels: [{ id: 'q2', kind: 'QRIS', label: 'QRIS Kosong' }],
    selectedId: 'q2',
    supported: true,
  });
  const card = document.querySelector('#checkout-channel-list > [data-channel-id]');
  assert.equal(card.querySelector('[data-download-qr]').classList.contains('hidden'), true);
  assert.equal(card.querySelector('[data-copy-channel]').classList.contains('hidden'), true);
  assert.match(card.querySelector('[data-channel-instructions]').textContent, /Scan gambar QRIS/);
});

await checkAsync('the QRIS download saves a blob and falls back to a new tab', async () => {
  const dom = new JSDOM(html);
  const { window } = dom;
  const downloads = [];
  window.HTMLAnchorElement.prototype.click = function click() {
    downloads.push({ download: this.download, href: this.href });
  };
  window.URL.createObjectURL = () => 'blob:mock-qr';
  const revoked = [];
  window.URL.revokeObjectURL = (url) => revoked.push(url);
  window.setTimeout = (fn) => { fn(); return 0; };

  const boot = ({ fetchImpl, openImpl }) => {
    const calls = { fetch: [], opened: [] };
    window.open = (url) => {
      calls.opened.push(url);
      return openImpl ? openImpl(url) : {};
    };
    const ctx = vm.createContext({
      console,
      document: window.document,
      window,
      navigator: window.navigator,
      URL: window.URL,
      fetch: async (url, options) => {
        calls.fetch.push({ url, options });
        return fetchImpl();
      },
    });
    vm.runInContext(`${configSrc}\nglobalThis.__dl = downloadQrImage;`, ctx);
    return { run: ctx.__dl, calls };
  };

  const ok = boot({ fetchImpl: async () => ({ ok: true, blob: async () => ({ size: 2048, type: 'image/png' }) }) });
  assert.equal(await ok.run(CHANNEL_FIXTURES.qris.qrImageUrl, 'QRIS Toko'), 'downloaded');
  assert.equal(downloads.length, 1, 'the save is triggered by a synthetic anchor');
  assert.equal(downloads[0].download, 'qris-qris-toko.png', 'the file is named after the channel');
  assert.equal(downloads[0].href, 'blob:mock-qr', 'it saves the fetched bytes, not the remote URL');
  assert.equal(ok.calls.fetch[0].url, CHANNEL_FIXTURES.qris.qrImageUrl, 'the bucket is fetched once');
  assert.deepEqual(revoked, ['blob:mock-qr'], 'the object URL is released');

  // JPEG keeps its real extension instead of claiming to be a PNG.
  const jpeg = boot({ fetchImpl: async () => ({ ok: true, blob: async () => ({ size: 2048, type: 'image/jpeg' }) }) });
  assert.equal(await jpeg.run(CHANNEL_FIXTURES.qris.qrImageUrl, 'QRIS Toko'), 'downloaded');
  assert.equal(downloads.at(-1).download, 'qris-qris-toko.jpg');

  const offline = boot({ fetchImpl: async () => { throw new Error('network down'); } });
  assert.equal(await offline.run(CHANNEL_FIXTURES.qris.qrImageUrl, 'QRIS Toko'), 'opened');
  assert.deepEqual(offline.calls.opened, [CHANNEL_FIXTURES.qris.qrImageUrl], 'the image opens in a new tab instead');

  // Both escapes closed: the fetch fails and the popup is blocked.
  const blocked = boot({
    fetchImpl: async () => { throw new Error('network down'); },
    openImpl: () => null,
  });
  assert.equal(await blocked.run(CHANNEL_FIXTURES.qris.qrImageUrl, 'QRIS Toko'), 'failed',
    'a blocked popup is reported, not swallowed');

  const unsafe = boot({ fetchImpl: async () => ({ ok: true, blob: async () => ({ size: 1, type: 'image/png' }) }) });
  assert.equal(await unsafe.run('javascript:alert(1)', 'x'), 'failed', 'only http(s) images are fetched');
  assert.equal(unsafe.calls.fetch.length, 0);
});

check('the success screen repeats the chosen destination with its actions', () => {
  const { document, ui } = makeStorefrontUi();
  const trip = { admin_whatsapp: '08123456789', pending_dp_expiry_minutes: 120 };
  const order = { code: 'JL261226-AAAAAA', total: 50000, due: 25000, remaining: 25000, scheme: 'DP', items: [] };

  ui.renderSuccess({ ...order, paymentChannel: CHANNEL_FIXTURES.wallet }, trip);
  const card = document.getElementById('success-pay');
  assert.equal(card.classList.contains('hidden'), false, 'the destination is shown after checkout');
  assert.equal(document.getElementById('success-pay-detail').textContent, 'GoPay 081200000000 a.n. Jastip Lokal Bali');
  const copy = document.getElementById('success-pay-copy');
  assert.equal(copy.classList.contains('hidden'), false);
  assert.equal(copy.dataset.copyChannel, '081200000000');
  assert.equal(copy.dataset.copyMessage, 'Nomor e-wallet disalin.');
  assert.equal(document.getElementById('success-pay-download').classList.contains('hidden'), true);
  assert.equal(document.getElementById('success-pay-qr').classList.contains('hidden'), true);

  ui.renderSuccess({ ...order, paymentChannel: CHANNEL_FIXTURES.qris }, trip);
  const qr = document.getElementById('success-pay-qr');
  assert.equal(qr.classList.contains('hidden'), false, 'the QR image is visible on the success screen');
  assert.equal(qr.getAttribute('src'), CHANNEL_FIXTURES.qris.qrImageUrl);
  const download = document.getElementById('success-pay-download');
  assert.equal(download.classList.contains('hidden'), false);
  assert.equal(download.dataset.downloadQr, CHANNEL_FIXTURES.qris.qrImageUrl);
  assert.equal(copy.classList.contains('hidden'), true, 'no number to copy on a QRIS order');
  assert.equal(document.getElementById('success-pay-detail').classList.contains('hidden'), true);

  ui.renderSuccess({ ...order, paymentChannel: CHANNEL_FIXTURES.bank }, trip);
  assert.equal(document.getElementById('success-pay-copy').dataset.copyChannel, 'BCA 1234567890 a.n. Jastip Lokal Bali');
  assert.equal(document.getElementById('success-pay-copy').dataset.copyMessage, 'Detail pembayaran disalin.');

  // An order without a destination (a pre-0.38 row) hides the card entirely.
  ui.renderSuccess({ ...order, paymentChannel: null }, trip);
  assert.equal(card.classList.contains('hidden'), true);
});

check('the akun_bank aliases are gone, in code and in stored overrides', () => {
  for (const src of [configSrc, adminSrc, appSrc, seedSql, schemaSrc]) {
    assert.doesNotMatch(src, /akun_bank/, 'no source file may still name the old tokens');
    assert.doesNotMatch(src, /legacyBankTokens/, 'the alias helper is removed');
  }
  assert.doesNotMatch(adminSrc, /legacyBankTokens/, 'buildContactLink no longer spreads the aliases');

  assert.match(migration040, /akun_bank_2/, 'the delta still knows what to clean up');
  assert.match(migration040, /'\{\{metode_pembayaran\}\}'/, 'old tokens map to the live one');
  assert.match(migration040, /from public\.trip_settings/, 'it rewrites the saved overrides');
  assert.match(migration040, /set message_templates = v_fixed/, 'and writes them back once');
  assert.match(migration040, /if not v_changed then/, 'a second run is a no-op');
});


/* ==========================================================================
 * Admin order editing (0.23.x)
 * ==========================================================================*/
section('admin order editing');

check('order edits are audited in an append-only, admin-only table', () => {
  for (const [name, src] of [['schema.sql', schemaSrc], ['0.23.0', migration0230]]) {
    assert.match(src, /create table if not exists public\.order_edits/, `${name}: table`);
    assert.match(src, /alter table public\.order_edits\s+enable row level security/, `${name}: RLS`);
    assert.match(src, /create policy order_edits_admin_read/, `${name}: policy`);
    assert.match(src, /using \(public\.is_admin\(\)\)/, `${name}: admin gate`);
    assert.doesNotMatch(src, /create policy order_edits_(insert|update|delete)/, `${name}: no write policy`);
    assert.match(
      src,
      /revoke all on table[^;]*public\.order_edits[^;]*from anon, authenticated/,
      `${name}: clients lose write access`
    );
    assert.match(
      src,
      /grant select on table[^;]*public\.order_edits[^;]*to authenticated/,
      `${name}: admins can read the log`
    );
    assert.doesNotMatch(
      src,
      /grant[^;]*on table[^;]*public\.order_edits[^;]*to [^;]*anon/,
      `${name}: anon must not read the log`
    );
  }
  // 0.24.0 widens the kind set; the original three must survive.
  assert.match(
    migration0230,
    /constraint order_edits_kind_chk check \(kind in \('DETAILS', 'SCHEME', 'ITEMS'\)\)/,
    '0.23.0 defines the original kinds'
  );
  for (const [name, src] of [['schema.sql', schemaSrc], ['0.24.0', migration024]]) {
    assert.match(
      src,
      /order_edits_kind_chk[\s\S]{0,100}check \(kind in \('DETAILS', 'SCHEME', 'ITEMS', 'FEES'\)\)/,
      `${name}: fee edits are audited`
    );
  }
});

check('the DP split and the 62… phone form have one home', () => {
  const amounts = sqlBlock(schemaSrc, 'create or replace function public.order_amounts');
  assert.match(amounts, /ceil\(\(total \* pct\)::numeric \/ 10000\) \* 100/, 'rounds up to Rp 100');
  assert.match(amounts, /least\(.*total\)/, 'caps at the total');
  const wa = sqlBlock(schemaSrc, 'create or replace function public.normalize_wa');
  assert.match(wa, /when digits like '0%'\s+then '62' \|\| substr\(digits, 2\)/, '0… -> 62…');

  const submit = sqlBlock(schemaSrc, 'create or replace function public.submit_jastip_order');
  assert.match(submit, /public\.order_amounts\(/, 'submit uses the shared split');
  assert.match(submit, /public\.normalize_wa\(/, 'submit uses the shared phone form');
  const lookup = sqlBlock(schemaSrc, 'create or replace function public.lookup_order');
  assert.match(lookup, /public\.normalize_wa\(/, 'lookup uses the shared phone form');

  for (const [name, src] of [['schema.sql', schemaSrc], ['0.23.0', migration0230]]) {
    assert.match(src, /create or replace function public\.order_amounts/, `${name}: order_amounts`);
    assert.match(src, /create or replace function public\.normalize_wa/, `${name}: normalize_wa`);
  }
});

check('every order-edit RPC is definer, pinned and admin-only', () => {
  const owners = [
    ['admin_update_order_details', migration0231],
    ['admin_set_order_scheme', migration0232],
    ['admin_update_order_items', migration024],
    ['admin_set_order_fees', migration026],
    ['admin_set_order_fee_receipt', migration026],
    ['admin_clear_order_fee_receipt', migration026],
  ];
  for (const [name, migration] of owners) {
    const marker = `create or replace function public.${name}`;
    for (const [label, src] of [['schema.sql', schemaSrc], ['migration', migration]]) {
      const fn = sqlBlock(src, marker);
      assert.ok(fn, `${label}: missing ${name}`);
      assert.match(fn, /security definer/, `${label} ${name}: definer`);
      assert.match(fn, /set search_path = ''/, `${label} ${name}: pinned path`);
      assert.match(fn, /public\.assert_admin\(\)/, `${label} ${name}: authorises`);
    }
    assert.equal(sqlBlock(schemaSrc, marker), sqlBlock(migration, marker), `${name} has drifted`);
    assert.match(
      migration,
      new RegExp(`revoke all on function public\\.${name}\\([^)]*\\)\\s+from public, anon, authenticated, service_role`),
      `${name}: revoke`
    );
    assert.match(
      migration,
      new RegExp(`grant execute on function public\\.${name}\\([^)]*\\)\\s+to authenticated`),
      `${name}: grant`
    );
  }
});

check('the details edit refuses final orders and normalises the phone', () => {
  const fn = sqlBlock(schemaSrc, 'create or replace function public.admin_update_order_details');
  assert.match(fn, /v_order\.status in \('COMPLETED', 'CANCELLED'\)/);
  assert.match(fn, /ORDER_FINAL/);
  assert.match(fn, /public\.normalize_wa\(/);
  assert.match(fn, /COURIER_NOT_FOUND/);
  assert.match(fn, /'DETAILS'/);
  assert.match(fn, /insert into public\.order_edits/);
});

check('the scheme edit is PENDING_DP-only and uses the shared split', () => {
  const fn = sqlBlock(schemaSrc, 'create or replace function public.admin_set_order_scheme');
  assert.match(fn, /v_order\.status <> 'PENDING_DP'/);
  assert.match(fn, /SCHEME_LOCKED/);
  assert.match(fn, /TRIP_ARCHIVED/);
  assert.match(fn, /public\.order_amounts\(v_order\.total_amount, v_scheme\)/);
  assert.match(fn, /'SCHEME'/);
});

check('item edits move quota by the delta and freeze the paid deposit', () => {
  const fn = sqlBlock(schemaSrc, 'create or replace function public.admin_update_order_items');
  assert.match(fn, /v_delta := v_new_qty - v_old_qty/);
  assert.match(fn, /lower\(e\.value ->> 'product_id'\)/, 'payload ids are normalised before the delta map');
  assert.match(fn, /quota_available >= v_delta/);
  assert.match(fn, /quota_available \+ \(-v_delta\)/);
  assert.match(fn, /order by k/, 'products are locked in a stable order');
  assert.match(fn, /if v_order\.status = 'PENDING_DP' then/);
  assert.match(fn, /v_dp := v_order\.dp_amount/);
  assert.match(fn, /TOTAL_BELOW_DEPOSIT/);
  assert.match(fn, /PRODUCT_OTHER_TRIP/);
  assert.match(fn, /ORDER_LOCKED/);
  assert.match(fn, /'ITEMS'/);
});

check('the panel offers each edit only when its RPC exists', () => {
  assert.match(adminHtml, /data-edit-order/);
  assert.match(adminHtml, /data-edit-items/);
  assert.match(adminHtml, /id="order-edit-dialog"/);
  assert.match(adminHtml, /id="order-items-dialog"/);
  assert.match(adminSrc, /const supportsOrderDetails = /);
  assert.match(adminSrc, /const supportsOrderScheme = /);
  assert.match(adminSrc, /const supportsOrderItems = /);
  assert.match(adminSrc, /hasRpc\('admin_update_order_details'/);
  assert.match(adminSrc, /hasRpc\('admin_set_order_scheme'/);
  assert.match(adminSrc, /hasRpc\('admin_update_order_items'/);
  assert.match(adminSrc, /final \|\| !AdminApi\.supportsOrderDetails\(\)/);
  assert.match(adminSrc, /final \|\| order\.status === 'SHIPPED' \|\| !AdminApi\.supportsOrderItems\(\)/);
});

check('the item preview mirrors the server split instead of inventing one', () => {
  assert.match(
    adminSrc,
    /const paid = pending \? calcAmountDue\(total, order\?\.payment_scheme\) : Number\(order\?\.dp_amount \?\? 0\)/,
    'the preview must use the same DP/FULL rule as order_amounts()'
  );
  assert.match(
    adminSrc,
    /els\.orderItemsSave\.dataset\.blocked = remaining < 0 \|\| lines\.length === 0/,
    'a total below the deposit blocks the save'
  );
});

check('order edits go through the RPC, never a direct order_items write', () => {
  for (const name of ['updateOrderDetails', 'setOrderScheme', 'updateOrderItems']) {
    assert.ok(new RegExp(`const ${name} = async`).test(adminSrc), `${name} exists`);
  }
  assert.match(adminSrc, /rpc\('admin_update_order_details'/);
  assert.match(adminSrc, /rpc\('admin_set_order_scheme'/);
  assert.match(adminSrc, /rpc\('admin_update_order_items'/);
  assert.doesNotMatch(adminSrc, /from\('order_items'\)\s*\.\s*(insert|update|delete)\(/);
  assert.doesNotMatch(adminSrc, /from\('orders'\)\s*\.\s*update\(/);
});

check('the new error hints reach the operator in Indonesian', () => {
  for (const hint of [
    'ORDER_FINAL', 'SCHEME_LOCKED', 'TRIP_ARCHIVED', 'ORDER_LOCKED',
    'TOTAL_BELOW_DEPOSIT', 'PRODUCT_OTHER_TRIP', 'PRODUCT_NOT_FOUND',
    'OUT_OF_STOCK', 'ORDER_NOT_FOUND',
  ]) {
    assert.ok(new RegExp(`error\\?\\.hint === '${hint}'`).test(adminSrc), `${hint} is mapped`);
  }
});

check('the order-edit migrations are safe to re-run', () => {
  for (const [name, src] of [
    ['0.23.0', migration0230],
    ['0.23.1', migration0231],
    ['0.23.2', migration0232],
    ['0.23.3', migration0233],
  ]) {
    assert.doesNotMatch(src, /drop table/i, `${name} must not drop a table`);
    assert.doesNotMatch(src, /drop function/i, `${name} must not drop a function`);
  }
  assert.match(migration0230, /create table if not exists public\.order_edits/);
});

/* ==========================================================================
 * Additional fees + invoice (0.24.0 / 0.25.0)
 * ==========================================================================*/
section('additional fees and invoice');

check('additional fees are labelled integer rows, not an order column', () => {
  for (const [name, src] of [['schema.sql', schemaSrc], ['0.24.0', migration024]]) {
    assert.match(src, /create table if not exists public\.order_fees/, `${name}: table`);
    assert.match(src, /constraint order_fees_label_chk\s+check \(length\(btrim\(label\)\) between 1 and 60\)/, `${name}: label length`);
    assert.match(src, /constraint order_fees_amount_chk check \(amount > 0 and amount <= 50000000\)/, `${name}: integer amount`);
    assert.match(src, /alter table public\.order_fees\s+enable row level security/, `${name}: RLS`);
    assert.match(src, /create policy order_fees_admin_read/, `${name}: policy`);
    assert.match(src, /using \(public\.is_admin\(\)\)/, `${name}: admin gate`);
    assert.doesNotMatch(src, /create policy order_fees_(insert|update|delete)/, `${name}: no write policy`);
    assert.match(src, /revoke all on table[^;]*public\.order_fees[^;]*from anon, authenticated/, `${name}: no client write`);
    assert.match(src, /grant select on table[^;]*public\.order_fees[^;]*to authenticated/, `${name}: admins read`);
    assert.doesNotMatch(src, /grant[^;]*on table public\.order_fees[^;]*to [^;]*anon/, `${name}: anon reads nothing`);
  }
});

check('the fee RPC keeps the money invariant and the audit row', () => {
  const fn = sqlBlock(migration026, 'create or replace function public.admin_set_order_fees');
  assert.ok(fn, 'missing admin_set_order_fees');
  assert.match(fn, /v_order\.status in \('COMPLETED', 'CANCELLED'\)/, 'final orders are locked');
  assert.match(fn, /ORDER_FINAL/);
  assert.match(fn, /TRIP_ARCHIVED/);
  assert.match(fn, /public\.order_amounts\(/, 'PENDING_DP uses the shared split');
  assert.match(fn, /TOTAL_BELOW_DEPOSIT/, 'a frozen deposit cannot be refunded by an edit');
  assert.match(fn, /v_dp := v_order\.dp_amount/, 'the collected deposit is frozen');
  assert.match(fn, /'FEES'/, 'the edit is audited');
  assert.match(fn, /insert into public\.order_edits/, 'the audit row is written');
  assert.doesNotMatch(fn, /quota_available/, 'fees must not move stock');
  // SHIPPED is allowed on purpose; the guard must not mention it.
  assert.doesNotMatch(fn, /status = 'SHIPPED'/, 'fees stay editable after dispatch');
  assert.equal(
    sqlBlock(schemaSrc, 'create or replace function public.admin_set_order_fees'),
    fn,
    'schema.sql and the delta must agree'
  );
});

check('an item edit keeps the additional fees in the total', () => {
  // The 0.23.3 function summed only order_items. Shipping that unchanged would
  // have erased every fee from total_amount on the next product edit.
  const fn = sqlBlock(migration024, 'create or replace function public.admin_update_order_items');
  assert.match(fn, /public\.order_totals\(p_order_id\)/, 'the item total goes through order_totals()');
  assert.doesNotMatch(fn, /sum\(quantity \* \(price_at_purchase \+ fee_at_purchase\)\)/, 'no item-only total');
  assert.equal(
    sqlBlock(schemaSrc, 'create or replace function public.admin_update_order_items'),
    fn,
    'schema.sql and the delta must agree'
  );
});

check('the invoice adds items, jastip fees and additional fees', () => {
  const order = {
    order_code: 'JL261214-ABC123',
    total_amount: 60000,
    dp_amount: 30000,
    remaining_amount: 30000,
    payment_scheme: 'DP',
    status: 'DP_PAID',
    courier: 'JNE',
  };
  const items = [
    { name: 'Kopi', quantity: 2, price: 20000, fee: 2500 },
    { name: 'Teh', quantity: 1, price: 10000, fee: 0 },
  ];
  const fees = [{ label: 'Parkir', amount: 5000 }];
  const summary = invoiceSummary(order, { items, fees });

  assert.equal(summary.itemsTotal, 50000, 'quantity x price');
  assert.equal(summary.jastipTotal, 5000, 'quantity x jastip fee');
  assert.equal(summary.feesTotal, 5000, 'additional fees');
  assert.equal(summary.total, 60000, 'items + jastip + fees');
  assert.equal(summary.paid, 30000);
  assert.equal(summary.remaining, 30000);
  assert.equal(summary.priced, true);
  assert.equal(summary.schemeText, 'DP 50%');
  assert.equal(summary.showRemaining, true);

  const text = invoiceText(summary);
  assert.ok(text.includes(`Subtotal produk: ${formatRupiah(50000)}`));
  assert.ok(text.includes(`Biaya jastip: ${formatRupiah(5000)}`));
  assert.ok(text.includes(`Biaya tambahan: ${formatRupiah(5000)}`));
  assert.ok(text.includes(`Total: ${formatRupiah(60000)}`));
  assert.ok(text.includes('Parkir'));
  assert.ok(text.includes(`Sisa: ${formatRupiah(30000)}`));
  assert.ok(!text.includes('Status:'), 'the workflow status is not printed on the bill');
});

check('the invoice heading and note follow the branding bundle', () => {
  const order = {
    order_code: 'JL261217-ABC123',
    total_amount: 60000,
    dp_amount: 30000,
    remaining_amount: 30000,
    payment_scheme: 'DP',
    status: 'DP_PAID',
  };
  const branded = invoiceSummary(order, {
    items: [{ name: 'Kopi', quantity: 1, price: 60000, fee: 0 }],
    branding: {
      site_name: 'Titipan Rasa',
      invoice_note: 'Baris satu.\nBaris dua.\n\nBaris tiga.',
    },
  });
  assert.equal(branded.siteName, 'Titipan Rasa');
  assert.equal(branded.invoiceNote, 'Baris satu.\nBaris dua.\n\nBaris tiga.', 'line breaks survive');
  const text = invoiceText(branded);
  assert.ok(text.startsWith('INVOICE Titipan Rasa'), 'the plain-text heading follows the site name');
  assert.ok(text.includes('\nBaris satu.\nBaris dua.'), 'the note is appended with its lines');

  const blankNote = invoiceSummary(order, { branding: { site_name: 'Titipan Rasa', invoice_note: '   ' } });
  assert.equal(blankNote.invoiceNote, '', 'an explicit blank hides the note');
  assert.ok(!invoiceText(blankNote).includes('Baris satu'));

  const unbranded = invoiceSummary(order);
  assert.equal(unbranded.siteName, DEFAULT_BRANDING.site_name, 'no bundle keeps the built-in name');
  assert.ok(invoiceText(unbranded).startsWith('INVOICE Jastip Lokal Indonesia'));
  assert.equal(unbranded.invoiceNote, DEFAULT_BRANDING.invoice_note, 'older records get the default note');
});

check('a cancelled invoice says so without a status row', () => {
  const summary = invoiceSummary({
    order_code: 'JL261217-CANCEL',
    status: 'CANCELLED',
    payment_scheme: 'DP',
    total_amount: 50000,
    dp_amount: 25000,
    remaining_amount: 25000,
  });
  assert.equal(summary.cancelled, true);
  const text = invoiceText(summary);
  assert.ok(text.includes('DIBATALKAN'), 'a voided bill carries a warning');
  assert.ok(!text.includes('Status:'));
  assert.ok(!invoiceText(invoiceSummary({ status: 'DP_PAID' })).includes('DIBATALKAN'));
});

check('a full-payment invoice has nothing left to collect', () => {
  const summary = invoiceSummary({
    order_code: 'JL261214-FULL01',
    total_amount: 42000,
    dp_amount: 42000,
    remaining_amount: 0,
    payment_scheme: 'FULL',
    status: 'DP_PAID',
  }, { items: [{ name: 'Kue', quantity: 1, price: 42000, fee: 0 }], fees: [] });
  assert.equal(summary.total, 42000);
  assert.equal(summary.paid, 42000);
  assert.equal(summary.remaining, 0);
  assert.equal(summary.schemeText, 'Pembayaran penuh');
  assert.equal(summary.showRemaining, false);
  assert.ok(!invoiceText(summary).includes('Sisa:'));
  assert.ok(!invoiceText(summary).includes('Status:'), 'a settled bill has no status line');

  const cancelled = invoiceSummary({
    status: 'CANCELLED', payment_scheme: 'DP', total_amount: 50000, dp_amount: 25000, remaining_amount: 25000,
  });
  assert.equal(cancelled.showRemaining, false, 'a cancelled order owes nothing');
});

check('a pre-0.25 lookup falls back to the stored totals', () => {
  // The old payload carried names and quantities only. The invoice must still
  // print the order total instead of inventing a Rp 0 from missing prices.
  const summary = invoiceSummary({
    order_code: 'JL261214-OLD001',
    total_amount: 57000,
    dp_amount: 28500,
    remaining_amount: 28500,
    payment_scheme: 'DP',
    status: 'PENDING_DP',
  }, { items: [{ name: 'Kopi', quantity: 2 }] });
  assert.equal(summary.priced, false);
  assert.equal(summary.total, 57000);
  assert.equal(summary.remaining, 28500);
  const text = invoiceText(summary);
  assert.ok(text.includes('- Kopi x 2'));
  assert.ok(!text.includes('Subtotal produk:'), 'no per-line maths without prices');
  assert.ok(text.includes(`Total: ${formatRupiah(57000)}`));
});

check('the fee total is integer Rupiah, even from string inputs', () => {
  assert.equal(sumAdditionalFees([{ amount: '5000' }, { amount: '2500' }]), 7500);
  assert.equal(sumAdditionalFees([{ amount: -1 }, { amount: 'abc' }]), 0);
  assert.equal(sumAdditionalFees(null), 0);
});

check('the fee tokens are known to the template renderer', () => {
  const labels = Object.fromEntries(MESSAGE_TOKENS.map((entry) => [entry.token, entry.label]));
  assert.ok(labels.subtotal, 'subtotal token');
  assert.ok(labels.biaya_tambahan, 'biaya_tambahan token');
  assert.equal(unknownMessageTokens('Total {{total}}, biaya {{biaya_tambahan}}').length, 0);
  const text = renderMessageTemplate('{{subtotal}} / {{biaya_tambahan}}', {
    subtotal: formatRupiah(50000),
    biaya_tambahan: formatRupiah(5000),
  });
  assert.equal(text, `${formatRupiah(50000)} / ${formatRupiah(5000)}`);
  assert.match(adminSrc, /biaya_tambahan: feeRows \? formatRupiah\(feesTotal\) : '—'/,
    'the panel fills the token from the order fees');
});

check('the admin panel ships the fee and invoice controls', () => {
  const adminDoc = new JSDOM(adminHtml).window.document;
  ['order-fees-dialog', 'order-fees-form', 'order-fees-list', 'order-fees-add',
   'order-fees-items', 'order-fees-additional', 'order-fees-grand',
   'invoice-dialog', 'invoice-preview', 'invoice-print', 'invoice-print-button',
   'invoice-share-button', 'invoice-wa-button'].forEach((id) => {
    assert.ok(adminDoc.getElementById(id), `#${id} is missing from admin.html`);
  });
  assert.match(adminHtml, /id="invoice-print" class="invoice-print-only"/);
  assert.match(adminHtml, /@media print[\s\S]*body\.printing-invoice > \*:not\(#invoice-print\)/);

  assert.match(adminSrc, /hasRpc\('admin_set_order_fees'/, 'the fee RPC is probed');
  assert.match(adminSrc, /supportsOrderFees\(\)/, 'the panel knows whether fees are available');
  assert.match(adminSrc, /setOrderFees = async/, 'the only fee write path is the RPC');
  assert.match(adminSrc, /rpc\('admin_set_order_fees'/, 'fees go through the RPC');
  assert.doesNotMatch(adminSrc, /from\('order_fees'\)\.(insert|update|delete)/, 'no direct fee writes');
  assert.match(adminSrc, /feesButton\.classList\.toggle\('hidden', final \|\| !AdminApi\.supportsOrderFees\(\)\)/);
  assert.match(adminSrc, /data-invoice/, 'the invoice button is wired');
  assert.match(adminSrc, /invoiceSummary\(order,/, 'the invoice uses the shared model');
  assert.match(adminSrc, /branding: AdminStore\.get\(\)\.trip\?\.branding/, 'the admin invoice follows the Tampilan bundle');
  assert.match(adminSrc, /summary\.siteName \|\| 'Jastip Lokal'/, 'the invoice heading falls back to the brand name');
  assert.match(adminSrc, /summary\.cancelled/, 'a voided invoice carries a badge');
  assert.doesNotMatch(adminSrc, /invoiceRow\('Status'/, 'the bill no longer prints the workflow status');
  assert.match(adminSrc, /whitespace-pre-line[\s\S]{0,120}summary\.invoiceNote|summary\.invoiceNote[\s\S]{0,80}whitespace-pre-line/,
    'the note keeps its lines');
  assert.match(adminSrc, /invoiceText\(invoiceRequest\.summary\)/, 'sharing uses the plain-text invoice');
  assert.match(adminSrc, /navigator\.share/, 'Web Share is offered');
  assert.match(adminSrc, /navigator\.clipboard\.writeText/, 'clipboard is the fallback');
});

check('cek.html shows fees and can print the invoice', () => {
  const cekHtml = read('cek.html');
  const cekSrc = read('js/cek.js');
  ['result-fees', 'result-fees-list', 'result-print', 'result-share', 'invoice-print'].forEach((id) => {
    assert.ok(cekHtml.includes(`id="${id}"`), `#${id} is missing from cek.html`);
  });
  assert.match(cekSrc, /renderFees\(order\?\.fees\)/);
  assert.match(cekSrc, /invoiceSummary\(order,/, 'the buyer invoice uses the shared model');
  assert.match(cekSrc, /invoiceText\(summary\)/, 'sharing uses the plain-text invoice');
  assert.match(cekSrc, /LookupUI\.setBranding\(branding\)/, 'the page feeds branding into the invoice');
  assert.match(cekSrc, /branding,\n\s*\}\);/, 'the invoice summary receives the bundle');
  assert.match(cekSrc, /const setBranding = \(value\)/, 'a late branding read repaints the invoice');
  assert.match(cekSrc, /summary\.siteName \|\| 'Jastip Lokal'/, 'the heading follows the site name');
  assert.doesNotMatch(cekSrc, /invoiceRow\('Status'/, 'the buyer bill has no workflow status');
  assert.match(cekSrc, /summary\.invoiceNote/, 'the buyer bill prints the admin note');
  assert.match(cekSrc, /body\.classList\.add\('printing-invoice'\)/, 'print toggles the print sheet');
  assert.doesNotMatch(cekSrc, /\.innerHTML\s*=/, 'the lookup still never assigns innerHTML');
  assert.doesNotMatch(cekSrc, /insertAdjacentHTML/, 'the lookup still never inserts HTML');
});

check('the lookup invoice payload adds prices, fees and receipts, never PII', () => {
  const fn = sqlBlock(migration038, 'create or replace function public.lookup_order');
  for (const key of ["'price'", "'fee'", "'fees'", "'fees_amount'", "'items_total'", "'receipt'", "'purchase_receipts'", "'settled'", "'settled_at'"]) {
    assert.ok(fn.includes(key), `missing ${key}`);
  }
  for (const field of ['customer_name', 'shipping_address', 'customer_wa']) {
    assert.ok(!new RegExp(`'${field}'`).test(fn), `the payload must not return ${field}`);
  }
  assert.match(fn, /public\.normalize_wa\(/, 'the factor pair is unchanged');
  assert.match(fn, /order_fee_receipts/, 'the fee rows carry their receipt');
  assert.match(fn, /order_purchase_receipts/, 'the order carries its purchase receipts');
  assert.match(fn, /signed_url_expires_at > now\(\)/, 'an expired link is not handed out');
  assert.equal(sqlBlock(schemaSrc, 'create or replace function public.lookup_order'), fn,
    'schema.sql and the delta must agree');
});

check('purchase receipts are optional, capped at ten and admin-only', () => {
  for (const [name, src] of [['schema.sql', schemaSrc], ['0.27.0', migration027]]) {
    assert.match(src, /create table if not exists public\.order_purchase_receipts/, `${name}: table`);
    assert.match(src, /order_id\s+uuid\s+not null/, `${name}: belongs to one order`);
    assert.match(src, /on delete cascade/, `${name}: deleting an order removes its receipts`);
    assert.match(src, /constraint order_purchase_receipts_mime_chk check/, `${name}: MIME allowlist`);
    assert.match(src, /constraint order_purchase_receipts_size_chk check \(byte_size between 1 and 5242880\)/, `${name}: 5 MB cap`);
    assert.match(src, /alter table public\.order_purchase_receipts\s+enable row level security/, `${name}: RLS`);
    assert.match(src, /create policy order_purchase_receipts_admin_read/, `${name}: policy`);
    assert.match(src, /using \(public\.is_admin\(\)\)/, `${name}: admin gate`);
    assert.doesNotMatch(src, /create policy order_purchase_receipts_(insert|update|delete)/, `${name}: no write policy`);
    assert.match(src, /revoke all on table[^;]*public\.order_purchase_receipts[^;]*from anon, authenticated/, `${name}: no client write`);
    assert.match(src, /grant select on table[^;]*public\.order_purchase_receipts[^;]*to authenticated/, `${name}: admins read`);
    assert.doesNotMatch(src, /grant[^;]*on table public\.order_purchase_receipts[^;]*to [^;]*anon/, `${name}: anon reads nothing`);
    assert.match(src, /c_max_receipts constant int := 10/, `${name}: ten receipts per order`);
    assert.match(src, /RECEIPT_LIMIT_REACHED/, `${name}: the limit has a named error`);
    assert.match(src, /ORDER_CANCELLED/, `${name}: a cancelled order cannot be documented`);
  }
  assert.match(migration027, /kind in \('DETAILS', 'SCHEME', 'ITEMS', 'FEES', 'RECEIPT', 'PURCHASE_RECEIPT'\)/);
  // 0.32.0 adds SETTLEMENT and UNPAID_SHIP, so the schema's final constraint
  // is a superset of the 0.27.0 list.
  assert.match(
    schemaSrc,
    /kind in \('DETAILS', 'SCHEME', 'ITEMS', 'FEES', 'RECEIPT', 'PURCHASE_RECEIPT',\s*'SETTLEMENT', 'UNPAID_SHIP'\)/
  );
});

check('the purchase receipt RPCs are the only write path and audit every change', () => {
  for (const fnName of [
    'admin_add_order_purchase_receipt',
    'admin_refresh_order_purchase_receipt',
    'admin_clear_order_purchase_receipt',
  ]) {
    const fn = sqlBlock(migration027, `create or replace function public.${fnName}`);
    assert.ok(fn, `missing ${fnName}`);
    assert.match(fn, /public\.assert_admin\(\)/, `${fnName}: admin only`);
    assert.match(fn, /for update/, `${fnName}: locks the order`);
    assert.match(fn, /TRIP_ARCHIVED/, `${fnName}: archived trip refused`);
    assert.match(fn, /'PURCHASE_RECEIPT'/, `${fnName}: audited`);
    assert.match(migration027, new RegExp(`grant execute on function public\\.${fnName}\\([^)]*\\)\\s+to authenticated`), `${fnName}: admins may call it`);
    assert.doesNotMatch(migration027, new RegExp(`grant execute on function public\\.${fnName}\\([^)]*\\)\\s+to [^;]*anon`), `${fnName}: anon may not`);
  }
  const addFn = sqlBlock(migration027, 'create or replace function public.admin_add_order_purchase_receipt');
  assert.match(addFn, /v_path not like 'orders\/' \|\| p_order_id::text \|\| '\/purchases\/%'/, 'the object path is pinned to the order');
  assert.match(addFn, /p_signed_url_expires_at <= now\(\)/, 'a dead link is refused');
});

section('order settlement (0.32.0)');

check('payment state separates the bill from the workflow', () => {
  assert.equal(
    paymentState({ status: 'PENDING_DP', remaining_amount: 19000, payment_scheme: 'DP' }),
    'UNPAID'
  );
  assert.equal(
    paymentState({ status: 'DP_PAID', remaining_amount: 19000, payment_scheme: 'DP' }),
    'BALANCE_DUE'
  );
  assert.equal(
    paymentState({ status: 'PURCHASED', remaining_amount: 19000, payment_scheme: 'DP' }),
    'BALANCE_DUE'
  );
  assert.equal(
    paymentState({
      status: 'PURCHASED', remaining_amount: 19000, payment_scheme: 'DP',
      settled_at: '2026-12-19T03:00:00Z',
    }),
    'SETTLED'
  );
  assert.equal(
    paymentState({ status: 'PURCHASED', remaining_amount: 0, payment_scheme: 'FULL' }),
    'SETTLED'
  );
  assert.equal(paymentState({ status: 'CANCELLED', remaining_amount: 19000 }), null);
  assert.equal(PAYMENT_STATE_LABELS.BALANCE_DUE, 'Belum lunas');
  assert.equal(PAYMENT_STATE_LABELS.SETTLED, 'Lunas');
});

check('a settled invoice reads fully paid without rewriting dp_amount', () => {
  const order = {
    order_code: 'JL261219-AAAAAA', status: 'PURCHASED', payment_scheme: 'DP',
    total_amount: 38000, dp_amount: 19000, remaining_amount: 19000,
    settled_at: '2026-12-19T03:00:00Z',
  };
  const items = [{ name: 'Keripik', quantity: 1, price: 38000, fee: 0 }];

  const settled = invoiceSummary(order, { items });
  assert.equal(settled.paid, 38000, 'the collected balance is part of what was paid');
  assert.equal(settled.remaining, 0);
  assert.equal(settled.showRemaining, false, 'a settled bill must not print a Sisa row');
  assert.equal(settled.settled, true);
  assert.equal(settled.settledAt, order.settled_at);
  assert.match(invoiceText(settled), /Lunas pada/);

  // The stored deposit is a record of money received; settlement is separate.
  assert.equal(order.dp_amount, 19000);
  assert.equal(order.remaining_amount, 19000);

  const unsettled = invoiceSummary({ ...order, settled_at: null }, { items });
  assert.equal(unsettled.paid, 19000);
  assert.equal(unsettled.remaining, 19000);
  assert.equal(unsettled.showRemaining, true);
});

check('a settled order has nothing outstanding and stops asking for a balance', () => {
  assert.equal(
    hasOutstandingBalance({ status: 'PURCHASED', remaining_amount: 19000, settled_at: '2026-12-19T00:00:00Z' }),
    false
  );
  assert.equal(
    hasOutstandingBalance({ status: 'PURCHASED', remaining_amount: 19000, settled: true }),
    false
  );
  assert.equal(hasOutstandingBalance({ status: 'PURCHASED', remaining_amount: 19000 }), true);
  assert.match(statusHint('DP_PAID', 'DP', true), /lunas/);
  assert.match(statusHint('DP_PAID', 'DP', false), /sisa pelunasan/);
});

check('0.32.0 adds settlement without a new status', () => {
  for (const [name, src] of [['schema.sql', schemaSrc], ['0.32.0', migration032]]) {
    assert.match(src, /add column if not exists settled_at timestamptz/, `${name}: settled_at`);
    assert.match(src, /add column if not exists settled_by uuid/, `${name}: settled_by`);
    assert.match(src, /create or replace function public\.admin_settle_order\(p_order_id uuid\)/, `${name}: RPC`);
    assert.match(src, /create trigger orders_freeze_settled/, `${name}: freeze trigger`);
    assert.match(src, /hint = 'PAYMENT_PENDING'/, `${name}: no balance before the deposit`);
    assert.match(src, /hint = 'ORDER_FINAL'/, `${name}: a cancelled order owes nothing`);
    assert.match(src, /hint = 'ORDER_SETTLED'/, `${name}: settled amounts are frozen`);
    assert.match(src, /'SETTLEMENT'/, `${name}: audited`);
    assert.match(src, /grant execute on function public\.admin_settle_order\(uuid\) to authenticated/, `${name}: admins only`);
    assert.doesNotMatch(src, /grant execute on function public\.admin_settle_order\(uuid\)[^;]*anon/, `${name}: anon may not settle`);
  }
  // The workflow enum is untouched: settlement is a money event, not a status.
  assert.doesNotMatch(migration032, /alter table[^;]*orders_status_chk/, 'no new status value');
  assert.equal(
    sqlBlock(schemaSrc, 'create or replace function public.admin_settle_order'),
    sqlBlock(migration032, 'create or replace function public.admin_settle_order'),
    'schema.sql and the delta must agree'
  );
});

check('the server refuses Dikirim on an unpaid DP order unless overridden', () => {
  const fn = sqlBlock(migration032, 'create or replace function public.apply_order_status');
  assert.ok(fn, 'missing apply_order_status in 0.32.0');
  assert.match(fn, /v_status = 'SHIPPED'/);
  assert.match(fn, /v_order\.payment_scheme = 'DP'/);
  assert.match(fn, /v_order\.settled_at is null/);
  assert.match(fn, /v_order\.remaining_amount > 0/);
  assert.match(fn, /p_allow_unpaid/);
  assert.match(fn, /hint = 'BALANCE_OUTSTANDING'/, 'the block is named');
  assert.match(fn, /'UNPAID_SHIP'/, 'the override is audited');
  assert.equal(
    sqlBlock(schemaSrc, 'create or replace function public.apply_order_status'), fn,
    'schema.sql and the delta must agree'
  );
});

check('Tandai Lunas is admin-only, idempotent and audited', () => {
  const fn = sqlBlock(migration032, 'create or replace function public.admin_settle_order');
  assert.ok(fn, 'missing admin_settle_order');
  assert.match(fn, /public\.assert_admin\(\)/, 'admin only');
  assert.match(fn, /for update/, 'locks the order');
  assert.match(fn, /v_order\.status = 'PENDING_DP'/, 'refused before the first payment');
  assert.match(fn, /v_order\.status = 'CANCELLED'/, 'refused on a void order');
  assert.match(fn, /v_order\.settled_at is not null or v_order\.remaining_amount <= 0/, 'idempotent');
  assert.match(fn, /'changed', false/, 'a repeat is a no-op');
  assert.match(fn, /set settled_at = now\(\)/, 'records when');
  assert.match(fn, /settled_by = v_actor/, 'records who');
  assert.match(fn, /'SETTLEMENT'/, 'audit row');
  assert.doesNotMatch(fn, /TRIP_ARCHIVED/, 'settling money is allowed on an archived trip');
  assert.doesNotMatch(fn, /update public\.orders\s+set\s+total_amount/, 'the bill is not rewritten');
});

check('the admin panel and lookup page surface settlement', () => {
  assert.match(adminSrc, /const ORDER_SELECT_SETTLEMENT = ', settled_at, settled_by'/);
  assert.match(adminSrc, /rpc\('admin_settle_order', \{ p_order_id: id \}\)/, 'the panel calls the RPC');
  assert.match(adminSrc, /hasRpc\('admin_settle_order'/, 'the feature is probed');
  assert.match(adminSrc, /params\.p_allow_unpaid = tracking\?\.allow_unpaid === true/, 'the override is explicit');
  assert.match(adminSrc, /supportsSettlement\(\)/, 'the flag gates the override and the button');
  assert.match(adminSrc, /const applySettlementLocally = /, 'the row updates in place');
  assert.match(adminSrc, /paymentState\(order\) !== 'BALANCE_DUE'/, 'Tandai Lunas only on a due balance');
  assert.match(
    adminSrc,
    /hasOutstandingBalance\(order\) \? order\.remaining_amount : 0/,
    'the row Sisa line reflects what is still owed, not what was billed'
  );

  const adminDoc = new JSDOM(adminHtml).window.document;
  const rowTemplate = adminDoc.getElementById('tpl-order-row')?.content;
  assert.ok(rowTemplate?.querySelector('[data-pay-badge]'), 'the row carries a payment badge');
  assert.ok(rowTemplate?.querySelector('[data-settle]'), 'the row carries Tandai Lunas');
  assert.ok(adminDoc.getElementById('tracking-allow-unpaid'), 'the override checkbox is in the shipping dialog');
  assert.ok(adminDoc.getElementById('settle-dialog'), 'the confirmation dialog exists');

  assert.match(cekSrc, /result-pay-badge/);
  assert.match(cekSrc, /paymentState\(order\)/);
  assert.match(cekSrc, /invoiceModel\.paid/, 'a settled order shows the collected total');
  assert.match(cekSrc, /Lunas pada/, 'the settlement date is shown');
});

check('the receipts table is admin-read-only and never leaks to anon', () => {
  for (const [name, src] of [['schema.sql', schemaSrc], ['0.26.0', migration026]]) {
    assert.match(src, /create table if not exists public\.order_fee_receipts/, `${name}: table`);
    assert.match(src, /order_fee_id\s+uuid\s+not null unique/, `${name}: one receipt per fee`);
    assert.match(src, /on delete cascade/, `${name}: deleting a fee removes its receipt`);
    assert.match(src, /constraint order_fee_receipts_mime_chk check/, `${name}: MIME allowlist`);
    assert.match(src, /constraint order_fee_receipts_size_chk check \(byte_size between 1 and 5242880\)/, `${name}: 5 MB cap`);
    assert.match(src, /alter table public\.order_fee_receipts\s+enable row level security/, `${name}: RLS`);
    assert.match(src, /create policy order_fee_receipts_admin_read/, `${name}: policy`);
    assert.match(src, /using \(public\.is_admin\(\)\)/, `${name}: admin gate`);
    assert.doesNotMatch(src, /create policy order_fee_receipts_(insert|update|delete)/, `${name}: no write policy`);
    assert.match(src, /revoke all on table[^;]*public\.order_fee_receipts[^;]*from anon, authenticated/, `${name}: no client write`);
    assert.match(src, /grant select on table[^;]*public\.order_fee_receipts[^;]*to authenticated/, `${name}: admins read`);
    assert.doesNotMatch(src, /grant[^;]*on table public\.order_fee_receipts[^;]*to [^;]*anon/, `${name}: anon reads nothing`);
  }
  assert.match(migration026, /kind in \('DETAILS', 'SCHEME', 'ITEMS', 'FEES', 'RECEIPT'\)/);
  assert.match(schemaSrc, /kind in \('DETAILS', 'SCHEME', 'ITEMS', 'FEES', 'RECEIPT'\)/);
});

check('the fee RPC preserves ids and receipts across an edit', () => {
  const fn = sqlBlock(migration026, 'create or replace function public.admin_set_order_fees');
  assert.ok(fn, 'missing the 0.26.0 admin_set_order_fees');
  assert.match(fn, /v_keep := array_append\(v_keep, v_id\)/, 'kept ids are collected');
  assert.match(fn, /delete from public\.order_fees f[\s\S]*not \(f\.id = any\(v_keep\)\)/, 'only dropped rows are deleted');
  assert.match(fn, /update public\.order_fees[\s\S]*where id = v_id/, 'kept rows are updated in place');
  assert.match(fn, /v_has_ids/, 'a no-id payload keeps the old replace-all behaviour');
  assert.match(fn, /order_fee_receipts/, 'the return carries receipt metadata');
  assert.doesNotMatch(fn, /delete from public\.order_fees where order_id = p_order_id;/, 'no blind delete-all');
  assert.equal(sqlBlock(schemaSrc, 'create or replace function public.admin_set_order_fees'), fn,
    'schema.sql and the delta must agree');
});

check('receipt upload/removal is RPC-only, validated and audited', () => {
  const setFn = sqlBlock(migration026, 'create or replace function public.admin_set_order_fee_receipt');
  assert.ok(setFn, 'missing admin_set_order_fee_receipt');
  assert.match(setFn, /public\.assert_admin\(\)/);
  assert.match(setFn, /FEE_NOT_FOUND/);
  assert.match(setFn, /v_path not like 'orders\/'/, 'the object path is pinned to the order and fee');
  assert.match(setFn, /image\/jpeg', 'image\/png', 'image\/webp', 'application\/pdf/);
  assert.match(setFn, /p_byte_size > 5242880/);
  assert.match(setFn, /v_url !~ '\^https:\/\//);
  assert.match(setFn, /on conflict \(order_fee_id\) do update/);
  assert.match(setFn, /'RECEIPT'/);

  const clearFn = sqlBlock(migration026, 'create or replace function public.admin_clear_order_fee_receipt');
  assert.ok(clearFn, 'missing admin_clear_order_fee_receipt');
  assert.match(clearFn, /object_path/, 'the panel needs the path for Storage cleanup');
  assert.match(clearFn, /'RECEIPT'/);
  assert.doesNotMatch(adminSrc, /from\('order_fee_receipts'\)\.(insert|update|delete)/, 'no direct receipt writes');
});

check('the storage bucket is private and admin-only', () => {
  assert.match(migration0261, /insert into storage\.buckets/);
  assert.match(migration0261, /'order-receipts'/);
  assert.match(migration0261, /false,\s*\n?\s*5242880/, 'private bucket with the 5 MB limit');
  assert.match(migration0261, /array\['image\/jpeg', 'image\/png', 'image\/webp', 'application\/pdf'\]/);
  assert.match(migration0261, /create policy order_receipts_admin_read[\s\S]*public\.is_admin\(\)/);
  assert.match(migration0261, /create policy order_receipts_admin_insert[\s\S]*public\.is_admin\(\)/);
  assert.match(migration0261, /create policy order_receipts_admin_delete[\s\S]*public\.is_admin\(\)/);
  assert.doesNotMatch(migration0261, /to anon/, 'no anon Storage policy: signed URLs are the buyer path');
});

check('the admin panel ships receipt controls and the receipt-aware message', () => {
  const adminDoc = new JSDOM(adminHtml).window.document;
  ['order-fees-receipt-note', 'tpl-order-fees-receipt-note'].forEach((id) => {
    assert.ok(adminDoc.getElementById(id), `#${id} is missing from admin.html`);
  });
  assert.match(adminSrc, /hasRpc\('admin_set_order_fee_receipt'/);
  assert.match(adminSrc, /supportsFeeReceipts/);
  assert.match(adminSrc, /uploadFeeReceipt/);
  assert.match(adminSrc, /setOrderFeeReceipt/);
  assert.match(adminSrc, /clearOrderFeeReceipt/);
  assert.match(adminSrc, /rincian_biaya/, 'the message fills the fee breakdown token');
  assert.match(adminSrc, /data-fee-receipt-view/);
  assert.match(adminSrc, /data-fee-receipt-refresh/, 'a stored signed URL can be refreshed');
  assert.match(adminSrc, /view\.dataset\.blocked = liveUrl \? '' : '1'/, 'an expired Lihat stays blocked');
  assert.match(adminSrc, /control\.disabled = busy \|\| control\.dataset\.blocked === '1'/, 'the busy toggle must not re-enable a blocked receipt control');
  assert.match(adminSrc, /signFeeReceipt/);
  assert.match(adminSrc, /RECEIPT_MAX_BYTES = 5 \* 1024 \* 1024/);
  assert.match(adminSrc, /RECEIPT_MIME = Object\.freeze\(\[/);
  assert.match(adminSrc, /orderFeesValues\(feesRequest\.lines\)/, 'a staged file survives a list rebuild');
  assert.doesNotMatch(adminSrc, /from\('order_fee_receipts'\)\.(insert|update|delete)/, 'no direct receipt writes');
});

check('cek.html renders a live receipt link and hides an expired one', () => {
  const cekHtml = read('cek.html');
  const cekSrc = read('js/cek.js');
  assert.match(cekHtml, /data-fee-receipt/);
  assert.match(cekHtml, /data-fee-receipt-expired/);
  assert.match(cekSrc, /feeReceiptUrl\(fee\)/);
  assert.match(cekSrc, /Lihat bukti/);
  assert.doesNotMatch(cekSrc, /\.innerHTML\s*=/, 'the lookup still never assigns innerHTML');
});

check('the admin panel ships purchase receipt controls and the buyer link', () => {
  const adminDoc = new JSDOM(adminHtml).window.document;
  ['order-purchase-dialog', 'order-purchase-list', 'tpl-order-purchase-note'].forEach((id) => {
    assert.ok(adminDoc.getElementById(id), `#${id} is missing from admin.html`);
  });
  assert.match(adminSrc, /hasRpc\('admin_add_order_purchase_receipt'/);
  assert.match(adminSrc, /supportsPurchaseReceipts/);
  assert.match(adminSrc, /uploadPurchaseReceipt/);
  assert.match(adminSrc, /addOrderPurchaseReceipt/);
  assert.match(adminSrc, /refreshOrderPurchaseReceipt/);
  assert.match(adminSrc, /clearOrderPurchaseReceipt/);
  assert.match(adminSrc, /data-purchase-view/);
  assert.match(adminSrc, /data-purchase-refresh/);
  assert.match(adminSrc, /data-purchase-remove/);
  assert.match(adminSrc, /PURCHASE_RECEIPT_LIMIT/);
  assert.match(adminSrc, /purchaseStatuses = \['PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED'\]/);
  assert.doesNotMatch(adminSrc, /from\('order_purchase_receipts'\)\.(insert|update|delete)/, 'no direct receipt writes');
  assert.match(configSrc, /Barang sudah dibeli[\s\S]{0,200}\{\{link_cek\}\}/, 'the purchased template points at the receipt page');
});

check('cek.html renders purchase receipts with the same live-link rule', () => {
  const cekHtml = read('cek.html');
  const cekSrc = read('js/cek.js');
  assert.match(cekHtml, /tpl-purchase/);
  assert.match(cekHtml, /data-purchase-link/);
  assert.match(cekHtml, /data-purchase-expired/);
  assert.match(cekSrc, /renderPurchaseReceipts\(order\?\.purchase_receipts\)/);
  assert.match(cekSrc, /feeReceiptUrl\(\{ receipt \}\)/);
  assert.doesNotMatch(cekSrc, /\.innerHTML\s*=/, 'the lookup still never assigns innerHTML');
});

check('the 0.24.0–0.27.0 migrations are safe to re-run', () => {
  for (const [name, src] of [['0.24.0', migration024], ['0.25.0', migration025], ['0.26.0', migration026], ['0.27.0', migration027]]) {
    assert.doesNotMatch(src, /drop table/i, `${name} must not drop a table`);
    assert.doesNotMatch(src, /drop function/i, `${name} must not drop a function`);
    assert.match(src, /create or replace function/, `${name}: functions are replaceable`);
  }
  assert.match(migration024, /create table if not exists public\.order_fees/);
  assert.match(migration026, /create table if not exists public\.order_fee_receipts/);
  assert.match(migration026, /drop constraint if exists order_edits_kind_chk/);
  assert.match(migration027, /create table if not exists public\.order_purchase_receipts/);
  assert.match(migration027, /drop constraint if exists order_edits_kind_chk/);
  assert.doesNotMatch(migration0261, /drop table/i);
  assert.match(migration0261, /on conflict \(id\) do update/, 'the bucket upsert is idempotent');
});

/* ==========================================================================
 * Branding, SEO meta & theme presets
 * ==========================================================================*/
section('Branding & theme');

check('normalizeBranding fills defaults and honours explicit blanks', () => {
  const defaults = normalizeBranding(null);
  assert.equal(defaults.site_name, DEFAULT_BRANDING.site_name);
  assert.equal(defaults.theme, DEFAULT_THEME);
  assert.equal(defaults.footer_brand, DEFAULT_BRANDING.footer_brand);

  const cleared = normalizeBranding({ footer_brand: '', meta_description: '', site_name: '' });
  assert.equal(cleared.footer_brand, '', 'blank footer brand hides instead of falling back');
  assert.equal(cleared.meta_description, '', 'blank description clears it');
  assert.equal(cleared.site_name, DEFAULT_BRANDING.site_name, 'site name always has a value');
});

check('normalizeBranding bounds every field and strips control characters', () => {
  const long = 'x'.repeat(500);
  const b = normalizeBranding({
    site_name: long, header_subtitle: long, banner_label: long, title_template: long,
  });
  assert.equal(b.site_name.length, BRANDING_LIMITS.site_name);
  assert.equal(b.header_subtitle.length, BRANDING_LIMITS.header_subtitle);
  assert.equal(b.banner_label.length, BRANDING_LIMITS.banner_label);
  assert.equal(b.title_template.length, BRANDING_LIMITS.title_template);
  assert.doesNotMatch(normalizeBranding({ site_name: 'A\u0000B\nC' }).site_name, /[\u0000-\u001f]/);
});

check('the invoice note keeps line breaks, is bounded, and can be cleared', () => {
  assert.equal(BRANDING_LIMITS.invoice_note, 500);
  assert.equal(normalizeBranding(null).invoice_note, DEFAULT_BRANDING.invoice_note,
    'an older bundle without the key keeps the built-in note');

  const kept = normalizeBranding({ invoice_note: '  Baris satu.\r\n\r\n\r\n  Baris dua.  ' });
  assert.equal(kept.invoice_note, 'Baris satu.\n\nBaris dua.', 'CRLF becomes LF and blank runs collapse');

  assert.equal(normalizeBranding({ invoice_note: '' }).invoice_note, '', 'blank hides the note');
  assert.equal(normalizeBranding({ invoice_note: '   \n  ' }).invoice_note, '', 'whitespace hides the note');

  const long = normalizeBranding({ invoice_note: 'x'.repeat(900) }).invoice_note;
  assert.equal(long.length, BRANDING_LIMITS.invoice_note);
  assert.doesNotMatch(normalizeBranding({ invoice_note: 'A\u0000B' }).invoice_note, /[\u0000-\u0008]/);
});

check('sanitizeFaClass accepts one icon and rejects junk', () => {
  assert.equal(sanitizeFaClass('fa-solid fa-plane-departure'), 'fa-solid fa-plane-departure');
  assert.equal(sanitizeFaClass('fa-brands fa-whatsapp'), 'fa-brands fa-whatsapp');
  assert.equal(sanitizeFaClass('fa-plane'), 'fa-solid fa-plane');
  assert.equal(sanitizeFaClass('fa-solid fa-a fa-b'), '', 'two icons are rejected');
  assert.equal(sanitizeFaClass('fa-solid" onclick="alert(1)'), '');
  assert.equal(sanitizeFaClass('fa-'), '');
  assert.equal(sanitizeFaClass(''), '');
});

check('normalizeTheme keeps known presets and falls back on unknown', () => {
  assert.equal(normalizeTheme('terracotta'), 'terracotta');
  assert.equal(normalizeTheme('nope'), DEFAULT_THEME);
  assert.equal(normalizeTheme(''), DEFAULT_THEME);
  for (const [key, preset] of Object.entries(THEMES)) {
    for (const stop of ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900']) {
      assert.match(preset.colors[stop], /^#[0-9a-f]{6}$/i, `${key}-${stop} is a hex colour`);
      assert.equal(hexToRgbTriplet(preset.colors[stop]).split(' ').length, 3);
    }
  }
});

check('the palette offers eight distinct presets and keeps amber readable', () => {
  const keys = Object.keys(THEMES);
  assert.equal(keys.length, 8, 'eight presets fill the 2x4 swatch grid');
  ['teal', 'terracotta', 'navy', 'berry', 'indigo', 'charcoal', 'crimson', 'forest'].forEach((key) => {
    assert.ok(keys.includes(key), `${key} is offered`);
  });
  assert.ok(!keys.includes('amber'), 'amber was dropped: too close to terracotta');
  assert.equal(normalizeTheme('amber'), THEME_ALIASES.amber, 'an old amber record keeps a warm palette');
  assert.equal(THEME_ALIASES.amber, 'terracotta');

  const shades = keys.map((key) => THEMES[key].colors['600']);
  assert.equal(new Set(shades).size, keys.length, 'no two presets share a primary colour');
  for (const key of keys) {
    assert.ok(THEMES[key].label, `${key} has a swatch label`);
    assert.ok(THEMES[key].hint, `${key} explains when to pick it`);
  }
});

check('every preset keeps white text readable on the primary stops', () => {
  const luminance = (hex) => {
    const raw = hex.replace('#', '');
    const channel = (index) => {
      const c = parseInt(raw.slice(index, index + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
  };
  const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  for (const [key, preset] of Object.entries(THEMES)) {
    for (const stop of ['500', '600', '700']) {
      assert.ok(
        contrast(preset.colors[stop], '#ffffff') >= 4.5,
        `${key}-${stop} must hold white text at AA (buttons and the banner gradient)`,
      );
    }
  }
});

check('title template handles {site}/{city} and a missing city', () => {
  assert.equal(buildBrandTitle({ site_name: 'Toko Saya', title_template: 'Jastip {city} — {site}' }, 'Bandung'), 'Jastip Bandung — Toko Saya');
  assert.equal(buildBrandTitle({ site_name: 'Toko Saya', title_template: 'Jastip {city} — {site}' }, ''), 'Toko Saya — Titip Beli dari Lokasi Tujuan');
  assert.equal(buildBrandTitle({ site_name: 'Toko Saya', title_template: '{site} | Titip Beli' }, 'Bandung'), 'Toko Saya | Titip Beli');
  assert.equal(buildBrandTitle({}, 'Bandung'), 'Jastip Bandung — Jastip Lokal Indonesia');
});

check('favicon prefers the logo and falls back to a letter mark', () => {
  assert.equal(faviconHref({ logo_url: 'https://cdn.test/logo.png' }), 'https://cdn.test/logo.png');
  const generated = faviconHref({ site_name: 'Toko Aneka', theme: 'navy' });
  assert.match(generated, /^data:image\/svg\+xml,/);
  assert.match(decodeURIComponent(generated), />T</, 'the letter mark uses the site initial');
  assert.doesNotMatch(faviconHref({ logo_url: 'javascript:alert(1)' }), /^javascript:/);
});

check('buyer pages theme through CSS variables with a pre-paint restore', () => {
  for (const [name, src] of [['index.html', html], ['cek.html', read('cek.html')]]) {
    assert.match(src, /--brand-600:\s*\d+\s+\d+\s+\d+/, `${name}: brand variables have defaults`);
    assert.match(src, /rgb\(var\(--brand-600\) \/ <alpha-value>\)/, `${name}: Tailwind maps brand to the variables`);
    assert.match(src, /jastip\.theme\.v1/, `${name}: the pre-paint script restores the cached theme`);
    assert.match(src, /id="brand-name"/, `${name}: header brand hook`);
    assert.match(src, /id="footer-brand"/, `${name}: footer brand hook`);
  }
  assert.match(html, /id="banner-icon"/);
  assert.match(html, /id="banner-label"/);
});

check('the admin panel stays on its functional palette', () => {
  const adminDoc = new JSDOM(adminHtml).window.document;
  ['tab-tampilan', 'panel-tampilan', 'branding-form', 'brand-theme', 'tpl-branding-note'].forEach((id) => {
    assert.ok(adminDoc.getElementById(id), `#${id} is missing from admin.html`);
  });
  assert.doesNotMatch(adminHtml, /rgb\(var\(--brand-/, 'the admin palette is deliberately not themed');
});

check('the footer tagline lives in the Tampilan footer group', () => {
  const adminDoc = new JSDOM(adminHtml).window.document;
  const tagline = adminDoc.getElementById('brand-tagline');
  assert.equal(tagline.tagName, 'INPUT');
  assert.equal(tagline.getAttribute('name'), 'footer_tagline');
  assert.equal(tagline.getAttribute('maxlength'), '200');

  const group = tagline.closest('fieldset');
  assert.ok(group.contains(adminDoc.getElementById('brand-footer-brand')), 'shares the group with the footer brand');
  assert.ok(group.contains(adminDoc.getElementById('brand-invoice-note')), 'and with the invoice note');
  assert.match(group.querySelector('legend')?.textContent ?? '', /footer/i);

  const settingsForm = adminDoc.getElementById('settings-form');
  assert.equal(settingsForm.querySelector('[name="footer_tagline"]'), null, 'Setting keeps only operational fields');
  assert.ok(settingsForm.querySelector('#setting-wa'), 'WhatsApp admin stays on Setting');
  assert.ok(settingsForm.querySelector('#setting-terms'), 'terms stay on Setting');

  const previewRow = adminDoc.querySelector('[data-brand-preview-tagline-row]');
  assert.ok(previewRow, 'the preview shows the tagline');
  assert.ok(previewRow.classList.contains('hidden'), 'hidden until there is text');
  assert.ok(adminDoc.querySelector('[data-brand-preview-tagline]'), 'the line has its own slot');

  assert.match(adminSrc, /if \(els\.brandTagline\) els\.brandTagline\.value = String\(trip\?\.footer_tagline \?\? ''\)/, 'filled from the column');
  assert.match(adminSrc, /renderBrandingPreview\(\{ \.\.\.b, tagline: trip\?\.footer_tagline \}\)/, 'the preview receives it beside the bundle');
  assert.match(adminSrc, /tagline: els\.brandTagline\?\.value \?\? ''/, 'typing repaints the preview');
  assert.match(adminSrc, /const tagline = String\(value\?\.tagline \?\? ''\)\.trim\(\)/, 'trimmed the way renderFooterTagline() trims');
  assert.match(adminSrc, /taglineRow\.classList\.toggle\('hidden', !tagline\)/, 'blank hides the line');
});

check('the preview paints the tagline and hides a blank one', () => {
  const doc = new JSDOM(`<div>
    <span data-brand-preview-mark></span><i data-brand-preview-icon></i>
    <span data-brand-preview-name></span><span data-brand-preview-subtitle></span>
    <div data-brand-preview-banner><i data-brand-preview-banner-icon></i><span data-brand-preview-banner-label></span></div>
    <span data-brand-preview-footer></span>
    <p data-brand-preview-tagline-row class="hidden"><span data-brand-preview-tagline></span></p>
    <p data-brand-preview-note-row class="hidden"><span data-brand-preview-note></span></p>
  </div>`).window.document;
  const ctx = vm.createContext({
    console,
    document: doc,
    window: { location: { href: 'https://example.test/' } },
  });
  const previewSrc = blockAt(adminSrc, 'const renderBrandingPreview = (value) => {');
  assert.ok(previewSrc, 'renderBrandingPreview() is where the tests expect it');
  vm.runInContext(`${configSrc}\n${previewSrc}\n;globalThis.__preview = renderBrandingPreview;`, ctx);
  const preview = ctx.__preview;

  const row = doc.querySelector('[data-brand-preview-tagline-row]');
  const line = doc.querySelector('[data-brand-preview-tagline]');

  preview({ site_name: 'Toko', tagline: '  Titip dari Bandung  ' });
  assert.equal(row.classList.contains('hidden'), false, 'visible once there is text');
  assert.equal(line.textContent, 'Titip dari Bandung', 'trimmed like renderFooterTagline()');

  for (const blank of [undefined, null, '', '   ', '\n\t ']) {
    preview({ site_name: 'Toko', tagline: blank });
    assert.equal(row.classList.contains('hidden'), true, `"${blank}" hides the row`);
    assert.equal(line.textContent, '', 'and leaves nothing behind');
  }

  preview({ site_name: 'Toko', tagline: '<img src=x onerror=alert(1)>' });
  assert.equal(line.querySelector('img'), null, 'markup must not become elements');
  assert.equal(line.textContent, '<img src=x onerror=alert(1)>');
});

check('the Tampilan tab groups identity, icons, banner, footer/invoice and colours', () => {
  const adminDoc = new JSDOM(adminHtml).window.document;
  ['brand-invoice-note', 'brand-banner-icon-picks', 'brand-theme', 'brand-theme-reset',
   'brand-footer-brand', 'brand-banner-icon'].forEach((id) => {
    assert.ok(adminDoc.getElementById(id), `#${id} is missing from admin.html`);
  });

  const note = adminDoc.getElementById('brand-invoice-note');
  assert.equal(note.tagName, 'TEXTAREA');
  assert.equal(note.getAttribute('maxlength'), '500');
  assert.match(note.getAttribute('placeholder') || '', /unboxing/i);

  // The invoice note sits in the same group as the footer brand.
  const group = note.closest('fieldset');
  assert.ok(group?.contains(adminDoc.getElementById('brand-footer-brand')), 'footer brand and invoice note share a group');
  assert.match(group.querySelector('legend')?.textContent ?? '', /footer/i);

  const picks = adminDoc.getElementById('brand-banner-icon-picks');
  const icons = [...picks.querySelectorAll('[data-banner-icon]')].map((button) => button.dataset.bannerIcon);
  ['fa-solid fa-plane-departure', 'fa-solid fa-train', 'fa-solid fa-car-side', 'fa-solid fa-ship',
   'fa-solid fa-bag-shopping', 'fa-solid fa-ticket', 'fa-solid fa-gift'].forEach((icon) => {
    assert.ok(icons.includes(icon), `quick-pick ${icon} is offered`);
  });
  picks.querySelectorAll('button').forEach((button) => {
    assert.equal(button.getAttribute('type'), 'button', 'a quick-pick never submits the form');
    assert.ok(button.getAttribute('aria-label'), 'each quick-pick is labelled for screen readers');
    assert.equal(sanitizeFaClass(button.dataset.bannerIcon), button.dataset.bannerIcon);
  });

  const bannerGroup = adminDoc.getElementById('brand-banner-icon').closest('fieldset');
  const browseLink = bannerGroup.querySelector('a[href*="fontawesome.com/search"]');
  assert.ok(browseLink, 'the helper links to the icon browser');
  assert.equal(browseLink.getAttribute('target'), '_blank');
  assert.match(browseLink.getAttribute('rel') || '', /noopener/);
  assert.match(bannerGroup.textContent, /fa-solid fa-plane-departure/, 'the helper names the default icon');

  assert.equal(adminDoc.getElementById('brand-theme').tagName, 'DIV', 'the palette is a swatch grid, not a select');
  assert.match(adminHtml, /id="brand-theme"[^>]*grid-cols-2[^>]*sm:grid-cols-4/, 'the grid is 2x4, symmetrical at both breakpoints');
  assert.match(adminSrc, /peer-checked:border-slate-900/, 'the chosen swatch is marked');
  assert.match(adminSrc, /input\.name = 'theme'/, 'each swatch is a radio input');
  assert.doesNotMatch(adminSrc, /brandTheme\.value/, 'nothing reads the old select value');
});

check('storefront and lookup consume the branding bundle', () => {
  assert.match(appSrc, /admin_timezone, branding'/, 'the storefront asks for the branding column');
  assert.match(appSrc, /applyBranding\(trip\?\.branding/);
  assert.match(appSrc, /buildBrandTitle\(trip\?\.branding, city\)/);
  const cekSrc = read('js/cek.js');
  assert.match(cekSrc, /fetchBranding/);
  assert.match(cekSrc, /applyBranding\(branding/);
  assert.match(adminSrc, /const saveBranding = async/);
  assert.match(adminSrc, /branding: normalizeBranding\(branding\)/, 'only bundle fields reach normalizeBranding()');
  assert.match(adminSrc, /supportsBranding/);
});

check('0.30.0 adds branding as an idempotent jsonb column', () => {
  assert.match(migration030, /add column if not exists branding jsonb/);
  assert.match(migration030, /drop constraint if exists trip_settings_branding_chk/);
  assert.doesNotMatch(migration030, /drop table/i);
  assert.match(schemaSrc, /branding\s+jsonb\s+not null default '\{\}'::jsonb/);
});

/* ==========================================================================
 * Demo seed and reset (dev-only)
 * ==========================================================================*/
section('demo seed and reset');

check('the demo seed covers every status, scheme, courier and feature', () => {
  for (const status of ['PENDING_DP', 'DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED', 'CANCELLED']) {
    assert.match(seedSql, new RegExp(`'${status}'`), `seed has a ${status} order`);
  }
  assert.match(seedSql, /'FULL'/, 'seed has a FULL order');
  assert.match(seedSql, /'DP'/, 'seed has a DP order');
  assert.match(seedSql, /Tanpa kurir \(Ambil sendiri\)/, 'manual pickup is seeded');
  assert.match(seedSql, /Tanpa kurir \(Diantar langsung\)/, 'manual delivery is seeded');
  for (const feature of [
    'settled_at', 'archived_at', 'order_edits', 'order_fees',
    'order_fee_receipts', 'order_purchase_receipts', 'terms_accepted_at', 'tracking_url',
  ]) {
    assert.match(seedSql, new RegExp(feature), `seed exercises ${feature}`);
  }
});

check('the demo seed is idempotent and leaves the auth roster alone', () => {
  assert.match(seedSql, /^begin;/m);
  assert.match(seedSql, /^commit;/m);
  assert.match(seedSql, /delete from public\.orders\s+where id in/, 'only the demo orders are replaced');
  assert.match(seedSql, /on conflict \(id\) do update/, 'trips/products/settings upsert');
  assert.match(seedSql, /on conflict \(user_id\) do nothing/, 'the admin row is ensured, not duplicated');
  assert.doesNotMatch(seedSql, /insert into auth\.users/i, 'the seed never creates auth users');
  assert.doesNotMatch(seedSql, /delete from public\.admins/i, 'the seed never deletes admins');
  assert.doesNotMatch(seedSql, /update public\.admins/i, 'the seed never rewrites admins');
});

check('the reset SQL clears app data but not accounts', () => {
  assert.doesNotMatch(resetSql, /delete from auth\.users/i);
  assert.doesNotMatch(resetSql, /delete from public\.admins/i);
  assert.doesNotMatch(resetSql, /truncate/i);
  assert.match(resetSql, /delete from public\.lookup_attempts/, 'rate-limit rows are ephemeral demo data');
  assert.doesNotMatch(resetSql, /delete from public\.lookup_rate_config/,
    'the hash seed and tuned limits survive a reset');
  const at = (table) => resetSql.indexOf(`delete from public.${table}`);
  assert.ok(at('orders') >= 0 && at('orders') < at('products'), 'orders go before products');
  assert.ok(at('products') < at('trips'), 'products go before trips');
  assert.ok(at('trips') < at('trip_settings'), 'trips go before trip_settings');
  assert.ok(at('trip_settings') < at('couriers'), 'trip_settings goes before couriers');
  assert.match(resetSql, /update public\.trip_settings set default_payment_channel = null/,
    'the default channel reference is cleared before the delete');
  assert.ok(at('payment_channels') >= 0, 'the channel roster is cleared too');
});

/* ==========================================================================
 * Admin Ringkasan dashboard (0.35.0)
 * ==========================================================================*/

check('Ringkasan is the first admin tab, with an empty note and the migration template', () => {
  const adminDoc = new JSDOM(adminHtml).window.document;
  const firstTab = adminDoc.querySelector('[role="tab"][data-tab]');
  assert.equal(firstTab?.dataset.tab, 'ringkasan', 'Ringkasan is the first tab');
  assert.equal(firstTab.getAttribute('aria-controls'), 'panel-ringkasan');
  assert.ok(adminDoc.getElementById('panel-ringkasan'), 'the Ringkasan panel exists');
  assert.ok(adminDoc.getElementById('dash-body') && adminDoc.getElementById('dash-kpis'));
  assert.match(adminHtml, /<p id="dashboard-note"[^>]*><\/p>/, 'no warning in the static markup');
  assert.match(adminHtml, /<template id="tpl-dashboard-note">/);
  assert.match(adminHtml, /0\.35\.0-admin-dashboard\.sql/);
  assert.match(adminHtml, /Menunggu pembayaran/, 'the bucket also holds FULL orders');
  assert.match(adminHtml, /Pembayaran lewat batas/);
  assert.match(adminSrc, /dashboardSupported === false \? 'pesanan' : 'ringkasan'/,
    'a pre-0.35 project lands on Pesanan');
  assert.match(adminSrc, /rpc\('admin_dashboard', \{ p_trip_id: tripId \|\| null \}\)/);
  assert.match(adminSrc, /const fetchDashboard[\s\S]{0,500}PGRST202[\s\S]{0,120}42883/,
    'a missing RPC maps to supported:false, not an error');
});

check('admin_dashboard is read-only, admin-only and identical in schema.sql and the migration', () => {
  const dashboardFn = sqlBlock(sql, 'create or replace function public.admin_dashboard');
  assert.ok(dashboardFn, 'missing public.admin_dashboard() in schema.sql');
  assert.match(dashboardFn, /language plpgsql\s+stable\s+security definer\s+set search_path = ''/,
    'a read-only definer aggregate');
  assert.match(dashboardFn, /perform public\.assert_admin\(\)/, 'admins only');
  assert.doesNotMatch(dashboardFn, /\b(insert|update|delete)\b/i, 'the dashboard never writes');
  assert.match(dashboardFn, /awaiting_dp_amount[\s\S]*balance_due_amount/, 'the two money buckets are separate');
  assert.match(dashboardFn, /'overdue_count'[\s\S]*'overdue'/, 'DP aging is reported');
  assert.match(dashboardFn, /'out_of_stock'[\s\S]*'low_stock'/, 'stock is reported');

  const migration = migration037;
  assert.equal(
    sqlBlock(migration, 'create or replace function public.admin_dashboard'),
    dashboardFn,
    'the migration drifted from schema.sql',
  );
  assert.match(migration, /revoke all on function public\.admin_dashboard\(uuid\)\s+from public, anon, authenticated, service_role;/);
  assert.match(migration, /grant execute on function public\.admin_dashboard\(uuid\) to authenticated;/);
});

check('the Ringkasan renderer paints KPIs, all seven statuses and every recovery state', () => {
  const dom = new JSDOM(adminHtml);
  const document = dom.window.document;
  const uiBody = blockAt(adminSrc, 'const AdminUI = (() => {');
  assert.ok(uiBody, 'AdminUI is where the tests expect it');
  const ctx = vm.createContext({
    console,
    document,
    window: dom.window,
    AdminApi: { supportsTripScaling: () => true, tripScalingMissing: () => false },
    AdminStore: { get: () => ({}) },
  });
  vm.runInContext(
    `${configSrc}\nconst ORDER_STATUS_ORDER = Object.freeze([...ORDER_STATUS_FLOW, 'CANCELLED']);\n${uiBody})();\nglobalThis.__ui = AdminUI;`,
    ctx,
  );
  const ui = ctx.__ui;
  ui.cacheElements();

  const data = {
    generated_at: '2026-12-25T10:00:00Z',
    timezone: 'Asia/Makassar',
    expiry_minutes: 120,
    money: {
      awaiting_dp_count: 3,
      awaiting_dp_amount: 150000,
      balance_due_count: 2,
      balance_due_amount: 90000,
      outstanding_total: 240000,
    },
    status_counts: {
      PENDING_DP: 3, DP_PAID: 2, PURCHASED: 1, DISIAPKAN: 0,
      SHIPPED: 0, COMPLETED: 4, CANCELLED: 1,
    },
    dp_aging: {
      overdue_count: 1,
      overdue_amount: 50000,
      oldest_at: '2026-12-25T05:00:00Z',
      overdue: [{
        order_code: 'JL261225-AAAAAA',
        created_at: '2026-12-25T05:00:00Z',
        age_minutes: 300,
        dp_amount: 50000,
      }],
    },
    stock: {
      threshold: 3,
      out_of_stock_count: 1,
      low_stock_count: 1,
      out_of_stock: [{ id: 'p1', name: 'Keripik', category: 'Kuliner', quota_available: 0, quota_per_trip: 50 }],
      low_stock: [{ id: 'p2', name: 'Brownies', category: 'Kuliner', quota_available: 2, quota_per_trip: 30 }],
    },
    recent_events: [{
      order_code: 'JL261225-BBBBBB',
      trip_city: 'Bali',
      from_status: null,
      to_status: 'PENDING_DP',
      actor: null,
      created_at: '2026-12-25T09:00:00Z',
    }],
  };

  ui.renderDashboard(data, { supported: true, scope: 'ALL' });
  assert.equal(document.getElementById('dash-kpi-dp').textContent, '3');
  assert.match(document.getElementById('dash-kpi-dp-amount').textContent, /Rp/);
  assert.equal(document.getElementById('dash-kpi-due').textContent, '2');
  assert.equal(document.getElementById('dash-kpi-overdue').textContent, '1');
  assert.equal(document.getElementById('dash-kpi-stock').textContent, '2');
  assert.match(document.getElementById('dash-updated').textContent, /Diperbarui/);
  assert.equal(document.querySelectorAll('#dash-status-list li').length, 7);
  assert.match(document.getElementById('dash-status-list').textContent, /Menunggu DP/);
  assert.equal(document.querySelectorAll('#dash-aging-list li').length, 1);
  assert.match(document.getElementById('dash-aging-list').textContent, /JL261225-AAAAAA/);
  assert.match(document.getElementById('dash-aging-list').textContent, /5 jam/);
  assert.match(document.getElementById('dash-aging-list').textContent, /Nilai/);
  assert.equal(document.getElementById('dash-aging-empty').classList.contains('hidden'), true);
  assert.match(document.getElementById('dash-stock-list').textContent, /Keripik/);
  assert.match(document.getElementById('dash-stock-list').textContent, /Habis/);
  assert.match(document.getElementById('dash-stock-list').textContent, /sisa 2\/30/);
  assert.match(document.getElementById('dash-events-list').textContent, /Baru → Menunggu DP/);
  assert.match(document.getElementById('dash-events-list').textContent, /Sistem/);
  assert.equal(document.getElementById('dash-events-empty').classList.contains('hidden'), true);
  assert.equal(document.getElementById('dash-body').classList.contains('hidden'), false);
  assert.equal(document.getElementById('dashboard-note').textContent, '');
  assert.equal(document.getElementById('dash-scope').value, 'ALL');

  ui.renderDashboard(null, { supported: false, scope: 'ACTIVE' });
  assert.match(document.getElementById('dashboard-note').textContent, /0\.35\.0-admin-dashboard\.sql/);
  assert.equal(document.getElementById('dash-body').classList.contains('hidden'), true);
  assert.equal(document.getElementById('dash-updated').textContent, '');
  assert.equal(document.getElementById('dash-scope').value, 'ACTIVE');

  ui.renderDashboard({
    ...data,
    dp_aging: { overdue_count: 0, overdue_amount: 0, oldest_at: null, overdue: [] },
    stock: {
      ...data.stock,
      out_of_stock_count: 0,
      low_stock_count: 0,
      out_of_stock: [],
      low_stock: [],
    },
    recent_events: [],
  }, { supported: true, scope: 'ALL' });
  assert.equal(document.getElementById('dash-aging-empty').classList.contains('hidden'), false);
  assert.equal(document.getElementById('dash-stock-empty').classList.contains('hidden'), false);
  assert.equal(document.getElementById('dash-events-empty').classList.contains('hidden'), false);
});

/* ==========================================================================
 * Lookup rate limiting (0.36.0)
 * ==========================================================================*/

check('the lookup rate panel is accessible and the client reads both detail shapes', () => {
  const doc = new JSDOM(cekHtml).window.document;
  const panel = doc.getElementById('lookup-rate');
  assert.ok(panel, 'the rate panel exists');
  assert.equal(panel.getAttribute('role'), 'status');
  assert.equal(panel.getAttribute('aria-live'), 'polite');
  assert.ok(panel.classList.contains('hidden'), 'starts hidden');
  assert.equal(doc.getElementById('lookup-rate-count')?.getAttribute('aria-hidden'), 'true',
    'the per-second countdown is not announced');
  assert.ok(doc.getElementById('lookup-rate-sr')?.classList.contains('sr-only'),
    'the live region gets a complete sentence');
  assert.match(doc.getElementById('lookup-rate-sr')?.textContent ?? '', /beberapa saat lagi/);

  assert.match(cekSrc, /const rateLimitFrom = /);
  assert.match(cekSrc, /error\?\.details \?\? error\?\.detail/, 'PostgREST and raw PostgreSQL shapes');
  assert.match(cekSrc, /hint !== 'RATE_LIMITED'/);
  assert.match(cekSrc, /code !== 'PT429'/);
  assert.match(cekSrc, /LookupUI\.isRateLimited\(\)/, 'submit short-circuits while limited');
  assert.doesNotMatch(cekSrc, /\.innerHTML\s*=/, 'still no innerHTML');

  assert.match(sql, /create table if not exists public\.lookup_attempts/);
  assert.match(sql, /create table if not exists public\.lookup_rate_config/);
  assert.match(migration036, /create table if not exists public\.lookup_attempts/);
  assert.match(migration036, /create table if not exists public\.lookup_rate_config/);
  assert.equal(
    sqlBlock(sql, 'create or replace function public.lookup_rate_guard'),
    sqlBlock(migration036, 'create or replace function public.lookup_rate_guard'),
    'the guard body matches the migration',
  );
  assert.doesNotMatch(sqlBlock(sql, 'create or replace function public.lookup_rate_guard'), /pg_sleep/i,
    'rate limiting never sleeps a connection');
});

const makeLookupHarness = () => {
  const dom = new JSDOM(cekHtml, { url: 'https://example.test/cek.html' });
  const { window } = dom;
  const fakeClient = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
        }),
      }),
    }),
  };
  const ctx = vm.createContext({
    console,
    document: window.document,
    window,
    navigator: window.navigator,
    localStorage: window.localStorage,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    supabase: { createClient: () => fakeClient },
  });
  vm.runInContext(
    `${configSrc}\n${cekSrc}\nglobalThis.__lookup = { LookupApi, LookupUI, LookupApp };`,
    ctx,
  );
  const { LookupApi, LookupUI } = ctx.__lookup;
  LookupApi.fetchFooterTagline = async () => null;
  LookupApi.fetchBranding = async () => null;
  const state = { calls: 0, impl: async () => null };
  LookupApi.lookup = async (...args) => {
    state.calls += 1;
    return state.impl(...args);
  };

  const code = window.document.getElementById('lookup-code');
  const wa = window.document.getElementById('lookup-wa');
  const form = window.document.getElementById('lookup-form');
  const submit = async (phone = '08123456789') => {
    code.value = 'JL261225-AAAAAA';
    wa.value = phone;
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 25));
  };
  return { window, document: window.document, ui: LookupUI, state, submit };
};

await checkAsync('a rate-limited lookup shows the amber countdown and blocks a second RPC', async () => {
  const h = makeLookupHarness();
  h.state.impl = async () => {
    const error = new Error('rate limited');
    error.code = 'PT429';
    error.hint = 'RATE_LIMITED';
    error.details = JSON.stringify({
      scope: 'phone',
      retry_after_seconds: 1,
      window_seconds: 60,
      limit: 2,
    });
    throw error;
  };

  await h.submit();
  const { document, ui, state } = h;
  const panel = document.getElementById('lookup-rate');
  assert.equal(state.calls, 1);
  assert.equal(panel.classList.contains('hidden'), false);
  assert.match(document.getElementById('lookup-rate-text').textContent, /Terlalu banyak/);
  assert.match(document.getElementById('lookup-rate-count').textContent, /^0:0[01]$/);
  assert.equal(document.getElementById('lookup-submit').disabled, true);
  assert.equal(document.getElementById('lookup-code').value, 'JL261225-AAAAAA');
  assert.equal(document.getElementById('lookup-wa').value, '08123456789');

  await h.submit();
  assert.equal(state.calls, 1, 'a second submit while limited does not call the RPC');

  const wa = document.getElementById('lookup-wa');
  wa.value = '08123456780';
  wa.dispatchEvent(new h.window.Event('input', { bubbles: true }));
  assert.equal(ui.isRateLimited(), false, 'editing the phone clears the client timer');
  assert.equal(document.getElementById('lookup-submit').disabled, false);

  ui.showRateLimit(1);
  assert.equal(ui.isRateLimited(), true);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal(ui.isRateLimited(), false);
  assert.match(document.getElementById('lookup-rate-text').textContent, /Silakan coba lagi/);
  assert.equal(document.getElementById('lookup-rate-sr').textContent, '');
  assert.equal(document.getElementById('lookup-submit').disabled, false);
  ui.clearRateLimit();
});

await checkAsync('a normal miss or error keeps the old copy and never shows the rate panel', async () => {
  const h = makeLookupHarness();
  h.state.impl = async () => null;
  await h.submit();
  const { document, ui } = h;
  const rate = document.getElementById('lookup-rate');
  assert.equal(rate.classList.contains('hidden'), true);
  assert.equal(document.getElementById('lookup-error').classList.contains('hidden'), false);
  assert.match(document.getElementById('lookup-error').textContent, /tidak ditemukan/);

  h.state.impl = async () => {
    throw Object.assign(new Error('boom'), { code: '500' });
  };
  await h.submit();
  assert.equal(rate.classList.contains('hidden'), true);
  assert.match(document.getElementById('lookup-error').textContent, /Gagal memeriksa/);

  // Missing detail falls back to a minute, never to an immediate retry loop.
  h.state.impl = async () => {
    throw Object.assign(new Error('rate'), { code: 'PT429', hint: 'RATE_LIMITED' });
  };
  await h.submit();
  assert.equal(rate.classList.contains('hidden'), false);
  assert.match(document.getElementById('lookup-rate-count').textContent, /^(0:5[89]|1:00)$/);
  assert.equal(document.getElementById('lookup-submit').disabled, true);
  ui.clearRateLimit();
});

check('cek.html shows the destination with copy and a QRIS download', () => {
  const cekDoc = new JSDOM(read('cek.html')).window.document;
  ['result-pay', 'result-pay-detail', 'result-pay-qr', 'result-pay-instructions',
    'result-pay-copy', 'result-pay-download'].forEach((id) => {
    assert.ok(cekDoc.getElementById(id), `#${id} is missing from cek.html`);
  });
  const cekSrc = read('js/cek.js');
  assert.match(cekSrc, /renderPaymentChannel\(order\?\.payment_channel\)/, 'the result paints the destination');
  assert.match(cekSrc, /els\.resultPayCopy\?\.addEventListener/, 'the Salin button is wired');
  assert.match(cekSrc, /els\.resultPayDownload\?\.addEventListener/, 'the download button is wired');
  assert.match(cekSrc, /downloadQrImage\(url, button\.dataset\.qrLabel\)/, 'it uses the shared downloader');
  assert.match(cekSrc, /Nomor e-wallet disalin\./);
  assert.doesNotMatch(cekSrc, /\.innerHTML\s*=/, 'the lookup still never assigns innerHTML');
});

await checkAsync('the lookup card swaps its action per channel kind', async () => {
  const h = makeLookupHarness();
  const { document, ui } = h;

  ui.renderPaymentChannel({
    kind: 'BANK', provider: 'BCA', label: 'BCA',
    account_number: '1234567890', account_holder_name: 'Jastip Lokal Bali',
  });
  assert.equal(document.getElementById('result-pay').classList.contains('hidden'), false);
  const copy = document.getElementById('result-pay-copy');
  assert.equal(copy.classList.contains('hidden'), false);
  assert.equal(copy.dataset.copyChannel, 'BCA 1234567890 a.n. Jastip Lokal Bali');
  assert.equal(copy.dataset.copyMessage, 'Detail pembayaran disalin.');
  assert.equal(document.getElementById('result-pay-download').classList.contains('hidden'), true);

  ui.renderPaymentChannel({ kind: 'EWALLET', provider: 'GoPay', label: 'GoPay', account_number: '081200000000' });
  assert.equal(copy.dataset.copyChannel, '081200000000', 'the e-wallet number, not the sentence');
  assert.equal(copy.dataset.copyMessage, 'Nomor e-wallet disalin.');

  const qrUrl = 'https://jnqpvvftuodmtgdtxooq.supabase.co/storage/v1/object/public/payment-assets/qris/a.png';
  ui.renderPaymentChannel({ kind: 'QRIS', label: 'QRIS Toko', qr_image_url: qrUrl });
  const qr = document.getElementById('result-pay-qr');
  assert.equal(qr.classList.contains('hidden'), false, 'the QR image renders on the lookup page');
  assert.equal(qr.getAttribute('src'), qrUrl);
  const download = document.getElementById('result-pay-download');
  assert.equal(download.classList.contains('hidden'), false);
  assert.equal(download.dataset.downloadQr, qrUrl);
  assert.equal(document.getElementById('result-pay-copy').classList.contains('hidden'), true);

  // An order placed before payment channels has no destination to show.
  ui.renderPaymentChannel(null);
  assert.equal(document.getElementById('result-pay').classList.contains('hidden'), true);
});

/* ==========================================================================
 * Summary
 * ==========================================================================*/
if (failures.length > 0) {
  console.log(`\n${passed} passed, ${failures.length} failed:`);
  failures.forEach((name) => console.log(`  - ${name}`));
  process.exitCode = 1;
} else {
  console.log(`\n${passed} checks passed`);
}
