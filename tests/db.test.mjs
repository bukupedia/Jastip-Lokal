// Database-level regression suite for supabase/schema.sql, run in PGlite
// (PostgreSQL in WASM). The web suite (regression.test.mjs) checks the browser
// code; this one runs the real SQL so the money/PII invariants cannot regress
// unnoticed. It uses a throwaway in-memory database, no network and no Supabase.
//
//   npm test            # web + db
//   npm run test:db     # this file only
//
// Each check names a rule that has actually mattered (quota compensation,
// server-side pricing, settlement freeze, lookup PII, RLS). A failure is a
// regression, not a style opinion.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
const dashboardMigration = readFileSync(
  new URL('../supabase/migrations/0.35.0-admin-dashboard.sql', import.meta.url),
  'utf8',
);
const lookupRateMigration = readFileSync(
  new URL('../supabase/migrations/0.36.0-lookup-rate-limit.sql', import.meta.url),
  'utf8',
);
const timezoneMigration = readFileSync(
  new URL('../supabase/migrations/0.37.0-trip-timezone-snapshot.sql', import.meta.url),
  'utf8',
);
const paymentChannelMigration = readFileSync(
  new URL('../supabase/migrations/0.38.0-payment-channels.sql', import.meta.url),
  'utf8',
);
const retireBankMigration = readFileSync(
  new URL('../supabase/migrations/0.39.0-retire-bank-accounts.sql', import.meta.url),
  'utf8',
);
const tokenRenameMigration = readFileSync(
  new URL('../supabase/migrations/0.40.0-message-token-rename.sql', import.meta.url),
  'utf8',
);
const STATUS_KEYS = ['PENDING_DP', 'DP_PAID', 'PURCHASED', 'DISIAPKAN', 'SHIPPED', 'COMPLETED', 'CANCELLED'];
const asObj = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const n = (v) => Number(v);
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();

const ADMIN_ID = '00000000-0000-4000-8000-0000000000a1';
const USER_ID = '00000000-0000-4000-8000-0000000000b1';
const WA = '08123456789';
const WA_DIGITS = '628123456789';
const ADDRESS = 'Jl. Merdeka No. 1, Jakarta Pusat';
const COURIER = 'JNE REG';

let pass = 0;
let fail = 0;
async function test(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log('ok   ' + name);
  } catch (error) {
    fail += 1;
    process.exitCode = 1;
    console.error('FAIL ' + name);
    console.error('     ' + String((error && error.message) || error).split('\n').join('\n     '));
  }
}

const db = new PGlite();

// Supabase gives every project these roles and the auth schema. Reproduce just
// enough for schema.sql: the two API roles and auth.uid() driven by a GUC so we
// can impersonate an admin / non-admin / anon inside one connection.
async function be(role, uid) {
  await db.exec('reset role');
  if (role) await db.exec(`set role ${role}`);
  await db.query("select set_config('test.uid', $1, false)", [uid ?? '']);
}
async function callAs(role, uid, sql, params = []) {
  await be(role, uid);
  try {
    return await db.query(sql, params);
  } finally {
    await be(null, null);
  }
}
async function errorFrom(role, uid, sql, params = []) {
  try {
    await callAs(role, uid, sql, params);
    return null;
  } catch (error) {
    return error;
  }
}
const pg = (sql, params = []) => db.query(sql, params);

await db.exec(`
  create role anon;
  create role authenticated;
  create role service_role;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create or replace function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
`);

// Apply twice up front: the file must be idempotent.
await db.exec(schema);
await db.exec(schema);
await db.exec(timezoneMigration);
await db.exec(timezoneMigration);

// ---- fixtures -------------------------------------------------------------
await db.exec(`
  insert into auth.users (id, email) values
    ('${ADMIN_ID}', 'admin@example.com'),
    ('${USER_ID}',  'user@example.com');
`);
await pg("select public.grant_admin('admin@example.com')");
await db.exec(`
  update public.trip_settings
     set destination_city = 'Bali',
         is_open = true,
         close_date = now() + interval '7 days',
         arrival_estimate = '7 hari',
         admin_timezone = 'Asia/Makassar',
         admin_whatsapp = '628111222333',
         pending_dp_expiry_minutes = 120
   where id = 1;
  insert into public.trips (city, timezone, close_date, is_open, is_active)
  values ('Bali', 'Asia/Makassar', now() + interval '7 days', true, true);
`);

const P1 = (await pg(
  `insert into public.products (name, category, store_location, price, jastip_fee, quota_available, quota_per_trip)
   values ('Keripik', 'Kuliner', 'Bali', 40000, 5000, 50, 50) returning id`,
)).rows[0].id;
const P2 = (await pg(
  `insert into public.products (name, category, store_location, price, jastip_fee, quota_available, quota_per_trip)
   values ('Brownies', 'Kuliner', 'Bali', 50000, 0, 30, 30) returning id`,
)).rows[0].id;

function payload(over = {}) {
  return {
    customer_name: 'Budi Santoso',
    customer_wa: WA,
    shipping_address: ADDRESS,
    courier: COURIER,
    items: [{ product_id: P1, quantity: 1 }],
    ...over,
  };
}
async function submit(over = {}) {
  const r = await callAs('anon', null, 'select public.submit_jastip_order($1::jsonb) as d', [JSON.stringify(payload(over))]);
  return asObj(r.rows[0].d);
}
async function submitErr(over = {}) {
  return errorFrom('anon', null, 'select public.submit_jastip_order($1::jsonb) as d', [JSON.stringify(payload(over))]);
}
async function quota(productId) {
  return n((await pg('select quota_available from public.products where id = $1', [productId])).rows[0].quota_available);
}
async function adminStatus(orderId, status, tracking = null, url = null, allow = null) {
  const r = await callAs('authenticated', ADMIN_ID,
    'select public.admin_set_order_status($1::uuid,$2::text,$3::text,$4::text,$5::boolean) as d',
    [orderId, status, tracking, url, allow]);
  return asObj(r.rows[0].d);
}
async function adminStatusErr(orderId, status, tracking = null, url = null, allow = null) {
  return errorFrom('authenticated', ADMIN_ID,
    'select public.admin_set_order_status($1::uuid,$2::text,$3::text,$4::text,$5::boolean)',
    [orderId, status, tracking, url, allow]);
}
async function adminSettle(orderId) {
  const r = await callAs('authenticated', ADMIN_ID, 'select public.admin_settle_order($1::uuid) as d', [orderId]);
  return asObj(r.rows[0].d);
}
async function adminSettleErr(orderId) {
  return errorFrom('authenticated', ADMIN_ID, 'select public.admin_settle_order($1::uuid)', [orderId]);
}
async function adminFees(orderId, fees) {
  const r = await callAs('authenticated', ADMIN_ID, 'select public.admin_set_order_fees($1::uuid,$2::jsonb) as d',
    [orderId, JSON.stringify(fees)]);
  return asObj(r.rows[0].d);
}
async function adminFeesErr(orderId, fees) {
  return errorFrom('authenticated', ADMIN_ID, 'select public.admin_set_order_fees($1::uuid,$2::jsonb)',
    [orderId, JSON.stringify(fees)]);
}
async function adminFeeReceipt(orderId, feeId, path, mime, size, url, expires) {
  const r = await callAs('authenticated', ADMIN_ID,
    'select public.admin_set_order_fee_receipt($1::uuid,$2::uuid,$3::text,$4::text,$5::integer,$6::text,$7::timestamptz) as d',
    [orderId, feeId, path, mime, size, url, expires]);
  return asObj(r.rows[0].d);
}
async function adminFeeReceiptErr(orderId, feeId, path, mime, size, url, expires) {
  return errorFrom('authenticated', ADMIN_ID,
    'select public.admin_set_order_fee_receipt($1::uuid,$2::uuid,$3::text,$4::text,$5::integer,$6::text,$7::timestamptz)',
    [orderId, feeId, path, mime, size, url, expires]);
}
async function adminClearFee(orderId, feeId) {
  const r = await callAs('authenticated', ADMIN_ID,
    'select public.admin_clear_order_fee_receipt($1::uuid,$2::uuid) as d', [orderId, feeId]);
  return asObj(r.rows[0].d);
}
async function adminPurchase(orderId, path, mime, size, url, expires) {
  const r = await callAs('authenticated', ADMIN_ID,
    'select public.admin_add_order_purchase_receipt($1::uuid,$2::text,$3::text,$4::integer,$5::text,$6::timestamptz) as d',
    [orderId, path, mime, size, url, expires]);
  return asObj(r.rows[0].d);
}
async function lookup(code, wa = WA) {
  const r = await callAs('anon', null, 'select public.lookup_order($1::text,$2::text) as d', [code, wa]);
  return r.rows[0].d == null ? null : asObj(r.rows[0].d);
}
async function lookupError(code, wa = WA) {
  return errorFrom('anon', null, 'select public.lookup_order($1::text,$2::text)', [code, wa]);
}
async function lookupAttemptCount() {
  return (await pg('select count(*)::int c from public.lookup_attempts')).rows[0].c;
}
async function resetLookupRate({ phone = 20, ip = 100, window = 900, retention = 24 } = {}) {
  await pg('delete from public.lookup_attempts');
  await pg(
    `update public.lookup_rate_config
        set phone_limit = $1, ip_limit = $2, window_seconds = $3, retention_hours = $4
      where id = 1`,
    [phone, ip, window, retention],
  );
  await pg("select set_config('request.headers', '', false)");
}
async function adminDashboard(tripId = null) {
  const r = await callAs('authenticated', ADMIN_ID, 'select public.admin_dashboard($1::uuid) as d', [tripId]);
  return asObj(r.rows[0].d);
}
async function adminDashboardErr(role, uid, tripId = null) {
  return errorFrom(role, uid, 'select public.admin_dashboard($1::uuid)', [tripId]);
}

/* ========================================================================== */

await test('schema.sql applies and is re-runnable', async () => {
  const rows = await pg(
    `select count(*)::int as c from information_schema.tables
      where table_schema = 'public'
        and table_name in ('orders','order_items','order_events','order_edits',
                           'order_fees','order_fee_receipts','order_purchase_receipts',
                           'trip_settings','products','trips','admins','payment_channels',
                           'lookup_rate_config','lookup_attempts')`,
  );
  assert.equal(rows.rows[0].c, 14);
});

let O_DP;
await test('submit_jastip_order prices server-side, splits DP, records consent and deducts quota', async () => {
  O_DP = await submit({
    items: [{ product_id: P1, quantity: 2, price: 1, fee: 0 }], // tampered price is ignored
    terms_accepted: true,
    terms_version: 'vtest',
  });
  assert.equal(O_DP.total_amount, 90000);
  assert.equal(O_DP.dp_amount, 45000);
  assert.equal(O_DP.remaining_amount, 45000);
  assert.equal(O_DP.payment_scheme, 'DP');
  assert.equal(O_DP.status, 'PENDING_DP');
  assert.equal(O_DP.terms_accepted, true);
  assert.equal(O_DP.terms_version, 'vtest');
  assert.equal(await quota(P1), 48);

  const row = (await pg('select terms_accepted_at, terms_version, trip_id, trip_city from public.orders where id = $1', [O_DP.order_id])).rows[0];
  assert.ok(row.terms_accepted_at, 'consent timestamp is recorded');
  assert.equal(row.terms_version, 'vtest');
  assert.ok(row.trip_id, 'order is attributed to the active trip');
  assert.equal(row.trip_city, 'Bali');
});

let O_FULL;
await test('a FULL order charges the whole total and keeps the amount invariant', async () => {
  O_FULL = await submit({ items: [{ product_id: P2, quantity: 1 }], payment_scheme: 'FULL' });
  assert.equal(O_FULL.total_amount, 50000);
  assert.equal(O_FULL.dp_amount, 50000);
  assert.equal(O_FULL.remaining_amount, 0);
  assert.equal(O_FULL.payment_scheme, 'FULL');
  assert.equal(await quota(P2), 29);
});

await test('a duplicate product_id in one payload is rejected', async () => {
  const e = await submitErr({ items: [{ product_id: P1, quantity: 1 }, { product_id: P1, quantity: 1 }] });
  assert.equal(e?.code, '22023');
  assert.equal(e?.hint, 'VALIDATION_ERROR');
});

await test('an over-quota quantity is refused and the stock is not touched', async () => {
  const before = await quota(P1);
  const e = await submitErr({ items: [{ product_id: P1, quantity: 999 }] });
  assert.equal(e?.code, 'P0003');
  assert.equal(e?.hint, 'OUT_OF_STOCK');
  assert.equal(await quota(P1), before);
});

await test('a third payment scheme is rejected', async () => {
  const e = await submitErr({ payment_scheme: 'HALF' });
  assert.equal(e?.code, '22023');
  assert.equal(e?.hint, 'VALIDATION_ERROR');
});

await test('a closed PO or a past close_date refuses the order', async () => {
  await pg('update public.trip_settings set is_open = false where id = 1');
  const closed = await submitErr({});
  assert.equal(closed?.code, 'P0004');
  assert.equal(closed?.hint, 'TRIP_CLOSED');

  await pg("update public.trip_settings set is_open = true, close_date = now() - interval '1 hour' where id = 1");
  const expired = await submitErr({});
  assert.equal(expired?.code, 'P0004');
  assert.equal(expired?.hint, 'TRIP_CLOSED');

  await pg("update public.trip_settings set close_date = now() + interval '7 days' where id = 1");
});

await test('RLS: anon reads the catalogue but no order/PII table or internal RPC', async () => {
  const anonOrders = await errorFrom('anon', null, 'select count(*) from public.orders');
  assert.equal(anonOrders?.code, '42501');
  const anonAdmins = await errorFrom('anon', null, 'select * from public.admins');
  assert.equal(anonAdmins?.code, '42501');
  const anonWrite = await errorFrom('anon', null, "insert into public.orders (order_code) values ('X')");
  assert.equal(anonWrite?.code, '42501');
  const anonApply = await errorFrom('anon', null,
    "select public.apply_order_status($1::uuid,'CANCELLED',$2::uuid)",
    ['00000000-0000-4000-8000-000000000000', null]);
  assert.equal(anonApply?.code, '42501');
  const anonIsAdmin = await errorFrom('anon', null, 'select public.is_admin()');
  assert.equal(anonIsAdmin?.code, '42501');

  const catalog = await callAs('anon', null, 'select count(*)::int c from public.products');
  assert.ok(catalog.rows[0].c >= 2, 'anon can read products');
  const settings = await callAs('anon', null, 'select count(*)::int c from public.trip_settings');
  assert.equal(settings.rows[0].c, 1, 'anon can read the settings singleton');
});

await test('RLS: a signed-in non-admin sees no orders and cannot move one', async () => {
  const orders = await callAs('authenticated', USER_ID, 'select count(*)::int c from public.orders');
  assert.equal(orders.rows[0].c, 0);
  const isAdmin = await callAs('authenticated', USER_ID, 'select public.is_admin() v');
  assert.equal(isAdmin.rows[0].v, false);
  const move = await adminStatusErrAs(USER_ID, O_DP.order_id, 'DP_PAID');
  assert.equal(move?.code, '42501');
});

await test('RLS: the listed admin sees orders and is_admin() is true', async () => {
  const isAdmin = await callAs('authenticated', ADMIN_ID, 'select public.is_admin() v');
  assert.equal(isAdmin.rows[0].v, true);
  const orders = await callAs('authenticated', ADMIN_ID, 'select count(*)::int c from public.orders');
  assert.ok(orders.rows[0].c >= 2);
});

await test('status moves are forward-only and write an order_events row', async () => {
  const moved = await adminStatus(O_DP.order_id, 'DP_PAID');
  assert.equal(moved.changed, true);
  assert.equal(moved.status, 'DP_PAID');
  assert.equal(moved.previous, 'PENDING_DP');

  const events = await pg("select count(*)::int c from public.order_events where order_id = $1 and to_status = 'DP_PAID'", [O_DP.order_id]);
  assert.equal(events.rows[0].c, 1);

  const backwards = await adminStatusErr(O_DP.order_id, 'PENDING_DP');
  assert.equal(backwards?.code, '22023');
  assert.equal(backwards?.hint, 'INVALID_TRANSITION');
});

await test('Dikirim needs a tracking number or link', async () => {
  const e = await adminStatusErr(O_DP.order_id, 'SHIPPED');
  assert.equal(e?.code, '22023');
  assert.equal(e?.hint, 'VALIDATION_ERROR');
});

await test('an unpaid DP order cannot ship unless the operator overrides, and the override is audited', async () => {
  const O_OVER = await submit({ items: [{ product_id: P1, quantity: 1 }] });
  await adminStatus(O_OVER.order_id, 'DP_PAID');

  const blocked = await adminStatusErr(O_OVER.order_id, 'SHIPPED', 'JX1', 'https://track.example.com/JX1', false);
  assert.equal(blocked?.code, 'P0006');
  assert.equal(blocked?.hint, 'BALANCE_OUTSTANDING');

  const allowed = await adminStatus(O_OVER.order_id, 'SHIPPED', 'JX1', 'https://track.example.com/JX1', true);
  assert.equal(allowed.changed, true);

  const audit = await pg("select count(*)::int c from public.order_edits where order_id = $1 and kind = 'UNPAID_SHIP'", [O_OVER.order_id]);
  assert.equal(audit.rows[0].c, 1);
});

await test('cancelling returns stock, refuses to re-open as PENDING_DP, and re-reserves on reactivation', async () => {
  const before = await quota(P1);
  const O_CANCEL = await submit({ items: [{ product_id: P1, quantity: 1 }] });
  assert.equal(await quota(P1), before - 1);

  const cancelled = await adminStatus(O_CANCEL.order_id, 'CANCELLED');
  assert.equal(cancelled.changed, true);
  assert.equal(await quota(P1), before, 'cancelling returns the unit');

  const settleCancelled = await adminSettleErr(O_CANCEL.order_id);
  assert.equal(settleCancelled?.code, '22023');
  assert.equal(settleCancelled?.hint, 'ORDER_FINAL');

  const back = await adminStatusErr(O_CANCEL.order_id, 'PENDING_DP');
  assert.equal(back?.code, '22023');
  assert.equal(back?.hint, 'INVALID_TRANSITION');

  await pg('update public.products set quota_available = 0 where id = $1', [P1]);
  const noStock = await adminStatusErr(O_CANCEL.order_id, 'DP_PAID');
  assert.equal(noStock?.code, 'P0003');
  assert.equal(noStock?.hint, 'OUT_OF_STOCK');

  await pg('update public.products set quota_available = $2 where id = $1', [P1, before]);
  const reactivated = await adminStatus(O_CANCEL.order_id, 'DP_PAID');
  assert.equal(reactivated.changed, true);
  assert.equal(await quota(P1), before - 1, 'reactivation reserves the unit again');
});

let O_SETTLE;
let feeId;
let feePath;
let feeUrl;
let purchasePath;
let purchaseUrl;
await test('settlement is refused before the first payment, frozen after, and idempotent', async () => {
  O_SETTLE = await submit({ items: [{ product_id: P2, quantity: 1 }] });

  const early = await adminSettleErr(O_SETTLE.order_id);
  assert.equal(early?.code, '22023');
  assert.equal(early?.hint, 'PAYMENT_PENDING');

  await adminStatus(O_SETTLE.order_id, 'DP_PAID');

  const fees1 = await adminFees(O_SETTLE.order_id, [{ label: 'Parkir', amount: 5000 }]);
  assert.equal(fees1.total_amount, 55000);
  assert.equal(fees1.dp_amount, 25000, 'the collected deposit is frozen');
  assert.equal(fees1.remaining_amount, 30000);
  feeId = fees1.fees[0].id;

  const totals = (await pg('select items_total, fees_total, total from public.order_totals($1::uuid)', [O_SETTLE.order_id])).rows[0];
  assert.equal(n(totals.items_total), 50000);
  assert.equal(n(totals.fees_total), 5000);
  assert.equal(n(totals.total), 55000);

  const replaced = await adminFees(O_SETTLE.order_id, [{ id: feeId, label: 'Parkir', amount: 6000 }]);
  assert.equal(replaced.fees[0].id, feeId, 'editing a fee keeps its id');
  assert.equal(replaced.total_amount, 56000);
  assert.equal(replaced.remaining_amount, 31000);

  const cleared = await adminFees(O_SETTLE.order_id, []);
  assert.equal(cleared.total_amount, 50000);
  assert.equal(cleared.remaining_amount, 25000);

  const again = await adminFees(O_SETTLE.order_id, [{ label: 'Parkir', amount: 5000 }]);
  feeId = again.fees[0].id;

  feePath = `orders/${O_SETTLE.order_id}/${feeId}/proof.png`;
  feeUrl = 'https://example.com/fee.png?token=abc';
  const receipt = await adminFeeReceipt(O_SETTLE.order_id, feeId, feePath, 'image/png', 1234, feeUrl, iso(7 * 86400000));
  assert.equal(receipt.changed, true);

  const badPath = await adminFeeReceiptErr(O_SETTLE.order_id, feeId, 'bad/path.png', 'image/png', 1234, feeUrl, iso(7 * 86400000));
  assert.equal(badPath?.code, '22023');
  const badMime = await adminFeeReceiptErr(O_SETTLE.order_id, feeId, feePath, 'text/plain', 1234, feeUrl, iso(7 * 86400000));
  assert.equal(badMime?.code, '22023');
  const badUrl = await adminFeeReceiptErr(O_SETTLE.order_id, feeId, feePath, 'image/png', 1234, 'http://x/y', iso(7 * 86400000));
  assert.equal(badUrl?.code, '22023');
  const oldUrl = await adminFeeReceiptErr(O_SETTLE.order_id, feeId, feePath, 'image/png', 1234, feeUrl, iso(-86400000));
  assert.equal(oldUrl?.code, '22023');

  const settled = await adminSettle(O_SETTLE.order_id);
  assert.equal(settled.changed, true);
  assert.ok(settled.settled_at);
  assert.equal(settled.settled_by, ADMIN_ID);

  const edits = await pg("select count(*)::int c from public.order_edits where order_id = $1 and kind = 'SETTLEMENT'", [O_SETTLE.order_id]);
  assert.equal(edits.rows[0].c, 1);

  const second = await adminSettle(O_SETTLE.order_id);
  assert.equal(second.changed, false, 'a second settle writes nothing');

  const frozen = await adminFeesErr(O_SETTLE.order_id, [{ id: feeId, label: 'Parkir', amount: 9000 }]);
  assert.equal(frozen?.code, '22023');
  assert.equal(frozen?.hint, 'ORDER_SETTLED');

  const direct = await errorFrom(null, null, 'update public.orders set total_amount = total_amount + 1 where id = $1', [O_SETTLE.order_id]);
  assert.equal(direct?.code, '22023');
  assert.equal(direct?.hint, 'ORDER_SETTLED');
});

await test('receipt tables are admin-read-only; documentation is allowed after settlement but not on a cancelled order', async () => {
  const anonFee = await errorFrom('anon', null, 'select * from public.order_fee_receipts');
  assert.equal(anonFee?.code, '42501');
  const anonPurchase = await errorFrom('anon', null, 'select * from public.order_purchase_receipts');
  assert.equal(anonPurchase?.code, '42501');

  purchasePath = `orders/${O_SETTLE.order_id}/purchases/struk.png`;
  purchaseUrl = 'https://example.com/struk.png?token=xyz';
  const added = await adminPurchase(O_SETTLE.order_id, purchasePath, 'image/png', 2222, purchaseUrl, iso(7 * 86400000));
  assert.equal(added.changed, true);
  assert.equal(n(added.count), 1);

  const O_TMP = await submit({ items: [{ product_id: P1, quantity: 1 }] });
  await adminStatus(O_TMP.order_id, 'CANCELLED');
  const refused = await errorFrom('authenticated', ADMIN_ID,
    'select public.admin_add_order_purchase_receipt($1::uuid,$2::text,$3::text,$4::integer,$5::text,$6::timestamptz)',
    [O_TMP.order_id, `orders/${O_TMP.order_id}/purchases/x.png`, 'image/png', 1000, 'https://example.com/x.png', iso(86400000)]);
  assert.equal(refused?.code, '22023');
  assert.equal(refused?.hint, 'ORDER_CANCELLED');
});

await test('lookup_order returns no customer PII and needs both the code and the phone', async () => {
  const found = await lookup(O_DP.order_code);
  assert.ok(found, 'a correct code + phone finds the order');
  for (const key of ['customer_name', 'shipping_address', 'customer_wa']) {
    assert.ok(!(key in found), `lookup must never expose ${key}`);
  }
  assert.equal(found.order_code, O_DP.order_code);
  assert.equal(found.payment_scheme, 'DP');
  assert.equal(found.settled, false);
  assert.equal(found.remaining_amount, 45000);
  assert.equal(found.items.length, 1);
  assert.equal(found.items[0].name, 'Keripik');
  assert.equal(found.items[0].price, 40000);
  assert.equal(found.items[0].fee, 5000);

  assert.equal(await lookup('JL000000-XXXXXX'), null, 'a wrong code misses');
  assert.equal(await lookup(O_DP.order_code, '089999999999'), null, 'a wrong phone misses');
  const invalid = await errorFrom('anon', null, 'select public.lookup_order($1::text,$2::text)', ['short', WA]);
  assert.equal(invalid?.code, '22023');
});

await test('the settled order exposes settlement, fees and live receipt links only (still no PII)', async () => {
  const view = await lookup(O_SETTLE.order_code);
  assert.ok(view);
  assert.equal(view.settled, true);
  assert.ok(view.settled_at);
  assert.equal(view.fees.length, 1);
  assert.equal(view.fees[0].label, 'Parkir');
  assert.equal(view.fees[0].amount, 5000);
  assert.equal(view.fees[0].receipt.url, feeUrl);
  assert.equal(view.fees[0].receipt.expired, false);
  assert.equal(view.purchase_receipts.length, 1);
  assert.equal(view.purchase_receipts[0].url, purchaseUrl);
  assert.equal(view.purchase_receipts[0].expired, false);
  assert.equal(view.fees_amount, 5000);
  assert.equal(view.items_total, 50000);
  for (const key of ['customer_name', 'shipping_address', 'customer_wa']) {
    assert.ok(!(key in view), `lookup must never expose ${key}`);
  }
});

await test('an expired receipt link is withheld from the buyer', async () => {
  await pg("update public.order_purchase_receipts set signed_url_expires_at = now() - interval '1 hour' where order_id = $1", [O_SETTLE.order_id]);
  const view = await lookup(O_SETTLE.order_code);
  assert.equal(view.purchase_receipts[0].url, null);
  assert.equal(view.purchase_receipts[0].expired, true);
});

await test('clearing a fee receipt returns the storage path and hides the link', async () => {
  const cleared = await adminClearFee(O_SETTLE.order_id, feeId);
  assert.equal(cleared.changed, true);
  assert.equal(cleared.object_path, feePath);

  const view = await lookup(O_SETTLE.order_code);
  assert.equal(view.fees[0].receipt, null);
});

await test('a settled DP order may ship without the unpaid override', async () => {
  const shipped = await adminStatus(O_SETTLE.order_id, 'SHIPPED', 'JX9', 'https://track.example.com/JX9', false);
  assert.equal(shipped.changed, true);
  assert.equal(shipped.status, 'SHIPPED');
});

await test('re-running schema.sql keeps the data it created', async () => {
  const beforeOrders = (await pg('select count(*)::int c from public.orders')).rows[0].c;
  const beforeQuota = await quota(P1);
  const beforeSeed = String((await pg('select seed from public.lookup_rate_config where id = 1')).rows[0].seed);

  await db.exec(schema);

  assert.equal((await pg('select count(*)::int c from public.orders')).rows[0].c, beforeOrders);
  assert.equal(await quota(P1), beforeQuota);
  assert.equal(
    String((await pg('select seed from public.lookup_rate_config where id = 1')).rows[0].seed),
    beforeSeed,
    'a schema re-run never rotates the rate-limit seed',
  );
  const order = (await pg('select status, settled_at from public.orders where id = $1', [O_SETTLE.order_id])).rows[0];
  assert.equal(order.status, 'SHIPPED');
  assert.ok(order.settled_at);
  const receipts = (await pg('select count(*)::int c from public.order_purchase_receipts where order_id = $1', [O_SETTLE.order_id])).rows[0].c;
  assert.equal(receipts, 1);
  assert.equal((await pg('select is_open from public.trip_settings where id = 1')).rows[0].is_open, true);
});

await test('lookup rate limiting is phone-keyed, sliding and stores hashes only', async () => {
  await resetLookupRate({ phone: 2, ip: 0, window: 60 });

  const phone = '089900000001';
  assert.equal(await lookup('JL000000-RATE01', phone), null);
  assert.equal(await lookup('JL000000-RATE01', '6289900000001'), null,
    '08… and 628… share the normalized phone key');

  const denied = await lookupError('JL000000-RATE01', phone);
  assert.equal(denied?.code, 'PT429');
  assert.equal(denied?.hint, 'RATE_LIMITED');
  const detail = JSON.parse(denied.detail);
  assert.equal(detail.scope, 'phone');
  assert.equal(detail.limit, 2);
  assert.ok(detail.retry_after_seconds >= 1 && detail.retry_after_seconds <= 60);
  assert.equal(await lookupAttemptCount(), 2, 'the blocked attempt is not stored');

  const columns = (await pg(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'lookup_attempts'`,
  )).rows.map((row) => row.column_name).sort();
  assert.deepEqual(columns, ['attempted_at', 'id', 'ip_hash', 'phone_hash'],
    'the table stores only hashes, timestamps and an id');

  const row = (await pg('select phone_hash, ip_hash from public.lookup_attempts limit 1')).rows[0];
  assert.notEqual(row.phone_hash, null);
  assert.equal(row.ip_hash, null, 'no request header means phone-only');

  await pg("update public.lookup_attempts set attempted_at = now() - interval '61 seconds'");
  assert.equal(await lookup('JL000000-RATE01', phone), null, 'the sliding window expires old attempts');
  assert.equal(await lookupAttemptCount(), 1);

  await resetLookupRate();
});

await test('lookup rate limiting enforces the IP backstop from request.headers', async () => {
  await resetLookupRate({ phone: 100, ip: 2, window: 60 });
  await pg("select set_config('request.headers', $1, false)", [
    JSON.stringify({ 'x-forwarded-for': '203.0.113.5, 198.51.100.7' }),
  ]);
  assert.equal(
    (await pg('select public.lookup_client_ip() as ip')).rows[0].ip,
    '198.51.100.7',
    'the last x-forwarded-for token is the proxy-observed client',
  );

  assert.equal(await lookup('JL000000-RATE01', '089900000011'), null);
  assert.equal(await lookup('JL000000-RATE01', '089900000012'), null);
  const denied = await lookupError('JL000000-RATE01', '089900000013');
  assert.equal(denied?.code, 'PT429');
  assert.equal(JSON.parse(denied.detail).scope, 'ip');
  assert.equal(JSON.parse(denied.detail).limit, 2);

  await pg("select set_config('request.headers', $1, false)", [
    JSON.stringify({ 'x-forwarded-for': '203.0.113.99' }),
  ]);
  assert.equal(await lookup('JL000000-RATE01', '089900000014'), null,
    'a different IP gets its own window');

  await pg("select set_config('request.headers', $1, false)", [
    JSON.stringify({ 'x-forwarded-for': '203.0.113.5, 198.51.100.7' }),
  ]);
  await pg('update public.lookup_rate_config set ip_limit = 0 where id = 1');
  assert.equal(await lookup('JL000000-RATE01', '089900000015'), null,
    'ip_limit = 0 disables the IP backstop');

  await resetLookupRate();
});

await test('a successful lookup clears the phone window and prune honours retention', async () => {
  await resetLookupRate({ phone: 2, ip: 0, window: 60 });

  assert.equal(await lookup('JL000000-RATE01', WA), null);
  assert.equal(await lookup('JL000000-RATE01', WA), null);
  const blocked = await lookupError(O_DP.order_code, WA);
  assert.equal(blocked?.code, 'PT429', 'pre-check blocks even a correct pair');
  assert.equal(await lookupAttemptCount(), 2);

  await pg("update public.lookup_attempts set attempted_at = now() - interval '61 seconds'");
  const found = await lookup(O_DP.order_code, WA);
  assert.ok(found, 'the correct pair works after the window');
  assert.equal(await lookupAttemptCount(), 0, 'a hit clears the phone window');

  await pg(`insert into public.lookup_attempts (phone_hash, ip_hash, attempted_at)
            values (12345, null, now() - interval '25 hours')`);
  const pruned = (await pg('select public.prune_lookup_attempts() as n')).rows[0].n;
  assert.ok(n(pruned) >= 1, 'the retention prune deletes the old row');
  assert.equal(await lookupAttemptCount(), 0);

  await resetLookupRate();
});

await test('lookup rate tables are private, helpers are revoked, and the migration re-runs', async () => {
  assert.equal(
    (await errorFrom('anon', null, 'select count(*) from public.lookup_attempts'))?.code,
    '42501',
  );
  assert.equal(
    (await errorFrom('authenticated', USER_ID, 'select count(*) from public.lookup_rate_config'))?.code,
    '42501',
  );
  assert.equal(
    (await errorFrom('anon', null, 'select public.lookup_rate_guard($1::text,$2::text)', [WA_DIGITS, null]))?.code,
    '42501',
  );
  assert.equal(
    (await errorFrom('anon', null, 'select public.lookup_client_ip()'))?.code,
    '42501',
  );
  assert.equal(
    (await errorFrom('anon', null, 'select public.lookup_rate_reset($1::bigint)', [1]))?.code,
    '42501',
  );
  assert.equal(
    (await errorFrom('anon', null, 'select public.prune_lookup_attempts()'))?.code,
    '42501',
  );

  const seedBefore = String((await pg('select seed from public.lookup_rate_config where id = 1')).rows[0].seed);
  await db.exec(lookupRateMigration);
  await db.exec(lookupRateMigration);
  const config = (await pg(
    'select count(*)::int c, min(seed) s from public.lookup_rate_config',
  )).rows[0];
  assert.equal(config.c, 1);
  assert.equal(String(config.s), seedBefore, 'a re-run never rotates the hash seed');
  assert.ok(await lookup(O_DP.order_code, WA), 'lookup_order still works after the re-run');
});

await test('admin_dashboard is admin-only and splits awaiting DP from the balance due', async () => {
  assert.equal((await adminDashboardErr('anon', null))?.code, '42501');
  assert.equal((await adminDashboardErr('authenticated', USER_ID))?.code, '42501');

  const d = await adminDashboard();
  assert.ok(d.generated_at, 'generated_at is returned');
  assert.equal(d.timezone, 'Asia/Makassar');
  assert.equal(d.expiry_minutes, 120);
  assert.equal(d.scope.trip_id, null);
  assert.equal(d.scope.label, 'Semua trip');
  assert.equal(d.active_trip.city, 'Bali');

  const expected = (await pg(`
    select
      count(*) filter (where status = 'PENDING_DP')::int as awaiting_count,
      coalesce(sum(dp_amount) filter (where status = 'PENDING_DP'), 0) as awaiting_amount,
      count(*) filter (
        where status not in ('PENDING_DP', 'CANCELLED')
          and settled_at is null
          and remaining_amount > 0
      )::int as due_count,
      coalesce(sum(remaining_amount) filter (
        where status not in ('PENDING_DP', 'CANCELLED')
          and settled_at is null
          and remaining_amount > 0
      ), 0) as due_amount
      from public.orders
  `)).rows[0];
  assert.equal(d.money.awaiting_dp_count, n(expected.awaiting_count));
  assert.equal(n(d.money.awaiting_dp_amount), n(expected.awaiting_amount));
  assert.equal(d.money.balance_due_count, n(expected.due_count));
  assert.equal(n(d.money.balance_due_amount), n(expected.due_amount));
  assert.equal(
    n(d.money.outstanding_total),
    n(expected.awaiting_amount) + n(expected.due_amount),
    'outstanding is the sum of the two buckets, nothing counted twice',
  );

  assert.deepEqual(Object.keys(d.status_counts).sort(), [...STATUS_KEYS].sort());
  for (const status of STATUS_KEYS) {
    const c = n((await pg('select count(*)::int c from public.orders where status = $1', [status])).rows[0].c);
    assert.equal(n(d.status_counts[status]), c, `status count ${status}`);
  }

  const cancelled = (await pg("select id from public.orders where status = 'CANCELLED' limit 1")).rows[0];
  assert.ok(cancelled, 'fixture has a cancelled order');
  const settled = (await pg('select id from public.orders where settled_at is not null limit 1')).rows[0];
  assert.ok(settled, 'fixture has a settled order');
  const dueIds = (await pg(`
    select id from public.orders
     where status not in ('PENDING_DP', 'CANCELLED')
       and settled_at is null
       and remaining_amount > 0
  `)).rows.map((row) => row.id);
  assert.ok(!dueIds.includes(cancelled.id), 'a cancelled order owes nothing');
  assert.ok(!dueIds.includes(settled.id), 'a settled order is not due');
});

await test('admin_dashboard ages PENDING_DP orders against the trip window', async () => {
  const pending = (await pg(
    "select id, order_code from public.orders where status = 'PENDING_DP' order by created_at limit 1",
  )).rows[0];
  assert.ok(pending, 'fixture has a pending order');
  await pg("update public.orders set created_at = now() - interval '3 hours' where id = $1", [pending.id]);

  const d = await adminDashboard();
  assert.ok(d.dp_aging.overdue_count >= 1);
  assert.ok(d.dp_aging.oldest_at);
  const row = d.dp_aging.overdue.find((item) => item.order_code === pending.order_code);
  assert.ok(row, 'the overdue order is listed');
  assert.ok(row.age_minutes >= 170, `age_minutes ${row.age_minutes}`);

  await pg('update public.trip_settings set pending_dp_expiry_minutes = 0 where id = 1');
  const disabled = await adminDashboard();
  assert.equal(disabled.expiry_minutes, 0);
  assert.equal(disabled.dp_aging.overdue_count, 0);
  assert.deepEqual(disabled.dp_aging.overdue, []);
  await pg('update public.trip_settings set pending_dp_expiry_minutes = 120 where id = 1');
});

await test('admin_dashboard stock lists describe the live catalogue and ignore archives', async () => {
  await pg('update public.products set quota_available = 0 where id = $1', [P1]);
  await pg('update public.products set quota_available = 2 where id = $1', [P2]);
  const archived = (await pg(`
    insert into public.products
      (name, category, store_location, price, jastip_fee, quota_available, quota_per_trip, archived_at)
    values ('Arsip', 'Kuliner', 'Bali', 1000, 0, 0, 5, now())
    returning id
  `)).rows[0].id;

  const d = await adminDashboard();
  assert.equal(d.stock.threshold, 3);
  assert.ok(d.stock.out_of_stock_count >= 1);
  assert.ok(d.stock.low_stock_count >= 1);
  assert.ok(d.stock.out_of_stock.some((p) => p.id === P1), 'quota 0 is out of stock');
  assert.ok(d.stock.low_stock.some((p) => p.id === P2), 'quota 2 is low');
  assert.ok(!d.stock.out_of_stock.some((p) => p.id === archived), 'archived rows are excluded');
  assert.ok(!d.stock.low_stock.some((p) => p.id === archived), 'archived rows are excluded');

  const activeId = (await pg('select id from public.trips where is_active limit 1')).rows[0].id;
  const scoped = await adminDashboard(activeId);
  assert.equal(scoped.stock.out_of_stock_count, d.stock.out_of_stock_count, 'stock ignores trip scope');
});

await test('admin_dashboard scopes orders and events by trip, and the migration re-runs', async () => {
  const activeId = (await pg('select id from public.trips where is_active limit 1')).rows[0].id;
  const all = await adminDashboard();
  const scoped = await adminDashboard(activeId);
  assert.equal(scoped.scope.trip_id, activeId);
  assert.equal(scoped.scope.label, 'Bali');
  assert.equal(n(scoped.money.outstanding_total), n(all.money.outstanding_total));
  assert.deepEqual(scoped.status_counts, all.status_counts);

  const none = await adminDashboard('00000000-0000-4000-8000-00000000dead');
  assert.equal(none.scope.label, 'Trip tidak ditemukan');
  assert.equal(none.money.awaiting_dp_count, 0);
  assert.equal(none.money.balance_due_count, 0);
  for (const status of STATUS_KEYS) assert.equal(n(none.status_counts[status]), 0, `empty ${status}`);
  assert.deepEqual(none.recent_events, []);
  assert.equal(none.stock.out_of_stock_count, all.stock.out_of_stock_count);

  assert.ok(all.recent_events.length > 0 && all.recent_events.length <= 8);
  assert.ok(all.recent_events.every((event) => typeof event.order_code === 'string' && event.order_code));
  assert.ok(all.recent_events.some((event) => event.actor === ADMIN_ID), 'admin moves are attributed');
  assert.ok(all.recent_events.some((event) => event.actor === null), 'creation events have a null actor');

  await db.exec(dashboardMigration);
  await db.exec(dashboardMigration);
  const after = await adminDashboard();
  assert.deepEqual(after.status_counts, all.status_counts);
  assert.equal(n(after.money.outstanding_total), n(all.money.outstanding_total));
});

await test('0.37.0 snapshots the trip zone and keeps old orders on their own zone', async () => {
  // The rate-limit test above re-ran the 0.36.0 delta, which predates the
  // per-order zone. Deployment order is 0.36.0 then 0.37.0, so restore it here.
  await db.exec(timezoneMigration);
  await pg('update public.products set quota_available = 50 where id = $1', [P1]);
  const first = await submit();
  assert.equal(first.trip_timezone, 'Asia/Makassar');

  const firstRow = (await pg(
    `select order_code, trip_timezone,
            to_char(created_at at time zone trip_timezone, 'YYMMDD') as date_prefix
       from public.orders where id = $1`,
    [first.order_id]
  )).rows[0];
  assert.equal(firstRow.date_prefix, firstRow.order_code.slice(2, 8),
    'the order-code date comes from the trip zone, not UTC');

  const saved = asObj((await callAs('authenticated', ADMIN_ID,
    'select public.admin_save_trip($1::jsonb) as d',
    [JSON.stringify({ timezone: 'Asia/Jayapura' })])).rows[0].d);
  assert.equal(saved.timezone, 'Asia/Jayapura');
  assert.equal((await pg('select admin_timezone from public.trip_settings where id = 1')).rows[0].admin_timezone,
    'Asia/Jayapura', 'the storefront mirror follows the saved trip');

  // A cached pre-0.37 panel writes the setting directly; the compatibility
  // trigger keeps the active trip in step without rewriting old snapshots.
  await pg("update public.trip_settings set admin_timezone = 'Asia/Tokyo' where id = 1");
  assert.equal((await pg('select timezone from public.trips where is_active')).rows[0].timezone,
    'Asia/Tokyo');
  assert.equal((await pg('select trip_timezone from public.orders where id = $1', [first.order_id]))
    .rows[0].trip_timezone, 'Asia/Makassar', 'history keeps the zone it was created in');

  const second = await submit();
  assert.equal(second.trip_timezone, 'Asia/Tokyo');
  const secondRow = (await pg(
    `select order_code, to_char(created_at at time zone trip_timezone, 'YYMMDD') as date_prefix
       from public.orders where id = $1`,
    [second.order_id]
  )).rows[0];
  assert.equal(secondRow.date_prefix, secondRow.order_code.slice(2, 8));

  const seen = await lookup(first.order_code);
  assert.equal(seen.trip_timezone, 'Asia/Makassar', 'the lookup page reads the order snapshot');
  assert.equal(seen.admin_timezone, 'Asia/Tokyo', 'and the legacy key keeps its pre-0.37 meaning');

  const bad = await errorFrom(null, null,
    "update public.trip_settings set admin_timezone = 'Mars/Base' where id = 1");
  assert.equal(bad?.code, '22023', 'an unknown zone is refused by the write gate');
  assert.equal((await pg('select timezone from public.trips where is_active')).rows[0].timezone,
    'Asia/Tokyo', 'a refused write leaves the active trip unchanged');

  await pg('update public.trip_settings set admin_timezone = $1 where id = 1', ['Asia/Makassar']);
});

await test('payment channels are admin-managed, public only when active, and snapshotted on the order', async () => {
  // The 0.37.0 test above re-ran its delta, which predates channels.
  await db.exec(paymentChannelMigration);
  const saved = asObj((await callAs('authenticated', ADMIN_ID,
    'select to_jsonb(public.admin_save_payment_channel($1::jsonb)) as d',
    [JSON.stringify({
      kind: 'BANK', provider: 'BCA', label: 'Transfer BCA',
      account_number: '1234567890', account_holder_name: 'Budi Santoso',
      instructions: 'Kirim bukti transfer.', sort_order: 1,
    })])).rows[0].d);
  assert.equal(saved.kind, 'BANK');
  assert.equal(saved.account_number, '1234567890');

  const hidden = asObj((await callAs('authenticated', ADMIN_ID,
    'select to_jsonb(public.admin_save_payment_channel($1::jsonb)) as d',
    [JSON.stringify({
      kind: 'EWALLET', provider: 'GoPay', label: 'GoPay Toko',
      account_number: '081200000000', account_holder_name: 'Budi Santoso', is_active: false,
    })])).rows[0].d);
  assert.equal(hidden.is_active, false);

  const publicRows = (await callAs('anon', null,
    'select id, label from public.payment_channels order by label')).rows;
  assert.deepEqual(publicRows.map((row) => row.label), ['Transfer BCA'],
    'anon sees active rows only');
  const adminRows = (await callAs('authenticated', ADMIN_ID,
    'select label from public.payment_channels order by label')).rows;
  assert.deepEqual(adminRows.map((row) => row.label), ['GoPay Toko', 'Transfer BCA'],
    'an admin sees the inactive roster');

  const inactiveDefault = await errorFrom('authenticated', ADMIN_ID,
    'select public.admin_set_default_payment_channel($1::uuid)', [hidden.id]);
  assert.equal(inactiveDefault?.hint, 'PAYMENT_DEFAULT_INACTIVE');
  assert.equal((await pg('select default_payment_channel from public.trip_settings where id = 1'))
    .rows[0].default_payment_channel, null, 'a refused default changes nothing');

  await callAs('authenticated', ADMIN_ID,
    'select public.admin_set_default_payment_channel($1::uuid)', [saved.id]);
  assert.equal((await pg('select default_payment_channel from public.trip_settings where id = 1'))
    .rows[0].default_payment_channel, saved.id, 'default channel stored');

  const order = await submit({ payment_channel_id: saved.id });
  assert.equal(order.payment_channel_id, saved.id, 'order returns channel id');
  assert.equal(order.payment_channel.label, 'Transfer BCA');
  assert.equal(order.payment_channel.account_number, '1234567890');
  const seen = await lookup(order.order_code);
  assert.equal(seen.payment_channel.label, 'Transfer BCA', 'the lookup reads the snapshot');
  assert.equal(seen.customer_name, undefined, 'still no customer PII');

  const directWrite = await errorFrom('anon', null,
    "insert into public.payment_channels (kind, provider, label) values ('BANK', 'BCA', 'Nope')");
  assert.equal(directWrite?.code, '42501', 'writes go through the admin RPC only');

  await callAs('authenticated', ADMIN_ID,
    'select public.admin_set_default_payment_channel(null::uuid)');
});

await test('0.39.0 copies a leftover bank row, then drops the table and its helpers', async () => {
  assert.equal((await pg("select to_regclass('public.bank_accounts') as t")).rows[0].t, null,
    'schema.sql no longer creates the legacy table');
  assert.equal((await pg("select count(*)::int as c from pg_proc where proname = 'admin_set_bank_selection'")).rows[0].c, 0);

  // Rebuild a 0.38-era table holding one account the channel copy never saw.
  await pg(`create table public.bank_accounts (
    id uuid primary key default gen_random_uuid(),
    bank_name text not null,
    account_number text not null,
    account_holder_name text,
    selected_rank smallint
  )`);
  const leftover = (await pg(`insert into public.bank_accounts
      (bank_name, account_number, account_holder_name, selected_rank)
      values ('BRI', '0099887766', 'Siti Aminah', 1) returning id`)).rows[0].id;
  await pg('update public.trip_settings set default_payment_channel = null where id = 1');

  await db.exec(retireBankMigration);
  const copied = (await pg('select kind, provider, label, account_holder_name, is_active, sort_order from public.payment_channels where id = $1', [leftover])).rows[0];
  assert.deepEqual({ ...copied }, {
    kind: 'BANK', provider: 'BRI', label: 'BRI',
    account_holder_name: 'Siti Aminah', is_active: true, sort_order: 1,
  }, 'a ranked leftover becomes an active channel');
  assert.equal((await pg('select default_payment_channel from public.trip_settings where id = 1'))
    .rows[0].default_payment_channel, leftover, 'rank 1 becomes the default when none exists');
  assert.equal((await pg("select to_regclass('public.bank_accounts') as t")).rows[0].t, null);

  const before = (await pg('select count(*)::int as c from public.payment_channels')).rows[0].c;
  await db.exec(retireBankMigration);
  assert.equal((await pg('select count(*)::int as c from public.payment_channels')).rows[0].c, before,
    'a re-run on a retired database is a no-op');
  await pg('update public.trip_settings set default_payment_channel = null where id = 1');
  await pg('delete from public.payment_channels where id = $1', [leftover]);
});

await test('0.40.0 rewrites saved akun_bank tokens and leaves the rest alone', async () => {
  await pg(`update public.trip_settings set message_templates = $1::jsonb where id = 1`, [JSON.stringify({
    confirmed: 'Halo {{nama}}, bayar ke {{akun_bank}} ya.',
    payment_reminder: 'Transfer ke {{ akun_bank_1 }} sebelum besok.',
    remaining_balance: 'Sisa {{sisa}} — kirim ke {{akun_bank_2}} sekarang.',
    custom_second: 'Akun kedua: {{akun_bank_2}}.',
    shipped: 'Resi {{resi}} sudah aktif.',
  })]);

  await db.exec(tokenRenameMigration);
  const after = asObj((await pg('select message_templates from public.trip_settings where id = 1')).rows[0].message_templates);
  assert.equal(after.confirmed, 'Halo {{nama}}, bayar ke {{metode_pembayaran}} ya.');
  assert.equal(after.payment_reminder, 'Transfer ke {{metode_pembayaran}} sebelum besok.');
  assert.equal(after.remaining_balance, 'Sisa {{sisa}} — kirim ke  sekarang.', 'the empty second slot is dropped');
  assert.equal(after.custom_second, 'Akun kedua: .', 'a custom key is rewritten too');
  assert.equal(after.shipped, 'Resi {{resi}} sudah aktif.', 'an untouched template keeps its exact text');

  const snapshot = asObj((await pg('select message_templates from public.trip_settings where id = 1')).rows[0].message_templates);
  await db.exec(tokenRenameMigration);
  assert.deepEqual(asObj((await pg('select message_templates from public.trip_settings where id = 1')).rows[0].message_templates),
    snapshot, 'a re-run is a no-op');

  await pg(`update public.trip_settings set message_templates = '{}'::jsonb where id = 1`);
  await db.exec(tokenRenameMigration);
  assert.deepEqual(asObj((await pg('select message_templates from public.trip_settings where id = 1')).rows[0].message_templates), {},
    'an empty override object is left as an empty object');
});

// Helper defined late so the RLS test reads naturally.
async function adminStatusErrAs(uid, orderId, status) {
  return errorFrom('authenticated', uid,
    'select public.admin_set_order_status($1::uuid,$2::text,$3::text,$4::text,$5::boolean)',
    [orderId, status, null, null, null]);
}

await db.close();

console.log(`\n${pass} checks passed${fail ? `, ${fail} failed` : ''}`);
if (fail) process.exitCode = 1;
