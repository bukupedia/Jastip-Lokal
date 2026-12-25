# PRD — Phase 1: Manual Payment Channels (`Metode Pembayaran`)

**Status:** Draft for review · **Date:** 2026-12-25 · **Scope:** design only, no code or SQL

## 1. Summary

Today the buyer only chooses a **payment scheme** (`DP 50%` or `Full Payment`).
The actual destination is a separate bank-account list, and there is no record
on the order of which account the buyer was told to use. QRIS and e-wallet are
not supported at all.

Phase 1 adds a first-class **payment channel**:

- bank transfer (existing accounts become channels),
- static QRIS image,
- e-wallet number (GoPay, OVO, DANA, ShopeePay, etc.).

The buyer picks one channel at checkout; the order stores an immutable snapshot
of the instructions. The admin configures channels and confirms payments
manually, as they do now. There is **no payment gateway, no webhook and no
automatic verification**.

`payment_scheme` and `payment_channel` are orthogonal:

| Question | Field | Example |
|---|---|---|
| How much is due now? | `payment_scheme` | `DP` → 50%, `FULL` → 100% |
| Where does the buyer send it? | `payment_channel` | BCA transfer, QRIS, GoPay |

## 2. Problem

- The checkout shows bank accounts, but the order does not remember which one
  the buyer used. An admin changing the bank list changes what an old order
  appears to have instructed.
- QRIS can only be shared manually over WhatsApp; the storefront cannot show a
  static QR image.
- E-wallet numbers have no structured place to live.
- Admin confirmation is manual but the channel context is not visible beside the
  status button.
- Invoices and WhatsApp templates cannot say “pay to this channel” reliably.

## 3. Goals

- Let the admin add, edit, activate and deactivate bank, QRIS and e-wallet
  channels without SQL.
- Let the buyer choose exactly one channel per order and see the correct
  instructions and amount due for the selected scheme.
- Store the channel used on every new order, including a snapshot of the
  instructions, so later edits never rewrite history.
- Keep manual confirmation: `DP_PAID` for the deposit/full payment and
  `Tandai lunas` / `settled_at` for the remaining balance.
- Show the same channel label in checkout, admin order rows, `cek.html`,
  invoices and WhatsApp messages.
- Preserve old orders and pre-Phase-1 clients with nullable fields and
  fallbacks.

## 4. Non-goals

- Payment gateway, QRIS dynamic generation, webhook, callback, auto-reconciliation.
- Card payments, virtual accounts, installment plans, refunds through a provider.
- Customer accounts or saved payment methods.
- Per-channel fees, limits or exchange rates.
- Multi-currency.
- Payment-proof upload is **not included by default**; see decision D1. Phase 1
  uses the existing WhatsApp proof flow unless the user explicitly includes
  upload now.

## 5. User stories

### US-001 — Admin configures payment channels
**As an admin**, I want to manage bank, QRIS and e-wallet destinations so buyers
have accurate instructions.

**Acceptance criteria**
- [ ] The admin **Pembayaran** tab offers three channel kinds: Bank Transfer,
      QRIS and E-wallet.
- [ ] Bank and e-wallet rows require provider/label, account number (4–40
      characters) and account holder name (1–80 characters).
- [ ] QRIS rows require a public image and optional instructions; account
      number/holder are hidden.
- [ ] Every row has active/inactive state and display order.
- [ ] The list shows kind, provider/label, masked or full number as appropriate,
      active state and the current default marker.
- [ ] At most 10 channels exist; at most one QRIS channel is active.
- [ ] Saves go through admin-only RPCs, never direct table writes.

### US-002 — Admin sets the checkout default
**As an admin**, I want a default payment channel so checkout opens on the usual
destination.

**Acceptance criteria**
- [ ] A default selector lists only active channels.
- [ ] Clearing the default is allowed; checkout then falls back to the first
      active channel by display order.
- [ ] The default is stored in `trip_settings.default_payment_channel`.
- [ ] Changing the default does not change old orders.

### US-003 — Buyer chooses a channel
**As a buyer**, I want to see where to pay before I create the order.

**Acceptance criteria**
- [ ] Checkout shows a **Metode Pembayaran** section after the scheme choice.
- [ ] Bank cards show bank/provider, account number, account holder and a copy
      button.
- [ ] QRIS cards show the static image, a short “scan with any QRIS app”
      instruction and a warning to verify the merchant name.
- [ ] E-wallet cards show provider, number, holder and a copy button.
- [ ] The default channel is preselected; the buyer can switch before submitting.
- [ ] The summary shows the amount due now for the selected scheme, not a
      channel-specific amount.
- [ ] If no channel is active, checkout shows “Admin akan mengirim instruksi
      pembayaran lewat WhatsApp” and may submit without a channel.

### US-004 — Order snapshots the channel
**As the store**, I need an order to keep the payment instructions that were
shown when it was placed.

**Acceptance criteria**
- [ ] `submit_jastip_order()` accepts an optional `payment_channel_id`.
- [ ] A supplied channel must be active; otherwise the RPC returns a validation
      error and creates no order.
- [ ] An omitted channel resolves to the default, then the first active channel,
      then `null`.
- [ ] The order stores the channel id and a public snapshot (kind, provider,
      label, number, holder, QRIS image URL, instructions).
- [ ] Later channel edits or deactivation do not change the snapshot.
- [ ] A pre-Phase-1 client that sends no channel still creates an order.

### US-005 — Admin sees the channel and confirms manually
**As an admin**, I want the chosen channel beside the order so I can confirm the
right payment.

**Acceptance criteria**
- [ ] The order row shows the channel label, e.g. `Metode: BCA · 1234567890`.
- [ ] The invoice prints `Skema` and `Metode` as separate rows.
- [ ] `DP_PAID` confirms the deposit for `DP` or the full amount for `FULL`.
- [ ] `Tandai lunas` / `admin_settle_order()` continues to confirm the remaining
      balance.
- [ ] The existing order event records who changed the status and when.
- [ ] No new payment status is introduced.

### US-006 — Buyer checks the order later
**As a buyer**, I want `cek.html` to repeat the exact payment instructions for my
order.

**Acceptance criteria**
- [ ] The lookup payload returns the channel snapshot after code + phone match.
- [ ] `cek.html` shows the channel, copy buttons and QRIS image when applicable.
- [ ] It shows the amount still due for the selected scheme/settlement state.
- [ ] The lookup payload still contains no name, address or WhatsApp number.
- [ ] An old order with `payment_channel = null` hides the block instead of
      showing a broken card.

### US-007 — Manual proof and WhatsApp confirmation
**As a buyer**, I want a clear way to send proof without creating an account.

**Acceptance criteria**
- [ ] The success panel and `cek.html` show a WhatsApp action carrying the order
      code.
- [ ] The admin sees the channel and can confirm after checking WhatsApp.
- [ ] Phase 1 does not store proof files unless D1 explicitly includes upload.
- [ ] If upload is included later, it uses a private bucket and a lookup-gated
      RPC, never an open anon write policy.

## 6. Functional requirements

- **FR-1:** `payment_channels` is the single source for checkout destinations.
  Existing visible bank accounts are backfilled as `BANK` rows.
- **FR-2:** Channel kinds are exactly `BANK`, `QRIS` and `EWALLET`.
- **FR-3:** Public readers see only active channels. Admins see active and
  inactive rows.
- **FR-4:** The admin can create, edit, activate/deactivate and reorder channels.
  Hard delete is offered only for an inactive channel with no order references;
  otherwise deactivate.
- **FR-5:** The default channel is an optional FK on `trip_settings`; it must
  reference an active row.
- **FR-6:** Checkout selects the default, else the first active channel. The
  buyer's explicit choice survives re-renders until the cart is cleared.
- **FR-7:** The order payload adds `payment_channel_id` only. The server resolves
  and validates the channel and writes the snapshot.
- **FR-8:** A supplied inactive/missing channel returns a validation-style error
  (`VALIDATION_ERROR` / `PAYMENT_CHANNEL_NOT_FOUND`) and rolls back the order.
- **FR-9:** `orders.payment_channel` is a JSONB snapshot; `orders.payment_channel_id`
  is the nullable FK for admin filtering. The snapshot is the display source of
  truth.
- **FR-10:** `payment_scheme` still decides `dp_amount` and `remaining_amount`.
  A channel can be used with either scheme.
- **FR-11:** `lookup_order()` returns the channel snapshot and the amounts, but
  still no customer PII.
- **FR-12:** The admin invoice prints `Skema: …` and `Metode: …`; the QRIS image
  is not embedded in the printable sheet, only its label/URL.
- **FR-13:** WhatsApp templates gain `{{metode_pembayaran}}` and
  `{{instruksi_pembayaran}}`; QRIS templates may also use `{{qris_url}}`.
  Existing `{{akun_bank}}` remains a legacy alias for active bank channels.
- **FR-14:** A "payment_instructions" message template is offered when an order
  has a channel and still needs payment.
- **FR-15:** The admin **Bank** tab becomes **Pembayaran**. Existing bank fields
  remain available under the `BANK` kind.
- **FR-16:** A frontend-first deploy is safe: if `payment_channels` is missing,
  the storefront keeps the current `bank_accounts` read; the admin shows a
  migration note and keeps the Bank form.
- **FR-17:** A database-first deploy is safe: old clients send no channel and
  keep working; new columns are nullable.
- **FR-18:** Existing orders keep `payment_channel = null`; no backfill guesses
  which channel an old buyer used.

## 7. Proposed data model

### `public.payment_channels`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `kind` | text | `BANK`, `QRIS`, `EWALLET` |
| `provider` | text | `BCA`, `Mandiri`, `GoPay`, `QRIS` |
| `label` | text | Display name, e.g. `BCA Budi` |
| `account_number` | text null | Bank/e-wallet number |
| `account_holder_name` | text null | Required for bank/e-wallet |
| `qr_object_path` | text null | Public-bucket object path |
| `qr_image_url` | text null | Public image, required for QRIS |
| `instructions` | text null | Short buyer-facing note |
| `is_active` | boolean | Public visibility |
| `sort_order` | integer | Checkout order |
| `created_at` / `updated_at` | timestamptz | |

Suggested constraints: kind-specific required fields; one active QRIS; maximum
10 total channels; `http(s)` QRIS URL; trimmed length limits matching the panel.

### `public.orders`

| Column | Type | Notes |
|---|---|---|
| `payment_channel_id` | uuid null | FK to `payment_channels`, `on delete set null` |
| `payment_channel` | jsonb null | Public snapshot shown at order time |

Snapshot shape:

```json
{
  "id": "…",
  "kind": "BANK",
  "provider": "BCA",
  "label": "BCA Budi",
  "account_number": "1234567890",
  "account_holder_name": "Budi",
  "qr_image_url": null,
  "instructions": "Transfer sesuai nominal."
}
```

### `public.trip_settings`

- `default_payment_channel uuid null` → `payment_channels(id)`, `on delete set
  null`.
- Null means “first active channel”; it is not an error.

### Deferred: proof upload

If D1 includes upload, add `order_payment_proofs` (order id, channel id, private
object path, MIME, byte size, review status, uploaded/reviewed timestamps and
admin id) plus a private bucket. Do not add this table in Phase 1 by default.

## 8. Security and RLS

- `payment_channels`: `select` for `anon`/`authenticated` only when
  `is_active`; `select` for `is_admin()` includes inactive rows. No client
  `insert`/`update`/`delete`.
- All writes go through `SECURITY DEFINER` admin RPCs using `assert_admin()`.
- `orders.payment_channel` is a public-invoice snapshot: no internal notes, no
  customer PII.
- `lookup_order()` returns the snapshot only after code + phone match.
- QRIS images live in a public read bucket because buyers must see them. Uploads
  are admin-only and size/MIME checked.
- Proof files, if added, stay private and are accessible only through a
  lookup-gated RPC or an admin policy.

## 9. Surface impact

### Checkout (`index.html` + `js/app.js`)
- Add the **Metode Pembayaran** section under the scheme selector.
- Render bank/QRIS/e-wallet cards from one normalized channel list.
- Keep `payment_scheme` selection independent.
- Add `payment_channel_id` to the order payload.
- Preserve the selected channel across cart re-renders; clear it when the cart is
  emptied.

### Admin (`admin.html` + `js/admin.js`)
- Rename **Bank** → **Pembayaran**; add a kind selector and conditional fields.
- Add QRIS image upload/preview and e-wallet provider/number fields.
- Add active toggle, order controls and default-channel selector.
- Show `Metode: …` in order rows and invoices.
- Keep manual confirmation buttons unchanged.

### Lookup (`cek.html` + `js/cek.js`)
- Render a payment card with copy actions and QRIS image.
- Show amount due for the order's scheme/settlement state.
- Hide the card when the order has no channel.

### Invoice and WhatsApp
- Invoice rows: `Skema: DP 50%` and `Metode: BCA · 1234567890 · a.n. Budi`.
- QRIS invoice row: `Metode: QRIS` plus the image link in the shared text.
- Templates: `{{metode_pembayaran}}`, `{{instruksi_pembayaran}}`,
  `{{qris_url}}`; keep `{{akun_bank}}` for old templates.

## 10. Migration and compatibility

1. Create `payment_channels`, `orders.payment_channel_id`,
   `orders.payment_channel`, and `trip_settings.default_payment_channel`.
2. Backfill **only the ranked/visible** `bank_accounts` rows as active `BANK`
   channels; hidden rows become inactive. Preserve `selected_rank` order.
3. Map `selected_rank = 1` to the initial default channel if present.
4. Keep `bank_accounts` as a read-only legacy table for one release; new writes
   go to `payment_channels`.
5. Deploy SQL before the frontend. A frontend-first deploy falls back to the
   current bank read and keeps the Bank tab operational.
6. Old orders remain `payment_channel = null`; invoices omit the method row.

## 11. Success metrics

- 100% of new orders have a channel snapshot when at least one active channel
  exists.
- Invoice, admin row and `cek.html` show the same channel label for the same
  order.
- Admin can add a QRIS or e-wallet channel in under two minutes without SQL.
- No increase in checkout abandonment after the new selection step.
- Fewer WhatsApp questions asking “transfer ke rekening mana?”.

## 12. Accepted decisions (2026-12-25)

### D1 — Is proof upload in Phase 1?
**Accepted: no.** Use WhatsApp proof for Phase 1; design the private upload
path for Phase 1.1. Including it now adds a private bucket, a lookup-gated signed
upload URL, a review state and more tests.

### D2 — Is `orders.payment_channel` a JSON snapshot?
**Accepted: yes.** Store the public instructions as JSONB plus
`payment_channel_id`. A text-only label cannot reproduce an old account number
after an admin edit.

### D3 — Does `payment_channels` replace `bank_accounts`?
**Accepted: yes, after a one-release compatibility window.** Backfill visible
banks, stop writing `bank_accounts`, and remove it later. Keeping two editable
sources will drift.

### D4 — Where does the QRIS image live?
**Accepted:** admin upload to a public `payment-assets` bucket. Accept
PNG/JPEG/WebP up to 2 MB, store the public URL in `payment_channels`. Pasting an
external URL is a fallback, not the primary flow.

### D5 — Is the default store-wide or per-trip?
**Accepted: store-wide**, matching the current bank-account roster. It lives
on `trip_settings` because that is the settings singleton; a per-trip override is
a later feature.

### D6 — Limits and admin tab shape
**Accepted:** maximum 10 channels, at most one active QRIS, and rename the
existing **Bank** tab to **Pembayaran** rather than adding a second payment tab.
Keep the old DOM ids (`panel-bank`, `bank-form`) temporarily if that keeps the
deploy/tests simpler.

Implementation details: `plan-payment-channels.md`.

## 13. Phase 1.1 candidates

- Buyer proof upload with private storage and admin review.
- Payment-channel filter in the order list.
- Per-trip default channel or per-trip channel roster.
- QRIS download/share button and merchant-name verification helper.
- Channel-level instructions per scheme (`DP` vs `FULL`).
