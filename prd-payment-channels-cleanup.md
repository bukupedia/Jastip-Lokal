# PRD — 0.39.0: Retire `bank_accounts`

**Status:** Draft for review · **Date:** 2026-12-26 · **Scope:** design only; no code or SQL in this step
**Predecessor:** [prd-payment-channels.md](prd-payment-channels.md) decision **D3**
**Plan:** [plan-payment-channels-cleanup.md](plan-payment-channels-cleanup.md)

## 1. Summary

0.38.0 made `payment_channels` the buyer-facing destination (BANK, QRIS,
EWALLET) and kept `bank_accounts` alive as a one-release compatibility layer:
the storefront falls back to it only when the channel read fails, and the old
**Bank** tab still edits it. 0.39.0 finishes **D3**: make the order snapshot the
only payment context the admin uses, keep the old template tokens as aliases for
one more release, move the demo seed to channels, then drop the legacy table,
tab and fallback paths.

This is **not a pure deletion release**. A pre-flight audit found three gaps
that must ship first, or the drop breaks the admin and fresh environments:

1. the admin order select never loads `orders.payment_channel`, so the panel
   cannot show, print or message the destination the buyer chose;
2. `buildContactLink()` fills only the legacy `akun_bank*` tokens and never the
   new `metode_pembayaran` / `instruksi_pembayaran` / `qris_url` tokens;
3. `seed.sql` seeds `bank_accounts` and zero `payment_channels`, so a fresh dev
   database has no buyer-visible destination at all.

The buyer surfaces verified in 0.38 (storefront checkout, `cek.html`) read the
channel or the snapshot already. The breakage is admin-side and dev-side.

## 2. Current state (audited 2026-12-26, `main` at `389328b`)

| Surface | Reads the channel? | Status |
|---|---|---|
| Storefront `fetchPaymentChannels()` / `renderPaymentChannels()` | yes, prefers channels | ✅ |
| Storefront success message (`buildOrderConfirmationLink()`) | yes, `order.paymentChannel` | ✅ |
| `cek.html` (`lookup_order()` payload) | yes, `order.payment_channel` | ✅ |
| Admin order rows (`ORDER_SELECT_BASE`, `js/admin.js`) | **no** `payment_channel` / `payment_channel_id` | ❌ |
| Admin WhatsApp (`buildContactLink()`) | fills `akun_bank*` from `AdminStore.bankAccounts` only | ❌ |
| Admin invoice model (`invoiceSummary()` via `openInvoice()`) | no snapshot on the row, so no `Metode:` | ❌ |
| Admin invoice sheet (`buildInvoiceNode()`) | prints `Skema:` only, even when the model has a channel | ⚠️ |
| Buyer invoice sheet (`cek.js` `buildInvoiceSheet()`) | same: `Skema:` only | ⚠️ |
| Admin **Bank** tab | still visible and writable on a 0.38 DB; edits are invisible to buyers | ❌ drift |
| `seed.sql` | 3 banks, 0 channels; schema backfill runs before seed | ❌ |
| `reset-demo.sql` | clears banks, not channels | ❌ |
| `tests/db.test.mjs` | replays `0.38.0` after `schema.sql`; `0.38.0` grants/reads `bank_accounts`; table count asserts 14 including it | ❌ |
| Docs (`README.md`, `AGENTS.md`) | describe the Bank tab/table as current | ⚠️ |

Consequences if the table is dropped first:

- `messageTemplateApplies()` refuses `payment_instructions` without
  `order.payment_channel`, so the only channel-aware template never appears.
- The `akun_bank*` tokens keep rendering `rekening admin`, and the three default
  templates that use them (`confirmed`, `payment_reminder`,
  `remaining_balance`) stop naming a destination.
- Admin invoices and shares cannot say where to pay.
- A fresh `schema.sql` + `seed.sql` database sells nothing: buyers see the
  "admin belum mengaktifkan metode pembayaran" empty state.

## 3. Problem

Two editable sources drift, and the one the buyers actually use is not the one
the panel still shows. The legacy table is now dead data for buyers but live
data for admin messages, so dropping it before the snapshot is wired is a
functional regression, not a cleanup.

## 4. Goals

- **G1** The admin panel reads the order's payment channel snapshot and uses it
  in rows, printed invoices and WhatsApp messages.
- **G2** Saved template overrides that use `{{akun_bank*}}` keep working through
  0.39.0; removal gets its own release.
- **G3** A fresh demo database is channel-first and has a working checkout
  destination.
- **G4** The table removal is lossless, guarded and idempotent, including for a
  project that added a bank after 0.38.
- **G5** One payment tab in the admin, labelled **Pembayaran**.
- **G6** The DB and web suites prove the migration, the alias behaviour and the
  absence of legacy paths.

## 5. Non-goals

- No change to `public.payment_channels`, `orders.payment_channel`,
  `orders.payment_channel_id` or `trip_settings.default_payment_channel`.
- No payment gateway, webhook, proof upload or automatic verification.
- No per-trip channel defaults (D5 stays store-wide).
- No rewrite of historical migration *behaviour*; only absence guards so the
  files stay replayable after the table is gone.
- No removal of the `akun_bank*` tokens in 0.39.0 (target: 0.40.0).
- No admin re-theme; the panel keeps its fixed functional palette.

## 6. Requirements

### Workstream 1 — Wire the admin

- **R1.1** Add `payment_channel, payment_channel_id` to the order read as an
  optional pair, like tracking/trip/fees/settlement. A pre-0.38 database must
  still list orders (fallback on `42703` / `PGRST204`), and the capability is
  tri-state so a network blip cannot hide the feature.
- **R1.2** The fallback walk-back must not grow into a Cartesian product.
  Six optional pairs already cost up to 32 sequential requests on an old
  database; a seventh would make 64. Cap it with an ordered newest-first drop
  list (at most 8 requests).
- **R1.3** `buildContactLink()` fills `metode_pembayaran`,
  `instruksi_pembayaran` and `qris_url` from `order.payment_channel`. Absent
  values use `—`, except the legacy `akun_bank` fallback (`rekening admin`).
- **R1.4** `payment_instructions` is offered in `Pesan lain…` for a live order
  with a snapshot and something to pay. It already is in
  `ORDER_MESSAGE_TEMPLATE_IDS`; it only needs the row data and the token values.
- **R1.5** The admin invoice sheet prints `Metode:` from
  `summary.paymentChannelText` (and, for QRIS, the image URL as text). The
  share text already does this via `invoiceText()`.
- **R1.6** While the legacy tab still exists, hide the **Bank** tab by default
  and show it only when the settings read has succeeded and
  `supportsPaymentChannel()` is false (a confirmed pre-0.38 database). If Bank
  was the active tab, move to **Metode/Pembayaran**. This is transitional; WS4
  deletes the tab.
- **R1.7** A pre-0.38 database keeps today's behaviour: no channel pair, Bank
  tab visible, no crash.

### Workstream 2 — Keep aliases

- **R2.1** `akun_bank`, `akun_bank_1`, `akun_bank_2` stay in `MESSAGE_TOKENS`
  with a "legacy alias" label.
- **R2.2** They are filled from the order snapshot:
  `akun_bank` = formatted channel, or `rekening admin` when the order has no
  snapshot; `akun_bank_1` = formatted channel or empty; `akun_bank_2` = empty,
  because an order now has exactly one destination.
- **R2.3** `unknownMessageTokens()` still accepts them, so an admin can save a
  template that uses the old tokens.
- **R2.4** The semantic change (up to two selected banks → one per order) is
  called out in the changelog and docs.
- **R2.5** 0.40.0 exit criteria: rewrite stored
  `trip_settings.message_templates` bodies to the channel tokens, then remove
  the aliases in a separate migration.

### Workstream 3 — Seed, migration and guard

- **R3.1** `seed.sql` inserts `payment_channels` with fixed ids, all three
  kinds, a default, and no `bank_accounts`. The seeded template override that
  uses `{{akun_bank}}` stays, as a live alias test.
- **R3.2** `reset-demo.sql` clears `payment_channels` (and the default) instead
  of banks.
- **R3.3** `0.39.0-retire-bank-accounts.sql` copies any bank row whose id is not
  already a channel (0.38 mapping, `selected_rank` → active), verifies the copy,
  then drops `admin_set_bank_selection()`, the triggers/functions and the table.
  It is idempotent and refuses to run before 0.38.
- **R3.4** `schema.sql` stops creating every bank object (table, indexes,
  constraints, limit/delete-guard functions and triggers, policies, grants,
  `admin_set_bank_selection()`, and the bank→channel backfill block).
- **R3.5** `0.38.0-payment-channels.sql` gains `to_regclass` guards around its
  bank grants and backfill, so the db suite can keep replaying it on a 0.39
  schema.
- **R3.6** The release checklist includes a data dump of `bank_accounts` before
  the migration runs.

### Workstream 4 — Retire the UI and SQL surface

- **R4.1** Remove the admin **Bank** tab, form, list, API calls, store slice,
  probe flag, error strings and event wiring.
- **R4.2** Remove the storefront `#checkout-banks` block,
  `fetchBankAccounts()`, `renderBankAccounts()`, the `bankAccounts` store slice
  and the bank branch in the success message.
- **R4.3** Remove `formatBankAccount()` / `formatBankAccounts()` from
  `config.js`; the alias uses `formatPaymentChannel()`.
- **R4.4** Rename the **Metode** tab label to **Pembayaran**. Keep the
  `tab-metode` / `panel-metode` ids, and keep “Metode Pembayaran” in the panel
  headings, checkout legend, `cek.html` and templates.
- **R4.5** No `bank_accounts` reference remains outside historical migration
  files and the tests that assert the drop.
- **R4.6** `README.md`, `AGENTS.md` and `CHANGELOG.md` describe one payment tab
  and no legacy table; the RLS summary loses the `bank_accounts` row.

## 7. Decisions

| # | Decision | Rationale |
|---|---|---|
| **D39.1** | Drop the table in 0.39.0, one release after 0.38 | The compatibility window D3 asked for has elapsed; 0.38 is live and all buyer paths already prefer channels |
| **D39.2** | Migrate unmigrated bank rows instead of refusing | Admins could still add banks through the visible Bank tab after 0.38; refusing would block them, copying is lossless and uses the same mapping |
| **D39.3** | Guard `0.38.0` with `to_regclass` rather than stub the table in the test | Keeps every migration actually replayable, which is the repo's documented contract |
| **D39.4** | Keep `akun_bank*` as snapshot-backed aliases through 0.39 | Saved overrides are real data; a same-release rewrite is riskier than one more alias release |
| **D39.5** | Printed invoices get one `Metode:` row; long instructions stay in WhatsApp/`invoiceText` | A bill should name the destination without turning into a chat message |
| **D39.6** | Keep `tab-metode` / `panel-metode` ids; change only the label | Same reasoning as D6 in 0.38; avoids a DOM/test churn for a copy change |
| **D39.7** | Seed an **inactive** QRIS row with a placeholder URL | Exercises the QRIS shape without showing a broken image to buyers |
| **D39.8** | `akun_bank_2` becomes empty | One destination per order; keeping a fake second value would be wrong |

## 8. Acceptance criteria

- `supabase/schema.sql`, `supabase/seed.sql`, `supabase/reset-demo.sql`,
  `index.html`, `admin.html` and `js/*` contain no live `bank_accounts` path.
- `npm test` passes, including the new 0.39 migration test and the alias tests.
- On staging, the panel has one payment tab (**Pembayaran**), no **Bank** tab,
  the Metode panel headings still read “Metode Pembayaran”, and an order with a
  snapshot offers **Instruksi pembayaran**.
- The generated message names the order's channel; the printed invoice shows
  `Metode:`; the buyer pages are unchanged.
- A fresh `schema.sql` + `seed.sql` produces a demo with active channels and no
  errors; `reset-demo.sql` followed by the seed restores them.
- The 0.39 migration is re-runnable and a second run changes nothing.
- A pre-0.38 database still lists orders and shows the migration note; it does
  not silently lose the payment editor into a dead tab (the 0.39 frontend is
  documented as requiring 0.38).

## 9. Risks

| Risk | Mitigation |
|---|---|
| A bank added after 0.38 is lost | Migration re-copies unmigrated ids; CSV dump in the checklist |
| Historical `0.38.0` replay fails after the drop | `to_regclass` guards; db suite asserts the replay is a no-op |
| 0.39 frontend lands on a 0.37 database | Documented deploy order; Metode tab shows the 0.38.0 note; Bank tab is gone, so apply SQL first |
| Aliases silently read as “two accounts” | `akun_bank_2` is empty and the docs/changelog say one destination per order |
| Migration deadlocks or blocks live traffic | Drop is `ACCESS EXCLUSIVE` but instant on a small table; run in a maintenance window like other schema deltas |
| Two tabs remain because WS1's hide is confused with WS4's removal | WS4 deletes the tab; WS1's hide is a one-release stopgap and is covered by a test |

## 10. Open questions

1. Seed the QRIS placeholder, or leave QRIS to the DB suite only?
2. In 0.40, rewrite `akun_bank_2` to nothing or map it to `metode_pembayaran`?
   The recommended answer is “nothing”, because a second destination does not
   exist per order.
3. Should printed invoices include `instruksi_pembayaran`, or only `Metode:`?
   The recommendation is `Metode:` plus the QRIS URL, nothing longer.
