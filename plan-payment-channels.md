# Implementation Plan — Phase 1 Payment Channels

**Status:** Ready for review · **Date:** 2026-12-25 · **Scope:** planning only; no code or SQL in this step

Accepted design decisions: D1 no proof upload, D2 JSONB order snapshot, D3
`payment_channels` replaces `bank_accounts` after a compatibility release, D4
public `payment-assets` bucket, D5 store-wide default, D6 max 10 channels and one
active QRIS.

Proposed release: **0.38.0**, with the storage setup split into **0.38.1** to
match the existing `0.26.0` / `0.26.1` pattern.

## 1. Delivery sequence

1. Add the database objects, backfill and RPCs (`0.38.0`).
2. Add the public QRIS bucket and policies (`0.38.1`).
3. Add shared config/formatting and tests.
4. Add checkout selection and the order payload.
5. Add the admin **Pembayaran** tab, QRIS upload and default selector.
6. Add `cek.html`, invoice and WhatsApp-template support.
7. Deploy SQL, then the frontend, then run the staging checklist.
8. Keep `bank_accounts` read-only for one release; remove it in the next
   migration.

## 2. Database workstream

### 2.1 `payment_channels`

Add `public.payment_channels`:

| Column | Type | Rule |
|---|---|---|
| `id` | uuid PK | |
| `kind` | text | `BANK`, `QRIS`, `EWALLET` |
| `provider` | text | Bank/e-wallet/QRIS provider |
| `label` | text | Buyer-facing name |
| `account_number` | text null | Required for bank/e-wallet |
| `account_holder_name` | text null | Required for bank/e-wallet |
| `qr_object_path` | text null | Storage path, required for QRIS |
| `qr_image_url` | text null | Public URL, required for QRIS |
| `instructions` | text null | Buyer-facing note |
| `is_active` | boolean | Public visibility |
| `sort_order` | integer | Checkout order |
| `created_at` / `updated_at` | timestamptz | |

Constraints and indexes:

- kind check;
- kind-specific required fields and length caps;
- QRIS URL must be `http(s)`;
- one active QRIS through a partial unique index;
- public listing index on `(sort_order, created_at) where is_active`;
- maximum 10 rows through an advisory-locked trigger, matching the existing
  bank/courier limit style;
- an admin may hard-delete only an **inactive** row with no order references, so
  the 10-row cap cannot trap the operator.

### 2.2 Order and settings columns

- `orders.payment_channel_id uuid null` → `payment_channels(id)` on delete set
  null.
- `orders.payment_channel jsonb null` → public snapshot, object type and size
  capped (8 KB is consistent with the branding bundle).
- `trip_settings.default_payment_channel uuid null` → `payment_channels(id)` on
  delete set null.
- Add `orders_payment_channel_idx` on `orders(payment_channel_id)`.
- Old orders keep null; no guess is made about historical payments.

Snapshot fields, matching the PRD:

`id`, `kind`, `provider`, `label`, `account_number`, `account_holder_name`,
`qr_image_url`, `instructions`.

### 2.3 Backfill from `bank_accounts`

The migration must be idempotent:

- Use each `bank_accounts.id` as the new `payment_channels.id`, then insert with
  `on conflict (id) do nothing`. A re-run cannot duplicate or overwrite edits.
- `selected_rank` 1/2 → `is_active = true`, `sort_order = selected_rank`.
- Hidden rows → `is_active = false`, sort order after the visible rows.
- Map `bank_name` to both `provider` and `label`.
- Carry `account_number` and `account_holder_name`.
- Set `trip_settings.default_payment_channel` to the former `selected_rank = 1`
  row only when the default is still null.
- Add a deprecation comment on `bank_accounts`. New code stops writing it.
- Do not backfill `orders.payment_channel`; historical instructions were never
  recorded.

### 2.4 Admin RPCs

All are `SECURITY DEFINER`, call `assert_admin()`, and are granted to
`authenticated` only.

| RPC | Purpose |
|---|---|
| `admin_save_payment_channel(p_patch jsonb)` | Create/update one channel; validates kind fields, URL, QRIS singleton and row cap |
| `admin_set_payment_channel_active(p_id uuid, p_active boolean)` | Activate/deactivate without losing history; deactivating the current default clears the default |
| `admin_delete_payment_channel(p_id uuid)` | Hard delete only inactive + unreferenced rows; clears the default if it somehow points at the row |
| `admin_set_default_payment_channel(p_id uuid)` | Set or clear the store-wide default; target must be active |

The save RPC returns the saved row. No audit table is added in Phase 1; channel
configuration is not a money/order event. Existing order events remain the audit
trail for confirmations.

### 2.5 `submit_jastip_order()`

Keep the single `payload jsonb` signature. Add an optional
`payment_channel_id` key:

1. Read and validate the UUID shape.
2. If supplied, the row must exist and be active; otherwise raise a validation
   error and create no order.
3. If omitted, use `trip_settings.default_payment_channel` when active, then the
   first active channel by sort order, then `null`. An inactive default is
   ignored, not an error, because a direct settings write must not block checkout.
4. Snapshot only public fields into `orders.payment_channel`; store
   `orders.payment_channel_id`.
5. Return `payment_channel` and `payment_channel_id` alongside the current
   fields.
6. Do not change price, quota, scheme or status logic.

Error mapping to add to the client:

| Code | Hint | Meaning |
|---|---|---|
| `22023` | `VALIDATION_ERROR` | bad UUID or invalid channel data |
| `P0002` | `PAYMENT_CHANNEL_NOT_FOUND` | channel no longer exists |
| `22023` | `PAYMENT_CHANNEL_INACTIVE` | channel was deactivated |
| `22023` | `PAYMENT_DEFAULT_INACTIVE` | default row is not active |
| `22023` | `CHANNEL_LIMIT_REACHED` | 10-row cap |
| `23505` | `QRIS_ACTIVE_CONFLICT` | second active QRIS |

### 2.6 `lookup_order()`

- Return `orders.payment_channel` unchanged as a JSON object.
- Return `null`/omit for old orders.
- Keep the existing rule: no name, address or WhatsApp number.
- A pre-0.38 function returns no key; `cek.js` must treat that as “no channel”.

### 2.7 Fresh schema and demo seed

- Mirror every 0.38.0 object in `schema.sql`; a fresh project must not need the
  delta.
- Add one active BANK, one active EWALLET and one QRIS placeholder to
  `seed.sql` so the showcase exercises all three kinds and the default.
- Extend the seed regression checks to assert all three kinds and the default.
- The seed must remain idempotent and must not create a real payment asset; the
  live QRIS upload is tested on staging.

## 3. Storage workstream (`0.38.1`)

Create the public `payment-assets` bucket:

- public read;
- admin-only `insert`, `update`, `delete`;
- paths restricted to `qris/%`;
- allowed MIME: `image/png`, `image/jpeg`, `image/webp`;
- file size limit: 2 MB.

Admin upload flow:

1. Validate MIME and size in the panel before upload.
2. Upload to `qris/<uuid>.<ext>`.
3. Get the public URL.
4. Save `qr_object_path` and `qr_image_url` through
   `admin_save_payment_channel()`.
5. On replacement, upload the new object, save, then remove the old object.
6. On a failed save, remove the newly uploaded object.
7. Deactivate keeps the object; hard delete removes it only after the row is
   successfully removed.

Pasting an external `https` URL remains a fallback field for operators who
already host the image, but the primary flow is upload.

No CSP change is needed: all three buyer pages already allow `https:` images.
The URL still passes `safeImageUrl()` before it becomes an `img src`.

## 4. Shared frontend workstream

### `js/config.js`

Add:

- `PAYMENT_CHANNEL_KINDS`, labels/icons and `PAYMENT_CHANNEL_LIMIT = 10`.
- `normalizePaymentChannel()` for safe trimming, kind fallback, URL validation
  and numbers.
- `paymentChannelLabel()`, `paymentChannelKindLabel()`,
  `paymentChannelInstructions()`, `paymentChannelMessage()`,
  `isQrisChannel()`.
- `invoiceSummary()` gains the channel snapshot and a `Metode:` row.
- `invoiceText()` prints `Skema:` and `Metode:` separately.
- New message template `payment_instructions` with
  `{{metode_pembayaran}}`, `{{instruksi_pembayaran}}` and `{{qris_url}}`.
- Keep `{{akun_bank}}` as a legacy alias for active BANK channels.
- Extend `messageTemplateApplies()` so `payment_instructions` is offered only
  while the order still needs payment and is not cancelled/settled.

All values reach the DOM through `textContent`; QRIS URLs go through
`safeImageUrl()` before becoming `src`/`href`.

### `js/app.js`

- `ApiService.fetchPaymentChannels()`:
  - newest path: active `payment_channels` ordered by sort order;
  - fallback: current ranked `bank_accounts` read;
  - return `{ channels, supported }`.
- `fetchTripSettings()` gets `default_payment_channel` at the head of the column
  list and a new fallback list for a pre-0.38 database.
- `Store` gains `paymentChannels`, `selectedChannelId`, `channelChosen` and
  `applyDefaultChannel()`. The buyer’s choice survives scheme/cart re-renders
  and is cleared when the cart is emptied.
- `UI.renderPaymentChannels()` clones a `<template>` and renders:
  - bank/e-wallet number + holder + copy action;
  - QRIS image + scan instruction + merchant-name warning.
- `UI.renderCheckoutSummary()` keeps the amount due driven by the scheme, not
  the channel.
- `readCheckoutForm()` adds `payment_channel_id` only when the channel feature
  is supported; the fallback bank list does not send a legacy bank id to a
  pre-0.38 RPC.
- `resetCheckoutForm()` clears the channel selection and repaints the default.
- `PAYMENT_CHANNEL_NOT_FOUND` / `PAYMENT_CHANNEL_INACTIVE` trigger a channel
  refresh, then a user-facing retry message.

### `index.html`

- Add the **Metode Pembayaran** fieldset inside checkout, after the scheme
  choice.
- Add `#checkout-channel-empty` for “Admin akan mengirim instruksi pembayaran
  lewat WhatsApp”.
- Add a `<template>` for a channel card. No string-built markup.
- Keep the section hidden until channels load, so a slow read does not flash an
  empty state.

## 5. Admin workstream

### `admin.html`

- Rename the visible **Bank** tab to **Pembayaran**; keep `panel-bank` and
  `bank-form` ids during the compatibility release to avoid a larger DOM churn.
- Add a channel-kind selector: Bank Transfer, QRIS, E-wallet.
- Reuse the existing bank/provider, holder and number fields; show them only for
  bank/e-wallet.
- Add QRIS upload, preview, public URL and instructions fields.
- Add active checkbox, sort order and default-channel selector.
- Add the amber migration note template for a pre-0.38 database.
- Add a row template for the channel list; use JS `textContent` only.

### `js/admin.js`

- `AdminApi` additions:
  - fetch channels;
  - save/activate/delete channel;
  - set default;
  - upload QRIS object.
- Capability probes:
  - `supportsPaymentChannels()` with a sentinel `payment_channels` read;
  - `supportsDefaultChannel()` from the `trip_settings` column chain;
  - `supportsPaymentAssets()` from the bucket/probe result.
- `probeFeatures()` adds `paymentChannels` / `paymentAssets` as tri-state
  capabilities.
- `AdminUI`:
  - render channel list and default options;
  - conditional form fields by kind;
  - QRIS image preview and replace/remove flow;
  - migration note and disabled controls on a pre-0.38 project;
  - keep the existing Bank form as the fallback path;
  - order row and invoice show `Metode: …`.
- `AdminApi.fetchOrders()` adds an optional channel column pair
  (`payment_channel_id, payment_channel`) and walks back on `42703`/
  `PGRST204`, so an un-migrated order select still loads.
- `mapDbError()` maps the new hints.
- `messageTemplateApplies()` / token fillers use the new channel helpers.
- Rename labels but keep old ids, tests and `data-tab="bank"` stable until the
  final cleanup release.

## 6. `cek.html` and invoice workstream

- Add a payment card below the order summary:
  - channel label/kind;
  - bank/e-wallet number + holder + copy;
  - QRIS image and scan instruction;
  - amount due for the order’s scheme and settlement state.
- Read `order.payment_channel` from `lookup_order()`.
- Hide the block for a null/missing snapshot.
- Pass the snapshot into `invoiceSummary()` so the printed/shared invoice has
  `Skema:` and `Metode:`.
- Keep copy actions (`navigator.clipboard`, fallback textarea) and the existing
  WhatsApp CTA.
- No customer PII is added to the lookup payload.

## 7. WhatsApp templates

Add these tokens to `MESSAGE_TEMPLATES` and the admin token list:

| Token | Value |
|---|---|
| `{{metode_pembayaran}}` | `BCA · 1234567890 · a.n. Budi` / `QRIS` / `GoPay · 0812…` |
| `{{instruksi_pembayaran}}` | Full channel instructions, including scheme-aware amount due |
| `{{qris_url}}` | Public QRIS image URL, or `—` for non-QRIS |
| `{{akun_bank}}` | Legacy combined BANK description; unchanged for old templates |

Add a default `payment_instructions` template that names the order code, amount
due, channel and the WhatsApp proof instruction. Offer it only while
`paymentState(order)` is `UNPAID` or `BALANCE_DUE`; hide it for `SETTLED` and
`CANCELLED`. Do not send raw internal notes.
`unknownMessageTokens()` remains the save gate.

## 8. Pre-Phase-1 fallbacks

### New frontend, old database

- `payment_channels` read fails → use ranked `bank_accounts`.
- `trip_settings.default_payment_channel` is absent → fall back through
  `TRIP_COLUMN_SETS`; no default select in admin.
- Checkout displays the legacy bank list but does not send `payment_channel_id`.
- Admin shows the 0.38.0 note; the old Bank form remains the working editor.
- `cek.html` hides the channel card when lookup has no key.

### Old frontend, new database

- `submit_jastip_order()` still accepts the old payload; the server chooses the
  default active channel and snapshots it.
- Old clients ignore the new return keys.
- `bank_accounts` stays readable for the compatibility release. Old storefront
  bundles keep the pre-migration bank list; deploy the new frontend promptly.
- No old order is rewritten.

### Rollback

- Do not drop the new columns or table during the compatibility release.
- Revert the frontend bundle if needed; the old bank read still works.
- If a migration must be backed out, remove RLS/RPCs first, then the new table
  only after confirming no orders reference it. `bank_accounts` is untouched by
  the migration.
- Proof upload is deferred, so there is no new private bucket to unwind.

## 9. Test plan

### 9.1 DB suite (`tests/db.test.mjs`)

Add groups covering:

1. **Schema/re-run:** fresh `schema.sql` twice; `0.38.0` twice; `0.38.1` twice.
2. **Channel constraints:** kind check; bank/e-wallet required fields; QRIS
   required image; URL scheme; length caps; 10-row cap; one active QRIS.
3. **Backfill:** visible banks become active, hidden banks become inactive,
   default follows rank 1, re-run does not duplicate or overwrite edits.
4. **RLS:** anon sees active rows only; anon cannot write; non-admin cannot
   write; admin can read inactive rows; direct client writes fail.
5. **Admin RPCs:** save/update, activate/deactivate, deactivate the current
   default clears it, hard delete only inactive/unreferenced, default must be
   active, non-admin refused.
6. **Order creation:** supplied channel snapshots correctly; omitted channel
   uses default; omitted default uses first active; no active channel gives
   `null`; inactive/unknown channel rolls back the order and quota.
7. **Scheme independence:** the same channel works for `DP` and `FULL`; amounts,
   `dp_amount` and `remaining_amount` are unchanged.
8. **Snapshot immutability:** edit/deactivate/delete the channel after ordering;
   the order JSON still contains the original instructions.
9. **Lookup:** returns the snapshot after code + phone match; no PII; null for
   old orders; wrong phone/code still returns null.
10. **Legacy:** a pre-0.38-shaped payload with no channel still creates an order;
    re-running 0.38.0 is safe; `bank_accounts` rows remain.
11. **Storage SQL:** `payment-assets` bucket definition, public read, admin-only
    writes and path restriction are present in the migration.

### 9.2 Web suite (`tests/regression.test.mjs`)

Add checks covering:

1. Config normalization and labels for all three kinds.
2. `invoiceSummary()` / `invoiceText()` print `Skema` and `Metode` separately,
   including QRIS and legacy null.
3. Checkout markup has the channel fieldset, empty state and template.
4. Store selection survives scheme/cart re-renders and clears with the cart.
5. `readCheckoutForm()` sends `payment_channel_id` only when supported; the
   legacy fallback sends none.
6. Admin form conditionally shows bank/e-wallet vs QRIS fields.
7. QRIS upload rejects >2 MB and unsupported MIME; preview uses a safe URL.
8. Admin capability probe and fallback note; tab label is **Pembayaran** while
   old ids remain.
9. Order select fallback pair and admin row/invoice channel rendering.
10. `lookup_order()`/`cek.js` channel card, copy action, null-order hide, no
    PII path.
11. Message tokens: `metode_pembayaran`, `instruksi_pembayaran`, `qris_url`,
    and legacy `akun_bank`; `payment_instructions` is not offered on cancelled
    or settled orders.
12. No `innerHTML` with channel data; URL helpers block non-http(s).
13. Pre-0.38 frontend fallback: legacy bank read, no channel id in payload, no
    crash when the columns/table are absent.

### 9.3 Staging / live checklist

- Apply `0.38.0` then `0.38.1` in the SQL editor; confirm both are idempotent.
- Create the bucket if the storage migration cannot do it through SQL in the
  hosted project; apply the storage policies.
- Sign in as the staging admin:
  - add/replace a bank, e-wallet and QRIS channel;
  - upload a PNG/JPEG/WebP under 2 MB, then replace it;
  - attempt a >2 MB file and a second active QRIS;
  - set the default and clear it;
  - deactivate one channel and verify it disappears from the buyer page.
- Place a real `DP` order with each channel kind:
  - verify the order JSON snapshot, amount due and default fallback;
  - verify the admin row, invoice, `cek.html` and WhatsApp preview agree.
- Place a `FULL` order and confirm the channel is independent of the scheme.
- Cancel the test orders; verify quota returns.
- Check an old order with `payment_channel = null`; no broken card, no method row.
- Probe anon access: active channels readable, inactive not, writes and admin
  RPCs answer `42501`.
- Check mobile width for the channel cards and QRIS image; no clipping.
- Restore/delete test channels and objects; leave `bank_accounts` untouched.

## 10. Definition of done

- Both migrations and `schema.sql` are idempotent.
- Backfill moves only visible banks to active channels and preserves hidden ones
  as inactive.
- Every new order with an active channel has a JSON snapshot and id.
- Admin can add bank, QRIS and e-wallet channels without SQL.
- Checkout, `cek.html`, admin rows, invoice and WhatsApp all show the same
  channel.
- Manual confirmation flow is unchanged.
- Pre-0.38 and new-frontend/old-database paths are covered by tests.
- `npm test` passes; GitHub Actions Tests and Pages deploy are green.
- `CHANGELOG.md` and `AGENTS.md` document 0.38.0, the compatibility window and
  the eventual `bank_accounts` removal.

## 11. File map

**Add**

- `supabase/migrations/0.38.0-payment-channels.sql`
- `supabase/migrations/0.38.1-payment-assets-storage.sql`

**Modify**

- `supabase/schema.sql`
- `supabase/seed.sql`
- `index.html`
- `admin.html`
- `cek.html`
- `js/config.js`
- `js/app.js`
- `js/admin.js`
- `js/cek.js`
- `tests/regression.test.mjs`
- `tests/db.test.mjs`
- `AGENTS.md`
- `CHANGELOG.md`

**Later, after one compatibility release**

- Remove `bank_accounts`, its RLS, `admin_set_bank_selection()` and the legacy
  Bank fallback, then add the cleanup migration.

## 12. Main risks

| Risk | Mitigation |
|---|---|
| Visible bank rows accidentally exposed during backfill | Only `selected_rank` 1/2 become active; hidden rows become inactive |
| Old storefront shows stale bank list | Keep `bank_accounts` for one release and deploy the new bundle promptly |
| QRIS image URL goes stale or is unsafe | Store path + public URL; validate http(s); re-upload/replace checks |
| Duplicate channel snapshots across edits | Snapshot at order creation; never derive old invoices from the live table |
| Admin adds a second QRIS | Partial unique index plus client validation |
| 10-row cap traps the admin | Allow hard delete only for inactive, unreferenced rows |
| Old client sends no channel | Server default/first-active fallback; nullable schema |
| New client hits old RPC | Probe first; legacy bank fallback sends no `payment_channel_id` |
| QRIS upload abuse | Admin-only bucket policies, 2 MB cap, MIME allowlist |
