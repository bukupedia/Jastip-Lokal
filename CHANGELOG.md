# Changelog

All notable changes to **Jastip Lokal Indonesia** are documented here.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Versions track the build phases: the minor number moves when a phase lands, and
`0.x` means the site is not yet deployed against a production Supabase project.

## [Unreleased]

### Changed

- **"Aturan Main" is now "Syarat & Ketentuan" in the UI.** The admin Setting
  tab label (`Syarat & Ketentuan (Aturan Main)` → **Syarat & Ketentuan**), its
  placeholder, the storefront consent line and `#terms-dialog` title, and the
  agreement error messages all use the new wording. The default terms opening
  sentence in `supabase/schema.sql` and the `0.33.0` delta now reads
  "…menyetujui Syarat & Ketentuan berikut.". The `0.17.0`/`0.33.0` migration
  *old-default* comparison strings deliberately keep "aturan main" — they must
  match what an older database stored. Frontend copy plus default copy only: no
  column or RPC change. An existing project can update its live row in the SQL
  editor (this changes `termsVersion()`, so buyers accept the wording again on
  their next checkout):

  ```sql
  update public.trip_settings
  set terms_text = replace(
        terms_text,
        'menyetujui aturan main berikut',
        'menyetujui Syarat & Ketentuan berikut')
  where id = 1
    and terms_text like '%menyetujui aturan main berikut%';
  ```

- **The DP/FULL choice is labelled "Skema Pembayaran".** `Metode Pembayaran` is
  reserved for the actual payment channel (bank transfer, QRIS, e-wallet), added
  in 0.38.0. The storefront checkout legend, the banner stat, the admin Trip
  form's default select, the per-order scheme dialog (title, save button, notes,
  toasts and `SCHEME_LOCKED` message) and the printed invoices (`Skema: …`) now
  read **Skema pembayaran** / **Skema pembayaran default** / **Simpan skema**.
  Frontend copy only: the column is still `default_payment_scheme` and the RPC
  still takes `payment_scheme`, so no migration.

- **The Pesanan trip filter is a searchable combobox (0.34.0).** The search
  input now lives inside the dropdown panel instead of sitting above the
  `<select>`, Select2-style: clicking **Trip** opens a panel with an
  auto-focused search box, **Semua trip** stays the first row (no `----------`
  separator), and typing narrows the list live. The narrowing is instant and
  local, then a 300 ms debounce refreshes the page through the existing
  `admin_list_trips()` search; a pre-0.22 database keeps the local filter over
  its unbounded `trips` read and never calls the missing RPC. The native
  `<select>` stays in the DOM as the hidden value holder, so
  `renderOrderQuery()`, `clearSensitive()` and the single `change` listener
  keep working unchanged. Click-outside and `Escape` close the panel;
  `ArrowUp`/`ArrowDown`/`Enter` move and choose the highlighted row. Frontend
  only — no migration. `tests/regression.test.mjs` now parses the panel and
  runs `AdminUI` in jsdom to cover the live filter, the empty state and the
  "keep the selected trip" rule.

- **Settlement-aware terms (0.33.0).** The buyer-facing
  `trip_settings.terms_text` default now states the 1x24-hour remaining-balance
  deadline, the `DP hangus` / item-becomes-admin's-property rule for a missed
  settlement, the no-settlement/no-shipping guard and its audited override,
  additional fees and the frozen total after `Lunas`, the Rp 10.000 / 5%
  price-change threshold, the out-of-stock refund, the unboxing video rule, the
  7-day / 2x24-hour self-pickup split, and a short privacy note. `schema.sql`
  seeds the new text (4,913 characters, inside the 5,000-character CHECK).
  Apply `supabase/migrations/0.33.0-terms-settlement-update.sql` to an existing
  project: it updates `terms_text` only while the row still matches the old
  default (whitespace-normalised, so the live CRLF copy matches) and leaves a
  customized or blank row alone.

### Removed

- **The legacy `bank_accounts` roster is gone (0.39.0).** 0.38.0 copied it into
  `payment_channels` and kept the table as a one-release compatibility layer;
  this release finishes the swap. `supabase/migrations/0.39.0-retire-bank-accounts.sql`
  copies any bank row whose id is not already a channel, promotes the former
  rank 1 to `trip_settings.default_payment_channel` only when no default exists,
  then drops `admin_set_bank_selection()`, the table (with its indexes, policies,
  grants and triggers) and the limit/delete-guard helpers. `schema.sql` no
  longer creates any of it, and the `0.38.0` backfill is now guarded by
  `to_regclass()` so that file stays replayable. The admin **Bank** tab and its
  form/list/handlers are deleted — **Metode** is the only destination editor;
  the storefront checkout renders `payment_channels` only (bank, e-wallet,
  QRIS), sends `payment_channel_id`, and its success panel and invoices read the
  order's `payment_channel` snapshot. For one release the `{{akun_bank}}`,
  `{{akun_bank_1}}` and `{{akun_bank_2}}` tokens still resolved from that
  snapshot, so saved message overrides kept working; 0.40.0 removed them (see
  below). The demo seed and `reset-demo.sql` swap the bank rows for channels
  (two active banks,
  an inactive e-wallet and an inactive QRIS) and clear
  `default_payment_channel` before deleting. Apply the 0.39.0 delta after
  0.38.0/0.38.1 and **before** deploying the frontend: this one is not
  frontend-first-safe, because the new panel and storefront no longer read the
  old table. Existing projects keep every account through the copy step; the
  only loss is the two-slot `selected_rank` model, which channels already
  replaced with `is_active` + `sort_order`.

- **The `{{akun_bank}}` template tokens are gone (0.40.0).** Staging carries no
  real trips, products, orders or customers, so the compatibility window 0.39.0
  opened protects nothing. `legacyBankTokens()` is deleted, the three tokens are
  out of `MESSAGE_TOKENS`, and the `confirmed`, `payment_reminder` and
  `remaining_balance` defaults say `{{metode_pembayaran}}` instead. The panel now
  fills only `{{metode_pembayaran}}` (the order's formatted snapshot, `—` when
  it has none), `{{instruksi_pembayaran}}` (`paymentChannelInstructions()`) and
  `{{qris_url}}` (the QR image link, `—` for bank and e-wallet orders); the demo
  seed's override uses the same token. `renderMessageTemplate()` leaves an
  unknown token visible on purpose, so
  `supabase/migrations/0.40.0-message-token-rename.sql` rewrites the saved
  `trip_settings.message_templates` overrides: `{{akun_bank}}` and
  `{{akun_bank_1}}` become `{{metode_pembayaran}}`, `{{akun_bank_2}}` (always
  empty) is deleted, spacing inside the braces is tolerated, non-string values
  are skipped and a row with nothing to rewrite is not touched. Run it before
  deploying — a saved override that still names an old token would otherwise
  print the placeholder literally in a buyer's chat, and the panel now refuses
  to save one.

### Added

- **Checkout, the success screen and `cek.html` act on the payment method
  (0.41.0).** A bank row keeps its **Salin** button (copies
  `BCA 1234567890 a.n. …`); an e-wallet row copies just the number and answers
  **Nomor e-wallet disalin.**; a QRIS row offers **Unduh QRIS** instead of a
  copy button. The download fetches the bucket image as a Blob — the
  `payment-assets` bucket is cross-origin, where the `download` attribute on a
  remote URL is ignored — and saves it as `qris-<label>.<ext>`; a failed fetch
  opens the image in a new tab, and a blocked popup is reported rather than
  silently doing nothing. The work lives in `downloadQrImage()` and
  `copyTextToClipboard()` in `js/config.js`, so three surfaces behave the same:
  the checkout card, the new **Metode pembayaran** block on the success screen
  (a buyer who closed the WhatsApp chat still knows where to pay) and the
  destination card on `cek.html` (the invoice prints the QR URL, which nobody
  scans). Frontend only: no column, no RPC, no migration. The CSP needs no
  change — `connect-src https://*.supabase.co` already allows the fetch and an
  anchor download is not a CSP-governed subresource.

- **Payment channels: bank transfer, static QRIS and e-wallet (0.38.0).**
  `public.payment_channels` is the admin-managed list of destinations the buyer
  can pay to. It replaces the two-slot `bank_accounts` selection with one
  ordered, active/inactive list; the old table stays read-only for one release
  and its visible rows are copied in once. Buyers see active rows only, through
  RLS; every write goes through `admin_save_payment_channel()`,
  `admin_set_payment_channel_active()`, `admin_delete_payment_channel()` and
  `admin_set_default_payment_channel()` (all admin-only). `trip_settings.
  default_payment_channel` is the checkout preselect, and `submit_jastip_order()`
  accepts `payment_channel_id`, falling back to the active default and then the
  first active row. The order stores an immutable `payment_channel` jsonb
  snapshot next to `payment_channel_id`, so an old invoice keeps the account
  number it showed even if the admin later edits or deletes the row.
  `lookup_order()` returns the same public snapshot after code + phone match
  and still no customer PII. Static QRIS images live in the public
  `payment-assets` bucket (`0.38.1`); the admin panel has a new **Metode** tab
  with the form, list and default selector, the buyer checkout renders the
  radio cards with copy buttons, and `cek.html` prints the destination on the
  invoice. Apply `supabase/migrations/0.38.0-payment-channels.sql` then
  `0.38.1-payment-assets-storage.sql` before the frontend; a pre-0.38 project
  falls back to the legacy bank list and hides the admin tab. `npm test` covers
  the channel RPCs, active-only RLS, the default rule and the order snapshot.

- **Per-trip timezone snapshots (0.37.0).** `trips.timezone` is now the
  authoritative display zone for the active trip and its orders; the Trip tab
  and **Mulai trip baru** dialog carry the zone select, while Setting keeps
  `admin_timezone` as a pre-0.37 compatibility mirror. `submit_jastip_order()`
  snapshots the active trip's zone into `orders.trip_timezone` and uses it for
  the order-code date prefix, so an old order keeps the zone it was created in
  after a later trip changes. `safe_timezone()` is the read fallback
  (`Asia/Jakarta`) and `require_timezone()` the write gate (`22023` for an
  unknown zone). A compatibility trigger mirrors a legacy direct
  `trip_settings.admin_timezone` write into the active trip without rewriting
  history. The admin panel formats trip lists, order rows, dashboard dates,
  invoices and close-date hints in the row's zone; `cek.html` prefers the
  lookup payload's `trip_timezone` and falls back to `admin_timezone`.
  `admin_save_trip()` and `admin_start_trip()` accept the new `timezone` /
  `p_timezone` argument, gated in the panel on a column probe so a pre-0.37
  database keeps working. Apply
  `supabase/migrations/0.37.0-trip-timezone-snapshot.sql` before the frontend.
  `npm test` covers the snapshot, legacy mirror, order-code prefix, lookup
  fallback and zone-aware formatting, and the DB suite re-runs the delta.

- **`lookup_order()` rate limiting (0.36.0).** The public lookup now keeps a
  sliding-window attempt per normalized phone (plus a best-effort hashed IP) in
  the private `lookup_attempts` table; `lookup_rate_config` holds the per-install
  hash seed and the tunable limits (default 20 phone / 100 IP per 15 minutes,
  24 h retention). Keys are `hashtextextended()` hashes — no raw phone, IP or
  code — and clients have no grants on either table. The guard locks per phone
  then per IP, prunes that key's expired rows, and checks **before** the order
  query, so an over-limit caller never reaches `orders`. A successful lookup
  clears the phone's window. Over-limit answers are `PT429` / `RATE_LIMITED`
  (HTTP 429 via PostgREST) with `retry_after_seconds` in the JSON detail; there
  is no `pg_sleep`. `cek.html` shows an accessible amber countdown, disables the
  submit, keeps the typed values and never retries in a loop; editing the phone
  clears the client timer. Apply
  `supabase/migrations/0.36.0-lookup-rate-limit.sql` before the frontend;
  frontend-first is safe.

- **Admin "Ringkasan" dashboard (0.35.0).** `public.admin_dashboard(p_trip_id)`
  is a read-only, admin-only aggregate for a new first tab: awaiting payment
  (count + Rp), balance due (count + Rp) with `outstanding_total`, all seven
  status counts, payment aging past `pending_dp_expiry_minutes` (both DP and
  FULL `PENDING_DP`), live-catalogue out-of-stock/low-stock (threshold 3) and
  the latest 8 order events.
  `p_trip_id` scopes orders/events to one trip; stock is always the active
  catalogue. Money is split so a `PENDING_DP` order is not counted twice. The
  tab probes the RPC, shows `tpl-dashboard-note` and lands on Pesanan on a
  pre-0.35 project, and refreshes via its own button/scope/stale rule. Apply
  `supabase/migrations/0.35.0-admin-dashboard.sql`; frontend-first is safe.

- **Automated database regression suite and CI (dev-only).** `tests/db.test.mjs`
  boots PGlite (PostgreSQL in WASM), creates the `anon`/`authenticated`/
  `service_role` roles plus a stub `auth.users`/`auth.uid()`, applies the real
  `supabase/schema.sql` twice, and drives the RPCs by role-switching and a
  `test.uid` GUC. It covers schema idempotency on a populated database, the RLS
  matrix, server-side pricing and quota deduction, forward-only status moves and
  quota compensation, `Tandai lunas` + the frozen-amount trigger + the unpaid
  Dikirim guard, fees/invoice totals, both receipt types, and `lookup_order()`
  returning no customer PII. `npm test` now runs the browser suite
  (`test:web`) and this one (`test:db`), and `.github/workflows/test.yml` runs
  `npm ci && npm test` on every push to `main` and on pull requests (pinned to
  `actions/checkout@v7` / `actions/setup-node@v7`, Node 24 runtime, on Node 22).
  Writing it
  exposed a real bug: re-running `schema.sql` on a project that already held
  `SETTLEMENT`/`UNPAID_SHIP`/`PURCHASE_RECEIPT` audit rows failed because the
  intermediate 0.26.0 `order_edits_kind_chk` was re-added with a plain
  `ADD CONSTRAINT`. That constraint is now added `NOT VALID` (the final
  constraint still lists every kind and is validated), so a re-run never
  re-checks history. No frontend or production-SQL behaviour changed otherwise.

- **Comprehensive demo seed and a demo reset (dev-only).** `supabase/seed.sql`
  now builds a full showcase dataset: five trips (active Bali/WITA, upcoming
  Tokyo/JST, closed Kupang/WIT, archived Bandung/WIB, archived Surabaya/WIB),
  21 products across all four categories with full/low/sold-out quotas and
  active/archived rows, and 12 orders covering every status, FULL and DP
  schemes, settled and unsettled balances, regular and manual couriers,
  tracking, additional fees, all eight `order_edits` kinds, status events,
  terms consent and both receipt types. The new `supabase/reset-demo.sql`
  clears app/demo rows in dependency order (including the bank-rank guard)
  while leaving `auth.users` and `public.admins` untouched, so the staging
  accounts survive. The seed is idempotent: it upserts trips/products/settings,
  replaces only its own orders by fixed id, and tolerates a missing staging
  admin account. `npm test` now checks the seed covers every status/feature and
  that neither file touches the auth roster.

- **Crimson and Forest colour presets.** The Tampilan palette now offers eight
  presets instead of six: `crimson` (rich ruby red, distinct from earthy
  terracotta and purple-leaning berry) and `forest` (botanical green, distinct
  from blue-leaning teal) join the existing set. Both are full 50–900 ramps
  inside the `branding` jsonb, so no migration is needed. The swatch grid is
  `grid-cols-2 sm:grid-cols-4` (2×4 / 4×2) and every preset's `500`/`600`/`700`
  still clears AA contrast for white text.

- **Tandai lunas and the Dikirim payment guard (0.32.0).** Settlement is a
  money event, not a workflow status: `orders.settled_at` / `orders.settled_by`
  record when and by whom the remaining balance was collected, `dp_amount`
  still records the deposit, and `remaining_amount` stays the billed balance.
  A new admin-only, audited `admin_settle_order(p_order_id)` writes one
  `order_edits` row of kind `SETTLEMENT`; it is idempotent, refuses
  `PENDING_DP` (`PAYMENT_PENDING`) and `CANCELLED` (`ORDER_FINAL`), and is
  allowed on an archived trip because it only records money already received.
  A `freeze_settled_amounts()` trigger refuses any later change to
  `total_amount` / `dp_amount` / `remaining_amount` once settled
  (`ORDER_SETTLED`), so an item or fee edit cannot move a bill the buyer has
  already paid. `apply_order_status()` refuses `SHIPPED` on a DP order with
  `remaining_amount > 0` unless the caller passes `p_allow_unpaid = true`; the
  override is recorded as an `UNPAID_SHIP` audit row. `admin_set_order_status()`
  gains the same fifth argument, and `release_expired_orders()` still resolves
  to the new signature. The admin row shows a `Belum bayar` / `Belum lunas` /
  `Lunas` badge and a **Tandai lunas** action only while a balance is due; the
  shipping dialog explains the balance and carries the explicit
  *Kirim tanpa pelunasan* checkbox. The buyer page (`cek.html`) shows the same
  badge and a `Lunas pada …` line, hides the `Sisa` row, prints the collected
  total, and the balance-reminder template stops being offered. `lookup_order()`
  returns `settled` / `settled_at` and still no customer PII. Apply
  `supabase/migrations/0.32.0-order-settlement.sql` before the frontend; a
  frontend-first deploy hides the settle action and the override behind the
  feature probe.
- **Tampilan polish and invoice branding (0.31.0).** The **Tampilan** tab is now
  grouped into *Identitas & SEO*, *Ikon & logo*, *Banner trip*, *Footer &
  invoice* and *Skema warna*, so a long form reads as five short ones on a
  phone. `Ikon banner trip` gains helper text (the `fa-solid fa-…` format, a
  link to the Font Awesome free-solid browser, and the fallback rule) plus seven
  quick-pick buttons (plane, train, car, ship, shopping bag, ticket, gift) that
  write into the same field. `Catatan bawah invoice` is a 500-character
  `<textarea>` stored inside the existing `branding` jsonb bundle — no
  migration — and rendered with `textContent` + `whitespace-pre-line` in the
  admin invoice, `cek.html` and `invoiceText()`; blank hides it. Older records
  without the key fall back to the built-in unboxing note.
- **Six colour presets (0.31.0).** `Amber` is gone (too close to Terracotta) and
  the palette is Teal (default), Terracotta, Navy, Berry, Indigo and Charcoal,
  shown as a 2×3 / 3×2 swatch grid built from `THEMES` rather than a `<select>`.
  Every preset's `500`/`600`/`700` stops still clear AA contrast against white.
  A stored `amber` resolves to `terracotta` through `THEME_ALIASES`, so an old
  record keeps a warm palette instead of snapping back to teal.
- **Branding, SEO meta and colour presets (0.30.0).** The admin gets a
  **Tampilan** tab that edits one `trip_settings.branding` jsonb bundle:
  `site_name`, `header_subtitle`, `title_template` (`{site}`/`{city}` tokens),
  `meta_description`, `meta_keywords` (optional, low SEO value), `header_icon`
  (Font Awesome) or `logo_url`, `banner_icon`, `banner_label`, `footer_brand`,
  and a `theme` preset. The storefront and `cek.html` paint the header, trip
  banner, footer, favicon, `<title>` and meta tags from it; a blank optional
  field hides that element (the footer brand included) while structural fields
  fall back to the built-in defaults. `normalizeBranding()` in `js/config.js`
  bounds and sanitises every field, including the Font Awesome class.
  `0.30.0-branding-theme.sql` adds the column, its object/size check and a
  backfill that only fills an empty bundle, so a re-run never overwrites edits.
- **Four curated colour presets (teal default, terracotta, amber, navy).** Each
  is a full Tailwind `brand` ramp with AA-contrast stops for white text on the
  buttons and banner gradient. Buyer pages map `brand-N` to
  `rgb(var(--brand-N) / <alpha-value>)`, so a preset is ten CSS variables;
  `applyTheme()` writes them plus `theme-color`, caches the resolved variables
  and an inline pre-paint script restores them on the next load. The admin panel
  keeps its fixed functional palette and previews the buyer theme inside the
  form.
- **Favicon with a safe fallback.** The uploaded logo becomes the favicon; with
  no logo, a generated letter-mark SVG in the preset colour is used. A logo URL
  is accepted only through `safeImageUrl()` (http/https); the Font Awesome icon
  is not rendered into a favicon.
- **Purchase receipts (`bukti/struk belanja`) on `Barang Dibeli`.**
  `0.27.0-order-purchase-receipts.sql` adds `order_purchase_receipts` (max 10
  per order) and the `admin_add_order_purchase_receipt()`,
  `admin_refresh_order_purchase_receipt()` and
  `admin_clear_order_purchase_receipt()` RPCs. Files go to the same private
  `order-receipts` bucket under `orders/<id>/purchases/`; only the metadata and a
  signed URL are stored. The admin panel adds a **Bukti belanja** dialog from
  `Barang Dibeli` onward with upload, view, refresh and remove. `cek.html` shows
  the live links (or "Bukti kedaluwarsa") and `lookup_order()` still returns no
  customer PII.
- **`Barang sudah dibeli` message points at the receipt page.** The default
  `purchased` template now carries `{{link_cek}}`, so the buyer can open the
  lookup page and see the uploaded receipts. The template is now offered in the
  row's `Pesan lain…` menu while the order is `Barang Dibeli`.
- **Produk filters and sort (0.28.0).** The Produk tab now filters on the server
  by category and stock (`Tersedia` / `Habis`) and searches the product name or
  store, with a debounced input. Sort choices cover newest/oldest, remaining quota,
  price and jastip fee, each ending with an `id` tiebreak so paging is stable.
  A stale response is discarded when the query changes mid-flight, and an empty
  filtered page says "Tidak ada produk yang cocok dengan filter." instead of
  claiming the catalogue is empty.
- **Manual courier options (0.29.0).** `Tanpa kurir (Ambil sendiri)` and
  `Tanpa kurir (Diantar langsung)` are ordinary `couriers` rows, added by
  `0.29.0-manual-couriers.sql` and by `schema.sql` (guarded so a full
  ten-courier list is skipped, not fatal). Checkout explains the selected option
  under the menu, and the admin tracking dialog pre-fills "Ambil sendiri" /
  "Diantar langsung" in the resi field so the `SHIPPED` guard passes without a
  fake tracking number. The migration appends a "6. Kurir tanpa kurir" section
  to `terms_text` only when the text is non-blank and does not already mention
  the pickup option; cleared terms stay cleared.

### Changed

- **All footer copy lives on `Tampilan → Footer & invoice` (0.31.1).**
  `Teks footer` (`trip_settings.footer_tagline`) moved off **Setting** so the
  live preview shows the second footer line the buyer actually sees, next to
  `Teks branding footer` and `Catatan bawah invoice`. The column did not move
  into the `branding` bundle and there is no migration: `saveBranding()` writes
  `{ branding, footer_tagline }` in one `update`, `readBrandingForm()` enforces
  the 200-character limit, and blank still stores `NULL` (hidden). The preview
  hides the line when it trims to nothing, exactly like
  `renderFooterTagline()`. **Setting** is now strictly operational: WhatsApp
  admin, timezone and the terms text.
- **The invoice heading follows `Nama situs` (0.31.0).** Both invoice builders
  and `invoiceText()` print `branding.site_name` (falling back to
  `Jastip Lokal`) with `Invoice pesanan` underneath, so a rebranded store no
  longer sends bills headed "Jastip Lokal". `cek.html` passes the branding
  bundle it already reads into `invoiceSummary()`, and repaints an invoice that
  was rendered before that read landed.
- **The invoice no longer prints the order status (0.31.0).** The bill shows
  items, fees and the `Dibayar`/`Sisa` totals only. A `CANCELLED` order keeps a
  small `Dibatalkan` badge (and a `DIBATALKAN — invoice ini tidak berlaku.`
  line in the shared text), because a voided invoice must not read as active.
- **An unusable icon class falls back instead of blocking the save (0.31.0).**
  The branding form used to reject a bad Font Awesome string; now it stores the
  sanitised value and the preview shows the default icon, which is what the
  helper text promises. The logo URL is still validated.
- **`Info biaya tambahan` follows the order's remaining work.** The template is
  no longer offered on `Dibatalkan`, and on `Selesai` it only appears while a
  balance is still owed. A finished, fully paid order has nothing left to
  remind the buyer about.

### Fixed

- **The legacy Setting timezone now hides on 0.37.0.** `setTimezoneMode()`
  toggled `els.settingTimezoneField`, but `setting-timezone-field` was never in
  the cached-handle list, so the mirror stayed visible beside the new Trip
  selector. The wrapper is cached again and a jsdom test toggles it both ways.
  Live check: Trip and **Mulai trip baru** showed `WITA (GMT+8)`, Setting showed
  only WhatsApp and Syarat & Ketentuan, and the existing orders kept their
  `WITA` timestamps.
- **A reset checkout no longer keeps the previous courier hint.** After an order
  using a `Tanpa kurir` option, `resetCheckoutForm()` restored the select to the
  default courier but left the manual-pickup hint under it. The reset now
  repaints the hint, so a GoSend checkout cannot show "Ambil sendiri" advice.

## [0.26.4] — 2026-12-14

### Fixed

- **A rejected non-admin sees why.** `requireAdmin()` signs the session out, and
  the `SIGNED_OUT` handler's `clearSensitive()` cleared the login error just
  after it was set. `clearSensitive()` no longer touches the login error; an
  explicit sign-out clears it instead.

## [0.26.3] — 2026-12-14

### Fixed

- **An expired receipt's `Lihat` button stays disabled.** Opening the fee
  dialog calls `setOrderFeesBusy(false)`, which re-enabled every control in the
  list and overrode the expired state. The button now carries a `data-blocked`
  flag that the busy toggle respects.

## [0.26.2] — 2026-12-14

### Fixed

- **Fee receipts survive a page reload.** PostgREST returns the one-to-one
  `order_fee_receipts` embed as an object, not a one-element array. The panel
  only read the array form, so a freshly loaded order showed the upload field
  instead of its existing receipt, and the `Info biaya tambahan` message dropped
  the receipt link. `fetchOrders()` now normalises every fee row to
  `order_fee_receipts: [receipt]`, and `feeReceiptUrl()` accepts both shapes.

## [0.26.1] — 2026-12-14

### Added

- **Private Storage bucket for fee receipts.**
  `0.26.1-order-receipts-storage.sql` creates the private `order-receipts`
  bucket (5 MB, JPEG/PNG/WebP/PDF) and admin-only read/insert/update/delete
  policies pinned to `orders/%`. Buyers never get a bucket policy; they receive
  a signed URL through `lookup_order()`.

## [0.26.0] — 2026-12-14

### Added

- **Optional receipt per additional fee.** `order_fee_receipts` stores one
  receipt per fee row: object path, MIME type, byte size and a signed URL with
  its expiry. `admin_set_order_fee_receipt()` and
  `admin_clear_order_fee_receipt()` are the only write paths; `order_edits`
  records a `RECEIPT` row for each change. The fee dialog gets upload, view,
  refresh, replace and remove controls, plus a 5 MB / MIME check before upload.
- **`Info biaya tambahan` message.** The `Pesan lain...` menu offers a
  receipt-aware recap when the order has fees. `{{rincian_biaya}}` lists each
  label and amount and appends a live receipt link when the stored URL is still
  valid; expired links are omitted rather than sent dead.
- **Buyer receipt links.** `cek.html` shows "Lihat bukti" per fee when
  `lookup_order()` returns a live signed URL and "Bukti kedaluwarsa" when the
  stored link has expired. The payload still contains no customer PII.

### Changed

- **`admin_set_order_fees()` upserts by id.** The 0.24.0 function deleted and
  reinserted every fee row, which would have orphaned each receipt on the next
  label or amount edit. Existing rows keep their id (and receipt); a payload
  without ids keeps the old replace-all behaviour for a cached panel.
- **`lookup_order()` adds each fee's receipt.** The signed URL is returned only
  after the order code + WhatsApp number match, and only while it is unexpired.
- The message renderer's cap is raised to 8 000 characters so a recap with
  several long signed URLs is not cut mid-link.

### Migration

Run `0.26.0-order-fee-receipts.sql`, then
`0.26.1-order-receipts-storage.sql`, before deploying the frontend. Both are
safe to re-run. A frontend-first deploy is safe: the panel hides the receipt
controls and shows the migration note, and `cek.html` simply has no receipt
links until the columns and functions exist. Existing fee rows keep working.

## [0.22.0] — 2026-12-10

### Added

- **The Trips list is a server page.** `admin_list_trips(p_search,
  p_include_archived, p_limit, p_offset)` returns `{ rows, total }` with
  per-trip order and product counts; `trips_recent_idx` keeps the default read
  cheap. The Trip tab gets a search box, a "Tampilkan arsip" toggle and
  Prev/Next paging. A pre-0.22 database keeps the old unbounded read, disables
  the controls and says which migration to run.
- **Trips can be archived and restored.** `admin_set_trip_archive(trip_id,
  archived)` refuses the active trip (`22023` / `TRIP_ACTIVE`) and clears
  `archived_at` on restore. The row actions are "Arsipkan", "Pulihkan" and
  "Salin".
- **The Produk tab pages the catalogue** (25 rows, `count: 'exact'`) and the
  "Arsip" view shows the archived rows with their trip labels. The
  active/archive buttons carry the full counts.
- **The order trip filter is searchable.** The filter options are one page of
  trips (`TRIP_OPTION_LIMIT`) with a search box, so a long trip history is still
  reachable; the selected trip is always kept in the list.
- **The copy dialog loads one source trip at a time.** `fetchProductsByTrip()`
  replaces the whole-catalogue read, and the source picker has its own search.

### Changed

- Order rows get their item names from a separate `fetchProductsByIds()` read,
  so paginating the Produk tab cannot blank the order history.
- The Trips list shows the trip code (city prefix + month) and the order/product
  counts; the active trip is always included even when archived.

### Migration

Run `supabase/migrations/0.22.0-trip-scaling.sql` before expecting the Trips
list, its archive action or the trip-filter search to use the server. A
frontend-first deploy is safe: the Trips list falls back to the old unbounded
read, the archive action writes `archived_at` directly, and the search controls
are disabled with a note.

## [0.21.0] — 2026-12-10

### Added

- **Starting a trip can start from an empty catalogue.** `admin_start_trip()`
  takes `p_product_mode` (`FRESH` by default, `KEEP` for a repeat trip). `FRESH`
  archives every active product (`products.archived_at`) instead of restocking
  it; `KEEP` keeps the old restock. The Trip tab defaults to "Mulai kosong" and
  warns how many products will be archived.
- **Copy products from a previous trip.** `admin_copy_products(source_trip_id,
  items)` inserts selected rows into the active trip as new products with fresh
  per-item quotas. The Produk tab has an **Arsip** view with **Pulihkan** and a
  "Salin dari trip lain" dialog; archived rows and order history are untouched.
- `products.trip_id` tags the trip a product was created for. Existing rows are
  backfilled to the trip active at migration time; new rows inherit the active
  trip through a `before insert` trigger.

### Changed

- **Archived products are invisible to buyers and unsellable.** The public
  `products` read policy filters `archived_at is null`; admins still read the
  whole table through `products_admin_read`. `submit_jastip_order()` treats an
  archived product as `PRODUCT_NOT_FOUND`, and a `v_locked` guard stops a row
  archived between the count and the lock from producing a short order.
- The old 3-argument `admin_start_trip()` is dropped, so a stale caller cannot
  keep the restock behaviour by accident; a 3-argument call now defaults to
  `FRESH`.

### Migration

Run `supabase/migrations/0.21.0-fresh-trip-products.sql` before deploying the
frontend. A frontend-first deploy is safe: the panel falls back to the old
product select and the old 3-argument RPC, and the storefront sees every
product as it does today.

## [0.25.0] — 2026-12-13

> Catch-up entry: this block also records the 0.20.0 trip-timezone change and
> the 0.23.x–0.24.0 order-editing/fees work, which never got their own version
> headings. It is the last version before 0.26.0.

### Added

- **Admin order editing — base layer.** `public.order_edits` is an append-only
  before/after log for field edits (the status-only `order_events` cannot hold
  them). Two shared helpers now own rules that used to be copied around:
  `order_amounts(total, scheme)` for the DP/FULL split and `normalize_wa(text)`
  for the `62…` phone form; `submit_jastip_order()` and `lookup_order()` call
  them, so the checkout, the lookup and the new edit RPCs cannot drift. Apply
  `supabase/migrations/0.23.0-order-edits-audit.sql`.
- **Admin can correct an order's phone, address and courier.**
  `admin_update_order_details(order_id, patch)` normalises the phone with the
  shared helper, validates the courier against the Kurir tab, refuses
  `COMPLETED`/`CANCELLED`, and writes an `order_edits` row. The panel warns that
  changing the number changes the "Cek pesanan" key. Apply
  `supabase/migrations/0.23.1-order-details-edit.sql`.
- **Admin can switch an unpaid order between DP and full payment.**
  `admin_set_order_scheme(order_id, scheme)` recomputes `dp_amount` and
  `remaining_amount` through `order_amounts()`, only while the order is
  `PENDING_DP` (after the first payment the deposit is history, not a formula),
  and refuses an archived trip. Apply
  `supabase/migrations/0.23.2-order-scheme-edit.sql`.
- **Admin can add, remove or re-count an order's products.**
  `admin_update_order_items(order_id, items)` moves `quota_available` by the
  per-product difference in ascending id order, keeps the existing unit-price
  snapshots, and recomputes the split while `PENDING_DP`. After the first
  payment the deposit is frozen and a total below it is refused. Archived
  trips, `SHIPPED` and final orders are locked. Apply
  `supabase/migrations/0.23.3-order-items-edit.sql`.
- **Additional fees on an order.** `public.order_fees` holds labelled integer
  charges (parkir, packing, …) and `admin_set_order_fees(order_id, fees)`
  replaces them atomically. The bill is now `Σ qty*(price+fee) + Σ fees`;
  `order_totals()` is the one definition both the fee and item edits call, so an
  item edit can no longer drop the fees. `PENDING_DP` recomputes the split,
  after the first payment the collected DP is frozen and only the balance
  moves, and a total below the deposit is refused. Final orders and archived
  trips are locked; `SHIPPED` stays editable because fees move no stock. Each
  change writes an `order_edits` row of kind `FEES`. Apply
  `supabase/migrations/0.24.0-order-fees.sql`.
- **Printable and shareable invoice.** Every order row has **Invoice**:
  itemised products (qty, price, jastip fee), `Biaya Tambahan` lines, subtotal,
  grand total, scheme, amount paid, balance and status. **Cetak / PDF** prints a
  clean sheet; **Bagikan** uses Web Share with a clipboard fallback and a
  WhatsApp send. `cek.html` gets the same print/share actions for the buyer,
  built from `invoiceSummary()` / `invoiceText()` in `config.js`.
- **The customer lookup carries invoice detail.** `lookup_order()` now returns
  per-item `price` / `fee`, the `fees` rows, `fees_amount` and `items_total`.
  It still returns no customer name, address or phone. Apply
  `supabase/migrations/0.25.0-invoice-lookup.sql`; a pre-0.25 function leaves
  `cek.html` on the stored totals with the price columns hidden.

### Changed

- **The trip timezone now drives the storefront and the lookup page.**
  `trip_settings.admin_timezone` is labelled `Zona waktu trip` and is read by
  `app.js` and `cek.html` as well as the admin panel. The banner, countdown and
  order timestamps show the trip's `WIB` / `WITA` / `WIT` zone, while
  `close_date` stays a `timestamptz` and every availability check stays an
  absolute instant. The relative-day helper now uses `zonedDayIndex()` in that
  display zone, fixing the WITA early-morning case where it said "besok" on the
  same local day.
- **Order-code dates follow the active trip zone.** `submit_jastip_order()`
  validates `admin_timezone` against `pg_timezone_names` and falls back to
  `Asia/Jakarta`, so a WITA order after midnight no longer gets a WIB-dated
  code. `lookup_order()` returns the display zone; an old function without it
  leaves `cek.html` on WIB. Apply
  `supabase/migrations/0.20.0-trip-timezone-display.sql`.

### Fixed

- **Migration notes wait for a confirmed schema miss.** The 0.11.0 / 0.21.0 /
  0.22.0 probes now distinguish "not probed yet" and a transient read failure
  from a missing column or RPC. A failed trips read no longer hides the trip
  filter or claims 0.11.0 is missing, and the 0.21.0/0.22.0 notes only appear
  when the schema actually lacks the archive columns or `admin_list_trips()`.
  The warning text is cloned from a `<template>` on a miss, so a supported
  database never carries it in the DOM for a hidden-markup extractor to report.
- **Produk tab saves no longer fail silently.** `readProductForm()` validates
  against `AdminUI.categoryList()`; the helper lives in the `AdminUI` IIFE, and a
  bare call threw `categoryList is not defined` after the submit handler ran,
  leaving the form filled but nothing written.
- **Admin saves cannot overwrite settings that failed to load.** The Trip,
  Setting, template and default-courier forms refuse to write until their read
  succeeds, and template overrides are only saved after they were loaded.
- **A category rename refreshes the Produk tab and an open edit form**, and a
  failed lookup delete disarms its button instead of leaving a one-click retry.
- **Bank writes use the columns the connected database actually has**, so a
  0.18.0 project without `account_holder_name` can still add and edit accounts.
- **Session changes cannot paint stale admin data.** In-flight reads stop
  applying once the session changes, and signing out clears bank rows, catalogue
  lists and template editors along with customer orders.
- **Empty, error and checkout-validation panels can actually be seen.** The
  markup ships the `hidden` attribute, so toggling only the class left a search
  miss and a rejected checkout looking like a blank page; the renderer now sets
  the property as well.
- **Storefront state cannot contradict the server.** A rejected `TRIP_CLOSED` /
  `TRIP_NOT_CONFIGURED` checkout re-reads the trip row before the banner can
  keep advertising an open PO, a failed trip read says "Informasi trip gagal
  dimuat" instead of "Admin belum mengatur trip", and clearing the search
  cancels the pending debounce so the last keystroke cannot restore it.
- **The cart drawer keeps its controls reachable.** Hidden checkout/cart steps
  no longer count as focus-trap stops, the page behind the modal is `inert`,
  duplicate lines restored from `localStorage` are merged, and toasts move to
  the top while the drawer is open so they cannot cover "Buat Pesanan".
- **Admin order search applies Enter and Reset immediately.** Both drop the
  queued keystroke before re-querying, so a slow debounce cannot fire a second
  request after the filter was already applied.
- **The lookup page labels unpaid money honestly.** `dp_amount` is shown as
  "Tagihan DP"/"Tagihan penuh" while `PENDING_DP`, and as "Nilai DP"/"Nilai
  pembayaran" when cancelled, instead of claiming it was already paid.

## [0.19.1] — 2026-12-05

### Changed

- **Timezone choices are GMT offsets.** The Setting tab now shows `GMT-12`
  through `GMT+14` (including `GMT+5:30`, `GMT+6:30`, `GMT+8:45`, and other
  fractional offsets) instead of a datalist of IANA names. The stored value is
  still an IANA zone, so existing rows, date formatting, and `datetime-local`
  round-trips are unchanged. `GMT+7` is `Asia/Jakarta` (WIB) and remains the
  default; a stored zone outside the menu stays selectable and is not rewritten
  by an unrelated settings save.

- **Payment placeholder labels are shorter.** The `Pesan` tab now lists
  `Rekening terpilih 1`, `Rekening terpilih 2`, and
  `Daftar rekening terpilih: Menampilkan maks 2 No. Rek Bank` instead of
  repeating the `Bank Nomor a.n. Nama` formatting in each label.

## [0.19.0] — 2026-12-05

### Added

- **Bank account holder names.** `bank_accounts.account_holder_name` is printed
  after `a.n.` in the transfer details on checkout, in the order-confirmation
  message and in the `{{akun_bank}}` template placeholders. Existing accounts
  keep working with a null holder ("Nama nasabah belum diisi" in the admin
  table) until an admin edits them; the panel requires a name on every new save.
  Apply `supabase/migrations/0.19.0-bank-holder-courier-limits.sql`.

- **Five bank accounts, ten couriers, protected in the database.** Triggers
  refuse a sixth bank row and an eleventh courier with `22023` and a
  `BANK_LIMIT_REACHED` / `COURIER_LIMIT_REACHED` hint, so a direct PostgREST
  write hits the same wall as the panel. The Bank list refuses to delete a row
  that is currently shown to buyers (`BANK_ACTIVE`); hide it first, then delete.

- **Default checkout courier.** `trip_settings.default_courier` is edited on the
  Kurir tab. Checkout preselects it, keeps the buyer's own choice through a
  re-render, and falls back to `COURIER_DEFAULT` (GoSend) when the setting is
  empty or missing. The column references `couriers(name)` with
  `on update cascade on delete restrict`, so renaming a courier moves the
  default and deleting the default row is refused.

- **Copy transfer details at checkout.** Each selected bank account now has a
  `Salin` button that copies the same `Bank nomor a.n. nama` line the buyer
  needs, using the clipboard API with the old textarea fallback. The copied
  text never enters the order payload.

- **Configurable admin timezone.** `trip_settings.admin_timezone` (IANA name,
  default `Asia/Jakarta`) drives every date and `datetime-local` input in the
  admin panel. The Setting tab edits it with a datalist of known zones; an
  invalid or missing value falls back to `Asia/Jakarta` instead of throwing and
  blanking the screen. The trip close date is read and written in that zone, so
  an admin in WITA types the same wall clock the panel and order timestamps
  show. The storefront keeps WIB; this is an operator preference, not a change
  to stored timestamps. Apply
  `supabase/migrations/0.18.0-admin-timezone-bank-accounts.sql`; until it runs
  the field is disabled with a note and the panel keeps WIB.

- **Selected bank accounts.** `public.bank_accounts` stores the admin's
  transfer accounts. The new **Bank** tab adds, edits and deletes them and marks
  at most two as shown to buyers; a partial unique index and
  `admin_set_bank_selection()` enforce the limit in the database. Checkout lists
  the selected accounts, the order-confirmation WhatsApp message includes them,
  and the payment/balance templates can use `{{akun_bank}}`, `{{akun_bank_1}}`
  or `{{akun_bank_2}}`. Buyers (anon or signed in) can read only selected rows,
  so hidden accounts never leave the database.

- **Jastip terms and checkout consent.** `trip_settings.terms_text` holds the
  rules the buyer must accept — payment deadlines, stock/event/price changes,
  cancellation/refund, and courier delivery. Checkout shows a consent block
  only when the text is non-empty; the buyer can open a scrollable dialog and
  must tick the box before `Buat Pesanan` is accepted. The accepted wording is
  recorded on the order (`terms_accepted_at`, `terms_version`, an opaque hash)
  for the audit trail, but the RPC does not require it, so a cached pre-0.17
  client can still check out. Blanking the text disables the gate. The admin
  edits it on the new **Setting** tab; the default wording ships with the
  migration and is not resurrected if the admin clears it. Apply
  `supabase/migrations/0.17.0-terms-consent.sql` before deploying this frontend.

- **Separate `Kategori`, `Kurir`, and `Setting` tabs.** The old `Katalog` tab
  bundled product categories and couriers under a word that usually means the
  product catalogue itself. Categories and couriers now have one tab each,
  shaped like Produk (form on top, list below), and store-wide settings
  (`WhatsApp admin`, `Teks footer`, `Syarat & Ketentuan`) moved out of the Trip
  tab into `Setting`. Trip-specific fields stay on Trip. Each new editor keeps
  the same feature probe and "run this migration" note as the tab it replaces.

- **`Disiapkan` status.** Between `Barang Dibeli` and `Dikirim`, so the buyer
  learns the parcel is being packed before it leaves. It is a new value in
  `orders.status` and `order_events`, in `ORDER_STATUS_FLOW` / `STEP_FLOW`, in
  the panel's status menu and in the `cek.html` trail. An un-migrated database
  keeps the old menu: the panel probes for the 0.15.0 columns before offering it.

- **Tracking on `Dikirim`.** Moving an order to `Dikirim` now asks for a nomor
  resi or a link tracking (one of the two, enforced by
  `apply_order_status()` as well as by the dialog). The resi and link travel in
  the WhatsApp message, appear on `cek.html` so the buyer can follow the parcel
  without asking, and can be corrected later from the row's `Update resi` button.
  The link must be `http(s)` — checked on write and again before it becomes an
  `href`, so a stored `javascript:` URL cannot run.

- **Editable WhatsApp templates.** The Pesan tab edits the nine messages the
  flow sends (confirmation, payment reminder, payment received, purchased,
  preparing, shipped + resi, remaining balance, completed, cancelled). Defaults
  live in `js/config.js`; only the admin's overrides are stored in
  `trip_settings.message_templates`, so a blank box restores the default. The
  row's WhatsApp button uses the template that matches the status, and the
  `Pesan lain…` picker offers the status-specific next messages plus a custom
  chat with no prefilled text.

- **Editable categories and couriers.** The Kategori and Kurir tabs add,
  rename and delete both lists. They moved from `js/config.js` into
  `public.categories` and `public.couriers` (public read, admin write), seeded
  with the values the site shipped with. `products.category` is now a foreign
  key to the category name (`on update cascade`), so a rename follows into the
  catalogue, and a row still in use cannot be deleted. The storefront and the
  panel read the tables and fall back to the built-in lists when they are
  missing or empty.

- The orders tab filters by courier, next to Trip: "Semua kurir" plus the six
  labels from `COURIERS`, matched with `eq('courier', …)` so the count matches
  what the choice says. It is a filter, not a sort — the summary reads
  "(difilter)" and the empty state says nothing matched, the same as status and
  search.

- The orders tab also sorts: `Terbaru`, `Terlama`, `Tagihan tertinggi` and
  `Tagihan terendah`. The sort goes into the query, not over the rows on screen —
  re-sorting one page of 50 would look right and be wrong the moment you paged —
  and every entry ends with an `id` tiebreak, so a page boundary cannot repeat or
  drop a row. A filter change carries the sort along and goes back to page 1.

- The admin picks which payment option the checkout preselects. It was fixed at
  DP 50% in `index.html`, with a locked note in the panel claiming it could not
  be changed. `trip_settings.default_payment_scheme` (`DP` or `FULL`, default
  `DP`) drives the preselect; buyers still choose freely, and their choice
  stands until the cart is emptied. Like the tagline it is site setting rather
  than trip state, so it is written straight to the table instead of through
  `admin_save_trip()` — one write carries both settings, and a database missing
  either column loses only that field. `normalizePaymentScheme()` is the single
  place that decides what a scheme value means, so neither the admin select nor
  a stale row can put a third option into the checkout.

- The footer line is now the admin's to write. It was hard-coded in
  `index.html` and `cek.html`, so changing a word meant a commit and a deploy.
  `trip_settings.footer_tagline` feeds both pages, and the Trip tab edits it.
  Blank stores `NULL` and the storefront hides the element — there is no
  fallback sentence in the JavaScript, so clearing it really does clear it. The
  column is written on its own, straight to the table, rather than through
  `admin_save_trip()`: the tagline is site copy, not trip state, and a save that
  cannot write it must not fail the trip update. Upgrading carries the sentence
  the pages used to ship with into the column once; a re-run will not resurrect
  a tagline the admin cleared.

- `supabase/seed.sql` was inserting products without `quota_per_trip`, which
  0.12.0 made `not null` — the documented dev setup (`schema.sql` then
  `seed.sql`) failed on the first product. Each demo product now starts its trip
  full: allowance equals what is on the shelf.

- A new trip is stocked from scratch. `quota_available` was the only number a
  product had, and orders decrement it, so all it could ever say was what was
  left — never what the product was stocked with. Starting a trip in Yogyakarta
  inherited Bandung's remainders and the admin had to re-type every number.
  `products.quota_per_trip` is that missing allowance: the Produk form edits it,
  the badge reads `7/10`, and `admin_start_trip()` copies it back into
  `quota_available` when a trip starts. The order path is untouched, so this
  cannot change how stock is counted. Raising the allowance mid-trip adds the
  difference to what is left; the write is guarded on the old value so two
  sessions cannot lose stock. Existing products are seeded with their remainder,
  the best guess the data allows — correct any that are wrong on the Produk tab.

- Every order is now stamped with the trip it was placed under. `trip_settings`
  used to be the only description of "the trip", so editing the city or the PO
  close date silently rewrote the meaning of every past order — there was
  nothing to tell last month's list from this month's. Trips now have their own
  table, exactly one row is active (a partial unique index, not a convention),
  and `orders.trip_id` plus a `trip_city` snapshot keep old orders readable
  after a rename. The Pesanan tab gains a trip filter and names the trip on each
  row; the Trip tab gains "Mulai trip baru", which archives the current trip and
  opens the next. `trip_settings` stays the storefront's read model and is
  mirrored from the trip row in the same transaction, so `js/app.js` and any
  cached copy of it keep working untouched. Orders placed before this release
  are attributed to the trip that was active when the migration ran — a guess,
  but the only one the data allows. Product quotas are deliberately not reset by
  a new trip: that is a product decision, still open.

- The admin order list pages, filters and searches. It asked for 200 rows and
  said nothing, so order 201 onwards was simply invisible; it now asks for 50 at
  a time with an exact count and says where you are ("Menampilkan 51–100 dari
  123 pesanan", "Halaman 2 dari 3"). A status filter narrows the list, and one
  search box covers the order code, the buyer's name and the WhatsApp number —
  `0895…` finds a row stored as `62895…`. The number on the Pesanan tab is now a
  real count of unpaid orders instead of a count of whatever happened to be
  loaded. Search terms pass through `sanitizeFilterTerm()`: PostgREST's `or()` is
  a comma-separated mini-language, so a comma, paren or quote in the box would
  shift the filter or 400 the request, and `* % _` are ILIKE wildcards.

### Changed

- The Pesanan tab now loads 25 orders per page instead of 50. Both the page
  size and the pending badge count stay server-side, so the first screen is
  quicker on a phone without changing which order exists.

- The storefront banner keeps the exact WIB closing date/time in `#trip-close`
  and now adds a WIB-calendar countdown in `#trip-countdown`. "Berakhir hari
  ini" and "Berakhir besok" are based on the Jakarta calendar day, not a rolling
  24-hour window, so 23.00 WIB on 6 Dec for a 10.00 WIB deadline on 7 Dec reads
  "Berakhir besok · 11 jam lagi" instead of "hari ini". The countdown refreshes
  on the existing 15 s trip watcher, including while the page stays open.

- The Pesan tab helper now reads "Kosongkan untuk menggunakan teks default."
  The default `Pesanan disiapkan` copy says the order is being prepared for the
  courier and that the resi follows after dispatch, and the default `Pesanan
  selesai` copy thanks the buyer and closes with "sampai jumpa lagi di trip
  berikutnya".

- The order row's `Pesan lain…` menu now follows the status: a payment reminder
  while the first payment is outstanding, a balance reminder from `Barang
  Dibeli` through `Selesai` when money is still owed, and `Pesan custom`
  everywhere. Custom opens the buyer's WhatsApp chat with no prefilled text.
  The tracking action now reads `Update resi`, since it edits an existing resi
  as often as it fills the first one.

- `Kota tujuan` is now `Lokasi` on the Trip form, the `Mulai trip baru` form,
  and the storefront fallback. Jastip trips are not always city-bound: they can
  target a specific store, an event or pop-up, or a country, so the field reads
  `Nama Kota/Event/Nama Toko`. The default `Pembayaran diterima` WhatsApp copy
  now says the item will be bought when the admin arrives at the destination,
  matching the wording the other payment messages already used.

- Checkout offers **Lalamove** and **Grab Express** alongside JNE, J&T, Paxel and
  GoSend, and starts on **GoSend** instead of the first option in the list. The
  default is now `COURIER_DEFAULT` in `config.js` and `fillCouriers()` marks it,
  rather than relying on "whatever is first" — which is how JNE became the
  default by accident. No migration: `submit_jastip_order()` never had a courier
  whitelist, it accepts any label of 2-60 characters, so the menu is the only
  place a courier is enumerated. The menu is alphabetical (GoSend, Grab Express,
  J&T, JNE, Lalamove, Paxel) and a test keeps it that way, so a new courier
  dropped in at the end fails loudly instead of quietly breaking the order.

- The payment window helper says `0 = tidak ada batas waktu` instead of
  `0 = tidak pernah`. The behaviour is unchanged — `release_expired_orders()`
  returns early when the window is `0`, so nothing is ever cancelled — but the
  old wording could be read as "orders are never cancelled for any reason"
  rather than "this timer is off". The docs said the window defaults to 120
  minutes; the column default moved to 60 in 0.14.0, and only the default
  moves — a project that already stored a value keeps it.

### Fixed

- The `Pesan lain…` picker offered every template on every row, so two clicks
  could ask a buyer to transfer money for a cancelled order, or to pay a bill
  already settled in full. `messageTemplateApplies()` (`js/config.js`) now drops
  the templates a row contradicts: `Tagih sisa pelunasan` when nothing is left to
  collect or the order is cancelled, the payment nudge and the receipt on the
  wrong side of the first payment, and `Dikirim + resi` with no resi to quote.
  The rest stay, because re-sending an earlier message is deliberate — that is
  what the picker is for.

- The picker sent on `change`, and a native select fires that on every arrow key,
  so arrowing through the menu opened one WhatsApp tab per keypress. The choice
  is staged now and the row's `Kirim` button sends it, the same shape as the
  status column. A buyer number that cannot be used reports a toast instead of
  resetting the picker in silence.

- A saved template could carry a `{{placeholder}}` the renderer does not know.
  It was left in the message as typed and sent to the customer. `saveTemplates()`
  refuses the save and names the token.

- `cek.html` printed "Sisa pelunasan" on cancelled orders — `lookup_order()`
  still returns the stored remainder — so a `Dibatalkan` order read like an
  unpaid bill. The row is hidden when `hasOutstandingBalance()` says nothing is
  owed, which also covers the settled full-payment orders that used to say
  "Sisa Rp 0".

- A `hidden` class did nothing on an element that also carried a `@apply`-ed
  button class: the custom CSS block is emitted after the Tailwind utilities, so
  `.btn-ghost { display: inline-flex }` won. The orders panel's Reset button was
  visible with no filter applied, and `cek.html`'s "Tanya admin" link would not
  have hidden either. Both pages now carry
  `.hidden { display: none !important }`.
- Advancing an order while a status filter was active left the row in place
  under a filter it no longer matched, with a stale total. The row now leaves
  the list and both counts follow.

- The PO closes itself at the date set in the admin panel, on every surface. The
  rule already lived in `submit_jastip_order()` (no order after `close_date`) and
  in the admin pill, but a page left open kept advertising "PO Dibuka" with live
  "Tambah" buttons until something happened to re-render. The storefront now arms
  a timer for the exact deadline, re-checks every 15 s and on tab focus, and
  repaints once when the window closes: badge, banner note ("Pemesanan ditutup
  sesuai jadwal …"), product buttons and the cart CTA all follow. The admin pill
  names the reason — "Ditutup otomatis" when the schedule closed it, "PO Ditutup"
  when the switch is off — and the trip form warns when the date typed in is
  already past.

### Added

- "Cek pesanan" (`cek.html`): the buyer checks an order with the order code and
  the WhatsApp number used at checkout, and sees the status, a five-step
  progress trail, the amounts, the item list and the last update — no WhatsApp
  message to the admin required. Both factors must match, so a shared code
  reveals nothing; the RPC returns no name, address or phone.
- `lookup_order(p_code, p_wa)`, `SECURITY DEFINER` with a pinned `search_path`,
  callable by `anon` and granted to it alone. A wrong code and a wrong phone get
  the same answer — `null`, not an exception, so a customer typo is not logged
  as a server error — which also means the endpoint cannot be used to test
  whether a code exists. Apply `supabase/migrations/0.10.0-order-lookup.sql`
  before deploying; until then the page says the service is not active instead
  of failing blank.
- The storefront links to the page from the header, the footer and the success
  screen (with the code pre-filled), and the admin's WhatsApp messages now carry
  a "Cek status" link with the code in it.

### Changed

- The cart stops at Grand total: "Dibayar sekarang (DP 50%)" and "Sisa
  pelunasan" are gone, and "Total jastip" is now "Fee jastip". The checkout
  summary still shows what is due today and what remains, because that is the
  screen where the choice is made.

- The payment window defaults to 60 minutes instead of 120 — in the schema, in
  the seed, and in the form's placeholder and fallback. Only the default moves:
  a project that already stored a value keeps it.

- Copy trimmed in the panel: the login helper, the tagline helper, the "Baris
  baru tetap tampil di toko" line under the description (leaving "Maksimal 500
  karakter"), and the description placeholder, which now just lists what to
  write. The products table column reads "Jastip fee".

- The buyer sees "Full Payment" instead of "Lunas 100%" at checkout, and the
  cart note reads "DP 50% / Full Payment".

- The browser regression suite lives in the repo as `tests/regression.test.mjs`
  (`npm test`, dev-only `jsdom`). It had been kept in `/tmp`, so it vanished with
  every container restart and was rebuilt by hand. Each check names the bug it
  prevents; it loads the real `config.js`, `admin.js` constants and both HTML
  files, and makes no network calls.

### Fixed

- The success screen pins its actions to the bottom of the drawer. On a 400px
  viewport the WhatsApp button and "Selesai" sat below the payment breakdown and
  the transfer instructions, so both were a scroll away on the one screen where
  the buyer needs them. The action block is `sticky bottom-0` inside the panel
  that scrolls, which also keeps it tight under the copy on a tall viewport.
- Status wording has one home. `ORDER_STATUS_LABELS`, `statusLabel` and the new
  buyer-facing `statusHint` moved from `js/admin.js` into `js/config.js`, because
  "Cek pesanan" describes the same enum. Two pages, one definition.
- The admin status `<select>` no longer writes on `change`. A native select fires
  `change` on every arrow key, so one stray keypress moved a live order — a
  test order went from "Menunggu DP" to "Dikirim" without a confirmation. The
  select now stages a choice and the row's button, which turns solid while a
  choice is pending, is the only thing that writes.

### Not yet done

- Admin login has no rate limiting of its own; Supabase Auth's built-in limits
  are the only brake on password guessing.
- `tests/regression.test.mjs` covers the browser logic. The SQL layer — RLS
  matrix, RPC validation, concurrency — is still verified by hand against a
  throwaway database.

## [0.9.0] — 2026-12-01

Checkout offers two ways to pay, and only two.

### Added

- `orders.payment_scheme` (`'DP'` or `'FULL'`, default `'DP'`, guarded by
  `orders_scheme_chk`). Existing rows backfill to `'DP'`, which is what they
  were, so no historical order changes meaning.
- Checkout shows a payment choice with both amounts priced up front: **DP 50%**
  (balance on delivery) or **lunas 100%**. The cost summary, the success screen
  and the `wa.me` message all follow the selected option.

### Changed

- `submit_jastip_order()` prices the amount due from a server constant — 50% for
  `DP`, 100% for `FULL` — instead of reading `trip_settings.dp_percentage`. A
  tampered payload can no longer buy on a smaller deposit, and unknown schemes
  are rejected with `VALIDATION_ERROR`. A payload without `payment_scheme`
  defaults to `DP`, so a cached pre-0.9.0 client keeps working.
- The admin trip form drops the DP percentage field; the panel states that the
  option is fixed. `trip_settings.dp_percentage` is deprecated but kept, so
  historical rows and older clients still read it.
- Order status labels follow the scheme — a full-payment order reads
  "Menunggu Pembayaran" and "Lunas" instead of the deposit wording. The stored
  enum is unchanged, so both schemes share one workflow and one CHECK constraint.
- `calcDp()` now mirrors the SQL expression literally
  (`ceil(total * pct / 10000) * 100`). The old version truncated first and
  disagreed with the server for totals under Rp 200.

## [0.8.0] — 2026-11-30

Products can explain themselves.

### Added

- `products.description` (optional, ≤ 500 characters, enforced by
  `products_desc_chk`). Existing deployments get it from an idempotent
  `alter table … add column if not exists` next to the table definition.
- Storefront product cards render a native `<details>` "Detail produk"
  disclosure, shown only when the product has a description. Line breaks are
  preserved with `white-space: pre-line` and the text is set through
  `textContent`, so markup in a description stays inert.
- Admin product form gains a description textarea with a live `maxlength` cap;
  blank input is stored as `NULL` rather than an empty string.
- Seed data ships sample descriptions so a fresh install shows the feature.

## [0.7.1] — 2026-11-30

The one-click status button skipped the shipping step.

### Fixed

- `ORDER_STATUS_FLOW` in `js/admin.js` omitted `SHIPPED`, so advancing an order
  from "Barang Dibeli" went straight to "Selesai". Shipping was only reachable
  through the dropdown, even though the label, the `orders.status` constraint,
  the WhatsApp text and the README all include it. The button now steps through
  "Dikirim", and the panel's flow caption matches.

## [0.7.0] — 2026-11-29

Admin rights are no longer implied by having an account.

### Security

- Added `public.admins` and `is_admin()`. Every admin policy was
  `to authenticated using (true)`, which meant anyone who signed up — the
  project allows public sign-up — could edit the trip and products, read every
  order (names, WhatsApp numbers, addresses, totals) and move orders through
  `admin_set_order_status()`. Authorisation is now membership in `admins`.
- `admin_set_order_status()` authorises through `assert_admin()`, which raises
  `42501` for a signed-in non-admin and records the asserted id as the event
  actor. It no longer accepts `service_role` without a JWT subject.
- The roster is unreadable by clients: `anon` and `authenticated` hold no
  privilege on `public.admins`, so it cannot be enumerated. The panel asks
  `is_admin()` for a boolean instead.
- `grant_admin(email)` / `revoke_admin(email)` are `SECURITY DEFINER` and
  revoked from every client role — reachable only from the SQL editor.
- Admin panel fails closed: a missing `is_admin()` (un-migrated database) or a
  non-admin account bounces to the login screen with an explanation rather than
  opening the dashboard.

## [0.6.0] — 2026-11-29

Unpaid orders no longer hold stock hostage.

### Added

- `release_expired_orders()` — cancels `PENDING_DP` orders older than
  `trip_settings.pending_dp_expiry_minutes` (default 120, `0` disables) and
  returns their quota, recording a `PENDING_DP -> CANCELLED` event with a `null`
  actor. Bounded to 50 orders per call, idempotent, cutoff computed from
  `now()` — no client-supplied timestamp. Callable by `anon` by design: it
  applies a transition the server clock already decided, and it is the only way
  a storefront can unstick itself when a brute-force burst of abandoned orders
  drives every product to "Stok habis".
- The storefront calls it once per page load, before reading the catalogue, and
  `submit_jastip_order()` calls it again after payload validation so a late
  buyer is not blocked by phantom stock.
- `Batas bayar DP (menit)` field in the admin trip form; the order confirmation
  screen states the deadline ("Bayar DP dalam 2 jam atau …").
- Partial index `orders_pending_age_idx` keeps the sweep cheap on an empty queue.

### Changed

- Status transitions moved into an internal `apply_order_status(id, status,
  actor)`. `admin_set_order_status()` is now authorise-then-delegate. The helper
  performs no authorisation of its own and is revoked from `anon`/`authenticated`.
- Quota compensation is applied product-by-product in ascending id order, the
  same order `submit_jastip_order()` locks products in, removing a latent
  deadlock between a cancel and a concurrent checkout.

### Fixed

- Function ACLs are now explicit for `anon`/`authenticated`. Supabase's default
  privileges grant `EXECUTE` at `CREATE` time, which `revoke … from public`
  does not undo; authz was relying on the in-body role check alone.
- A project that has not run this migration no longer breaks the storefront:
  `fetchTripSettings()` falls back to the legacy column list on `42703`/
  `PGRST204`, and the admin panel maps those codes to "run `supabase/schema.sql`".

### Deployment

Run `supabase/schema.sql` **before** deploying this frontend.

## [0.5.0] — 2026-11-27

Security hardening: the database now rejects writes that the UI never allowed.

### Security

- Closed a path that bypassed the pricing RPC. `anon` held `INSERT` on
  `orders`/`order_items` plus permissive `orders_public_insert` /
  `order_items_public_insert` policies, so a crafted PostgREST request could
  create an order with any `total_amount` and no quota deduction. Both policies
  and every client `INSERT`/`UPDATE` grant on those tables are gone; only the
  `SECURITY DEFINER` RPCs write.
- Removed `orders_admin_update` (`using true with check true`), which let any
  authenticated session rewrite `total_amount` on an existing order.
- Status changes now go through `admin_set_order_status(p_order_id, p_status)`:
  it verifies `auth.role()`, locks the order row, validates the target status
  and is the only statement that can move an order.

### Added

- `order_events` — append-only status history (`from_status`, `to_status`,
  `actor`, `created_at`). Written by both RPCs, readable by authenticated only.
- `orders.updated_at`, maintained by the `orders_set_updated_at` trigger, so
  "when did this last move?" is answerable.
- Quota compensation on cancellation: cancelling returns stock, and leaving
  `CANCELLED` re-reserves it, refusing with `P0003` when the stock has since
  been sold. A repeated cancel is a no-op, so a double click cannot restore the
  same stock twice.

### Changed

- `AdminApi.updateOrderStatus` → `AdminApi.setOrderStatus` (RPC). The admin
  panel refreshes product quotas after a cancel or re-activation, and reports
  "already in that status" instead of a fake success.
- The disabled next-step button on a finished order reads `—` instead of
  `Selesai`, which read wrong on a cancellation.
- `schema.sql` is still idempotent: re-running it on an existing project drops
  the old policies, revokes the stale grants and adds the new objects.

### Fixed

- `mapDbError` now maps `P0002` (order gone), `P0003` (sold-out
  re-activation) and `PGRST202` (schema.sql not yet re-run) to actionable
  Indonesian messages.

## [0.4.0] — 2026-11-27

Phase 4: authenticated admin panel and deployment documentation.
Commit [`e370e9b`](https://github.com/bukupedia/Jastip-Lokal/commit/e370e9b) ·
`admin.html` (430 lines), `js/admin.js` (1158 lines).

### Added

- `admin.html`: login card, tabbed dashboard (Trip / Produk / Pesanan),
  skip link, `boot` / `config` / `auth` / `app` phase switching, password
  reveal, sign-out.
- `js/admin.js`: `AdminApi`, `AdminStore`, `AdminUI`, `AdminApp` modules — the
  same four-module split as the storefront, so both entry points read alike.
- Trip settings editor: destination city, DP percentage, PO close date, ETA,
  admin WhatsApp, open/closed switch, plus a "last saved" timestamp.
- Product CRUD: create and edit form, category select, integer price and jastip
  fee, quota, optional image URL, per-row quota badges (rose at 0, amber below
  5) and a live product/quota count.
- Orders panel: newest-first list with collapsible item details, totals, DP and
  remaining balance, per-order WhatsApp button whose message text adapts to the
  current status, a one-click "next step" button, and a badge on the tab showing
  the number of orders awaiting DP.
- `README.md`: Supabase setup, frontend configuration, local server, GitHub
  Pages deployment, ordering flow and admin workflow.

### Changed

- Product delete uses a two-step inline confirmation (`Hapus` → `Yakin?`,
  auto-reset after 4 s) instead of `window.confirm()`.
- `applyStatus(orderId, status, control)` now resolves to `boolean`; the status
  `<select>` reverts when the database rejects the change, so the UI can never
  display a status the server refused.

### Fixed

- Empty numeric inputs no longer save as `0`. `Number('')` is `0`, so clearing
  the price, jastip fee, quota or DP field previously wrote a zero; the raw
  string is now checked for emptiness before the range check.
- `23503` foreign-key failures on product delete are translated into actionable
  copy ("set the quota to 0 instead of deleting") rather than a raw PostgREST
  message.

### Security

- Dashboard is gated on `supabase.auth.getSession()`: no query runs before a
  session exists, and the panel keeps `hidden` + `inert` while signed out.
- `clearSensitive()` empties product and order rows on sign-out, so an expired
  session cannot leave customer PII on screen or reachable by keyboard.
- Authorisation stays in Row Level Security. `admin.html` is public by design;
  without a session every write fails and no order data is returned. The anon
  key is the only key in the browser.
- Every database value is rendered with `textContent` or created nodes. A
  product named `<img src=x onerror=…>` and a customer named
  `<b>Aminah</b> <img …>` were confirmed to render as literal text.

## [0.3.0] — 2026-11-27

Phase 3: cart drawer, DP calculator and checkout handoff.
Commit [`fa9baba`](https://github.com/bukupedia/Jastip-Lokal/commit/fa9baba).

### Added

- Slide-over cart drawer with three steps in one element: `cart`, `checkout`,
  `success`. The active step is read back from the DOM, so there is no duplicate
  step state to drift.
- Persistent cart in `localStorage["jastip.cart.v1"]` as `{ id, qty, notes }`,
  re-joined with live product rows on every render.
- Per-line notes, capped at 200 characters.
- Transparent cost breakdown: product subtotal, jastip fees, grand total, DP
  and remaining balance — all integer Rupiah.
- Checkout form mirroring the RPC limits (name 3–100, WhatsApp, address 10–400,
  courier required) with inline field errors.
- Success screen with the order code and a `wa.me` deep link pre-filled with the
  itemised order, DP and remaining balance.

### Changed

- DP is now rounded **up** to the nearest Rp 100 and capped at the total, in
  both `js/config.js` `calcDp()` and `submit_jastip_order()` — the quoted DP
  always equals the stored DP.
- Quantities are clamped to `quota_available` on add, on change and after every
  product refresh (`Store.pruneCart` drops deleted products).
- Double submits are blocked by an `isSubmitting` flag plus a disabled button;
  `OUT_OF_STOCK`, `PRODUCT_NOT_FOUND` and `TRIP_CLOSED` trigger a product refresh
  so the cart re-clamps to the new quota.
- Postgres error hints are mapped to Indonesian messages before reaching the DOM.

### Fixed

- Temporal-dead-zone bug in the `Store` IIFE: `readCart()` ran in the `state`
  initialiser while `cleanNotes()` was declared below it, and the `try/catch`
  swallowed the `ReferenceError`, silently discarding the persisted cart.
  Helpers now sit above the state literal.

### Security

- Order creation goes exclusively through `submit_jastip_order()` with the anon
  key. The client posts `{ product_id, quantity, notes }` only; prices, quotas
  and `order_code` are resolved server-side.

## [0.2.0] — 2026-11-27

Phase 2: customer storefront.
Commit [`d91b486`](https://github.com/bukupedia/Jastip-Lokal/commit/d91b486) ·
`index.html` (374 lines), `js/app.js` (858 lines), `js/config.js` (201 lines).

### Added

- Semantic storefront: trip banner (city, PO close date with relative countdown,
  ETA, DP percentage), catalog grid, category chips, search, cart drawer shell.
- Skeleton loaders plus distinct empty, "no results" and load-error states with
  retry.
- `js/config.js`: configuration guard, `escapeHTML`, integer Rupiah and date
  formatters, `safeImageUrl`, `normalizePhoneId`, `debounce`.
- `js/app.js`: `ApiService`, `Store`, `UI`, `App` modules with pub/sub state and
  toast notifications.
- Content Security Policy in a `<meta>` tag, with each CDN listed in the
  directive it needs.

### Security

- Cards are cloned from `<template>` elements and filled with `textContent`;
  there is no string-built markup anywhere, so database values cannot become
  HTML.
- Only `SUPABASE_URL` and `SUPABASE_ANON_KEY` reach the browser.

## [0.1.0] — 2026-11-27

Phase 1: database schema, Row Level Security and the atomic order RPC.
Commit [`6b70b4b`](https://github.com/bukupedia/Jastip-Lokal/commit/6b70b4b) ·
`supabase/schema.sql` (510 lines), `supabase/seed.sql`.

### Added

- Tables `trip_settings` (id = 1 singleton), `products`, `orders`,
  `order_items`.
- Constraints: `products.category` limited to
  `Kuliner | Oleh-oleh | Fashion | Kerajinan`, `orders.status` limited to
  `PENDING_DP | DP_PAID | PURCHASED | SHIPPED | COMPLETED | CANCELLED`, and
  `dp_amount + remaining_amount = total_amount`.
- RPC `submit_jastip_order(payload jsonb)`: `SECURITY DEFINER` with a pinned
  `search_path`, server-side re-pricing, ordered `FOR UPDATE` row locks, atomic
  quota deduction and order-code generation. Returns the order code, totals, DP
  percentage and status.
- Error contract: `22023` validation, `P0002` product not found, `P0003` out of
  stock, `P0004` trip closed, `P0005` trip not configured, `23505` order-code
  collision, `P0001` internal error.
- `supabase/seed.sql` with demo trip settings and six products.

### Security

- RLS enabled on every table: public read on `trip_settings` and `products`,
  insert-only for `anon` on `orders` / `order_items`, select and update on
  `orders` for `authenticated` only, admin writes on the catalogue tables.
- `anon` has no `SELECT` on `orders` or `order_items`, so `insert(...).select()`
  fails by design — customer PII stays unreadable without a session.

### Verified

Against PostgreSQL 17 with `anon` and `authenticated` roles: RLS matrix, payload
validation, server-side re-pricing, out-of-stock rollback, and a three-way
concurrent race for the last unit (exactly one order wins, quota never goes
negative).

## [0.0.0] — 2026-11-27

Repository created. No application code.

---

### Version history at a glance

| Version | Phase | Scope | Commit |
| --- | --- | --- | --- |
| 0.1.0 | 1 | Schema, RLS, order RPC | `6b70b4b` |
| 0.2.0 | 2 | Storefront catalog | `d91b486` |
| 0.3.0 | 3 | Cart, DP, checkout | `fa9baba` |
| 0.4.0 | 4 | Admin panel, deployment docs | `e370e9b` |
