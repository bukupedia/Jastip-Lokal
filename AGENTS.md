# Jastip Lokal Indonesia — Project Memory

Static site on GitHub Pages + Supabase. No build step: plain HTML/CSS/JS with
Tailwind and Font Awesome via CDN.

## Live deployment

- Storefront: <https://bukupedia.github.io/Jastip-Lokal/>
- Admin: <https://bukupedia.github.io/Jastip-Lokal/admin.html>
- Supabase project: `jnqpvvftuodmtgdtxooq` (schema applied, **v0.9.0** —
  verified 2026-11-30: `orders.payment_scheme` exists and anon reads of
  `orders` fail with 42501 (RLS intact); `submit_jastip_order` stored a DP order
  (38 000 → 19 000 due) and a FULL order (42 000 → 42 000 due, 0 balance) while
  `trip_settings.dp_percentage` stayed 50 and the FULL result reported 100, so
  the server constant governs; `payment_scheme: 'HALF'` returned
  `22023/VALIDATION_ERROR`; a payload without the key still defaulted to DP; a
  tampered `price` in the payload was ignored; live storefront quoted both
  options for a Rp 55 000 cart and toggling swapped the summary between
  27 500/27 500 and 55 000/0; a FULL checkout end-to-end produced
  `JL261130-656D04` with a scheme-aware wa.me message. Admin panel (signed in
  as the `admin-test@example.com` test operator) rendered a FULL order as
  "Menunggu Pembayaran" with a `Lunas →` next step and "Lunas Rp …/Sisa Rp 0",
  and a DP order as "Menunggu DP" with `DP Dikonfirmasi →`; cancelling four test
  orders through `admin_set_order_status` restored every quota to its seed value
  (19/15/4/30/2/25, 95 total) and dropped the pending badge to 0. Earlier in 0.8.0:
  `products.description` with `products_desc_chk`; whitespace saves as `NULL`
  and hides the panel; an `<img onerror>` payload renders as literal text.
  Earlier in 0.7.1:
  `pending_dp_expiry_minutes = 120`; `release_expired_orders()`
  answers 200 for anon and released a live order at its deadline; `is_admin()`,
  `grant_admin()` and the `admins` table all answer 42501 for anon;
  `apply_order_status()` answers 42501; operator login on the live panel reaches
  the dashboard; the "next step" button walks Menunggu DP → DP Dikonfirmasi →
  Barang Dibeli → Dikirim → Selesai with the admin recorded as event actor)
- Public sign-up is **off** on that project (Authentication → Sign In /
  Providers). Belt and braces: `is_admin()` is what authorises, not the role.
- Deploy branch: `main` (Pages, *Deploy from a branch*, `/ (root)`). If Pages is
  ever pointed at a side branch, deleting that branch takes the site down.
- 0.20.0 and 0.21.0 are applied on staging: the Setting tab loads
  `admin_timezone`, the Bank/Kurir tabs load their rows, and the products carry
  `archived_at`/`trip_id` (the FRESH/KEEP start flow and the archive/copy dialog
  work). `0.22.0` is applied on staging (2026-12-10): `admin_list_trips()` and
  `admin_set_trip_archive()` exist, so the Trips list uses the server page
  (search, archive toggle, counts) and the archive action calls the RPC. The
  panel's fallback remains for an un-migrated project; the storefront and lookup
  page do not use the new functions.
- 0.26.0/0.26.1 are applied on staging (2026-12-14): `order_fee_receipts`,
  `admin_set_order_fee_receipt()` and the private `order-receipts` bucket exist.
  A live receipt was uploaded as PNG and PDF, viewed, refreshed, replaced and
  removed through the admin fee dialog; `cek.html` showed the live link and
  "Bukti kedaluwarsa" after the stored expiry passed. Both staging accounts
  sign in (`admin-test@example.com` → `is_admin = true`, `user01@example.com` →
  `false`). The 0.26.2–0.26.4 frontend fixes are deployed: receipts survive a
  reload, an expired `Lihat` stays disabled, and a rejected non-admin sees the
  reason.

Quick production health probe with only the public anon key (each must be
`permission denied`, never `200` or a check-constraint error):

```bash
curl -s -o /dev/null -w "%{http_code}\n" "$URL/rest/v1/orders?select=id&limit=1" \
  -H "apikey: $ANON"                       # 401
curl -s -X POST "$URL/rest/v1/orders" -H "apikey: $ANON" \
  -H "Content-Type: application/json" -d '{}'   # 401, not 400/409
# the internal status helper must never be reachable by anon: 401, code 42501
curl -s -X POST "$URL/rest/v1/rpc/apply_order_status" -H "apikey: $ANON" \
  -H "Content-Type: application/json" \
  -d '{"p_order_id":"00000000-0000-4000-8000-000000000000","p_status":"CANCELLED","p_actor":null}'
```

`release_expired_orders()` accepts `Prefer: tx=rollback`, which is how to test
the sweep against production without cancelling anything.

## Layout

```
supabase/schema.sql   # tables, RLS, grants, submit_jastip_order(), admin_set_order_status(),
                      # apply_order_status(), release_expired_orders()
supabase/seed.sql     # dev-only showcase dataset (5 trips, 21 products, 12 orders)
supabase/reset-demo.sql  # dev-only reset: clears app data, keeps auth.users + admins
index.html            # Phase 2: customer storefront (markup + <template>s)
js/config.js          # CONFIG, CATEGORIES, escapeHTML, formatRupiah, …
js/app.js             # Phase 2-3: ApiService / Store / UI / App modules
admin.html            # Phase 4: admin panel shell (login + dashboard markup)
js/admin.js           # Phase 4: AdminApi / AdminStore / AdminUI / AdminApp
cek.html              # Customer order lookup ("Cek pesanan")
js/cek.js             # LookupApi / LookupUI / LookupApp
supabase/migrations/  # per-version deltas for an existing project
CHANGELOG.md          # Keep a Changelog + SemVer; one entry per phase
tests/regression.test.mjs  # npm run test:web — browser regressions that have actually bitten us
tests/db.test.mjs     # npm run test:db — PGlite: schema idempotency, RLS, RPC money/PII invariants
.github/workflows/test.yml  # CI: `npm ci && npm test` on push to main and on PRs
package.json          # dev-only: jsdom + @electric-sql/pglite, `npm test`. No build step.
```

### Demo seed and reset (dev-only)

`supabase/reset-demo.sql` clears every app table in dependency order — orders
before products before trips, and `trip_settings` before `couriers` because of
`default_courier` — and nulls `default_payment_channel` before deleting
`payment_channels` because of that foreign key. It never touches
`auth.users` or `public.admins`, so `admin-test@example.com` stays an admin and
`user01@example.com` stays a plain user. It also restarts the two identity
columns (`order_events`, `order_edits`) and deletes the ephemeral
`lookup_attempts` rows; the `lookup_rate_config` row (hash seed and tuned limits)
stays.

`supabase/seed.sql` then builds the showcase: five trips (active Bali/WITA,
upcoming Tokyo/JST, closed Kupang/WIT, archived Bandung/WIB, archived
Surabaya/WIB), 21 products across all four categories (full/low/sold-out
quotas, active and archived rows), and 12 orders covering every status, FULL
and DP, settled and unsettled balances, regular and manual couriers, tracking,
fees, all eight `order_edits` kinds, status events, consent and receipts. It is
idempotent: it deactivates the active trip before upserting the demo set,
upserts trips/products/settings by fixed id, replaces only its own orders by
fixed id, and reads `admin-test@example.com` from `auth.users` (a missing
account leaves `settled_by`/actor null rather than failing). The staging admin
is ensured with `on conflict (user_id) do nothing`; no auth row is created or
deleted. `npm test` asserts the seed covers every status/feature and that
neither file touches the auth roster. Run the reset first when you want a
clean slate, then the seed; the seed alone is safe to re-run.

`CHANGELOG.md` is the release-facing record. Add an entry under `[Unreleased]`
as work lands, and move it into a new version block when a phase is finished —
`0.x` minor bumps per phase, `1.0.0` once the site runs against a production
Supabase project.

## Hard rules

- Frontend only ever gets `SUPABASE_URL` + `SUPABASE_ANON_KEY`. Never the
  service role key.
- Never `innerHTML` with data. Use `textContent` or `escapeHTML()`.
- All money is `bigint`/integer Rupiah. No `parseFloat` on prices.
- Order creation goes through the RPC `submit_jastip_order(payload jsonb)`,
  never through direct table inserts. Prices and quotas are resolved server-side.
- `lookup_order()` never returns customer PII — no name, address or phone. It is
  reachable with the anon key, so anything it returns is effectively public.
- Fee receipts live in the private `order-receipts` Storage bucket. Only the
  metadata row (`order_fee_receipts`) is in the database; clients never write
  either directly. `admin_set_order_fee_receipt()` and
  `admin_clear_order_fee_receipt()` are the only write paths, and
  `lookup_order()` returns a signed URL only after the code + phone match and
  only while it is unexpired.

## Frontend notes (Phase 2)

- `js/app.js` is four IIFEs: `ApiService` (only Supabase caller), `Store`
  (state + pub/sub + localStorage cart), `UI` (renders, never mutates state),
  `App` (event wiring). `UI` receives `tripOpen` as an argument instead of
  reading `Store`, so rendering stays a pure function of its inputs.
- Product/cart cards are cloned from `<template>` elements and filled with
  `textContent`. There is no string-built markup anywhere, so DB values cannot
  become HTML.
- Category chips are styled from `aria-pressed` (CSS in the
  `<style type="text/tailwindcss">` block), so the accessible state and the
  visual state cannot drift apart.
- The cart lives in `localStorage` under `jastip.cart.v1` as `[{id, qty}]` and
  is re-joined with live product rows on every render (`Store.pruneCart` drops
  deleted products and clamps quantities to the current quota).
- The cart CTA opens `wa.me` with a pre-filled summary; `normalizePhoneId()`
  converts `0812…` to `62812…` because wa.me rejects the leading zero.
- CSP lives in a `<meta>` tag. If you add a CDN, add it to the right directive —
  Font Awesome needs `style-src` **and** `font-src` for cdnjs, Tailwind needs
  `script-src` for cdn.tailwindcss.com plus `'unsafe-inline'` for its config
  and `<style type="text/tailwindcss">` block.
- Supabase error text is logged to the console and replaced with a generic
  Indonesian message before it reaches the DOM (PostgREST messages leak schema
  details).

## Database contract (Phase 1, verified against PostgreSQL 17)

`products.category` is one of `Kuliner | Oleh-oleh | Fashion | Kerajinan`.

`products.quota_per_trip` is required (`>= 0`): the number the admin can bring on
one trip. `quota_available` is what is left of it and is the only number the
storefront and the order RPCs read.

`products.description` is optional (≤ 500 characters, `products_desc_chk`) and
is rendered only through `textContent` inside a `<details>` panel. It is part of
the `PRODUCT_COLUMNS` / storefront select list, so **run the schema migration
before deploying frontend code that selects it** — otherwise PostgREST answers
`42703` and the storefront shows its catalogue error.

`orders.status` is one of
`PENDING_DP | DP_PAID | PURCHASED | DISIAPKAN | SHIPPED | COMPLETED | CANCELLED`
(enforced by `orders_status_chk` — add a migration before using new values).
`DISIAPKAN` (0.15.0) sits between `PURCHASED` and `SHIPPED`; the panel only
offers it when the 0.15.0 probe passes, because an un-migrated CHECK rejects it.

`orders.tracking_number` / `tracking_url` (0.15.0) are nullable, but
`apply_order_status()` refuses to move an order to `SHIPPED` unless one of them
is set — supplied now or already on the row. The URL must be `http(s)`, which is
also re-checked in `cek.js` before it becomes an `href`.

`trip_settings.terms_text` (0.17.0) holds the buyer-facing jastip rules; blank
or `NULL` hides the consent block. `orders.terms_accepted_at` and
`orders.terms_version` are nullable audit columns: the RPC fills them only when
the payload says the buyer accepted. They are not a server-side gate — see
*Jastip terms and consent* below.

`orders` keeps the invariant `dp_amount + remaining_amount = total_amount`
(`orders_amount_sum_chk`).

### Trips and order attribution (0.11.0)

`public.trips` is one row per jastip trip. Exactly one row has `is_active = true`
— a partial unique index (`trips_one_active_idx`) enforces it, so there is no
pointer column to drift. `orders.trip_id` (FK, `on delete restrict`) says which
trip an order belonged to, and `orders.trip_city` is a snapshot of `trips.city`
at order time so an old order still reads correctly after a rename.

`trip_settings` did **not** go away: it stays the storefront's read model, and
`admin_save_trip()` / `admin_start_trip()` mirror the active trip into it in the
same transaction. That is why `js/app.js` and any cached copy of it need no
change. The panel prefers the RPCs and falls back to the old direct `UPDATE` of
`trip_settings` on `42883`/`PGRST202`, so a deploy that lands before the
migration keeps working — the trip filter and the per-row trip label stay hidden
behind a one-line note until the SQL is applied.

`submit_jastip_order()` stamps the active trip and **refuses** to create an order
when there is none (`P0005`, the same code it already used for an unconfigured
trip): an unattributed order is the problem the column exists to prevent. The
availability checks still read `trip_settings`, so a cached client sees the same
behaviour as before.

Orders placed before 0.11.0 are attributed to whatever trip was active when the
migration ran. That is a guess and the docs say so — nothing older recorded the
trip.

`loadAll()` decides attribution from the `orders` select alone. The Trips list
is a separate read and can fail without meaning the columns are missing; before
this was fixed a failed trips read hid the filter and showed the 0.11.0 note
even though every order row carried `trip_id`/`trip_city`. The note text lives
in `tpl-orders-trip-note` and is cloned into the empty `<p>` only when the
orders select actually falls back.

### Quotas are per trip (0.12.0)

`products.quota_available` is what is *left*, and orders decrement it, so it can
never say what the product was stocked with. `products.quota_per_trip` is that
allowance (`not null`, `>= 0`); `admin_start_trip(..., 'KEEP')` copies it back
into `quota_available` for every active product in the same transaction, which
is what makes "a repeat trip is stocked from scratch" true. Since 0.21.0 the
default is `FRESH`, which archives the old catalogue instead — see below. **The
order path never reads it** —
`submit_jastip_order()` and the status moves still only touch `quota_available`,
so attribution and restocking cannot change how stock is counted.

The panel edits the allowance, not the remainder, and writes the remainder as a
difference: `quota_available + (new − old)` clamped at zero, via
`quotaAvailableForCapacity()` in `config.js`. That is why saving a name change
cannot restock a product, and why `updateProduct()` also filters on the old
`quota_per_trip` — if another session moved the allowance, the difference would
be wrong, so the write matches 0 rows and the panel reloads instead of guessing
(`KUOTA_BERUBAH`).

### A new trip starts a new catalogue (0.21.0)

`admin_start_trip(p_city, p_close_date, p_arrival_estimate, p_product_mode)`
defaults to `FRESH`: the active trip is archived, the new one opens, and every
product with `archived_at is null` gets `archived_at = now()`. The rows stay for
order history (`order_items.product_id` is `ON DELETE RESTRICT`, so they could
not be deleted anyway) and for copying. `KEEP` is the explicit repeat-trip
option and keeps the old `quota_available = quota_per_trip` restock, limited to
active rows.

`products.trip_id` tags the trip a product was created for. The migration
backfills existing rows to the trip active at migration time; a `before insert`
trigger (`set_product_trip()`) stamps the active trip on new rows. It is a tag
for the copy picker, not a visibility key — visibility is `archived_at`.

`admin_copy_products(p_source_trip_id, p_items)` takes
`[{product_id, quota}]` (max 100, no duplicate ids) and inserts new rows in the
active trip with `quota_available = quota_per_trip = quota`. The source rows and
their order history are untouched. The panel's **Arsip** view lists archived
rows, restores one with **Pulihkan** (`archived_at = null`), and opens the copy
dialog with the source trip preselected; `p_source_trip_id` may be `null` for
rows that predate the trip tag.

RLS: `products_public_read` is `using (archived_at is null)` for `anon` and
`authenticated`; `products_admin_read` is `using (is_admin())` for
`authenticated`, so the panel sees the archive. `submit_jastip_order()` filters
archived rows in both the existence check and the `for update` join, and a
`v_locked` count refuses an order whose item disappeared between the two.

The old 3-argument `admin_start_trip` is dropped by the migration. A
3-argument call resolves to the new 4-argument function and defaults to
`FRESH`; the panel only sends `p_product_mode` after its product select has
confirmed `archived_at` exists, because a 4th argument against the old function
would answer `PGRST202`. A frontend-first deploy is safe: `fetchProducts()`
falls back to the pre-0.21 column list, the Trip tab locks to `KEEP` with a
note, and the archive/copy controls are hidden; the storefront sees every
product until the SQL runs.

The capability is tri-state (`null` = not probed yet, `true`/`false` = the
archive columns answered or are missing). `fetchProducts()` only writes `false`
on a schema error; a network blip leaves it unknown, so the 0.21.0 note stays
hidden and the Trip tab keeps the safe `KEEP` fallback instead of telling the
operator to run SQL. `setMigrationNote()` uses the same template trick for
`products-catalog-note` and `trip-start-products-note`: the `<p>` is empty until
a confirmed miss clones the warning in.

### The trip list scales with the trip history (0.22.0)

A trip is one per event, so `public.trips` grows without bound. The panel no
longer reads the whole table: `admin_list_trips(p_search, p_include_archived,
p_limit, p_offset)` returns `{ rows, total }` for one page, with `order_count`
and `product_count` per row. `trips_recent_idx` (`created_at desc where
archived_at is null`) is the default query. `p_search` matches the city with
`ilike`; `p_limit` is clamped to 1..200; `p_include_archived` false keeps the
active trip even if its `archived_at` is set, because the active trip is never
an archive row.

`admin_set_trip_archive(p_trip_id, p_archived)` is the only way to archive a
trip. It refuses the active trip (`22023`, hint `TRIP_ACTIVE`) and clears
`archived_at` on restore. The Trips list actions are `Arsipkan`, `Pulihkan` and
`Salin`; the copy action opens the same product dialog with the source trip
preselected, so "run a similar trip again" is one click after starting the new
trip.

The Produk tab pages 25 rows (`count: 'exact'` plus `.range()`) and the order
rows get their item names from `fetchProductsByIds()`, not from the product
page — otherwise paging the catalogue would blank the order history. The copy
dialog also reads one source trip (`fetchProductsByTrip()`), not the whole
catalogue, and its source picker has its own search.

The order trip filter's options are one page of trips (`TRIP_OPTION_LIMIT`), with
`orders-trip-search` to find an older trip; the selected trip is always kept in
the list even when it is outside the page. `renderTripsList()` is the list
renderer; `renderTripFilterOptions()` is the filter renderer. `tripCode()` in
`config.js` gives the short label (`YOG-2027-01`).

A pre-0.22 database degrades instead of failing: `fetchTrips()` falls back to
the old unbounded `trips` read, the Trips list disables its search/archive
controls and shows the migration note, the archive action writes `archived_at`
directly (the active-trip guard is client-side), and the trip-filter search is
hidden. The counts show `—` because the fallback has no server-side count. Apply
`supabase/migrations/0.22.0-trip-scaling.sql` to turn the server page on.

The 0.22.0 note is driven by `tripScaling === false`, not by a single failed
call: `null` means not probed yet and a transient read failure leaves the flag
unchanged, so the note only appears when `admin_list_trips()` is actually
missing. `renderTripsList()` receives `scalingMissing` separately from the
current page's `scalingSupported`; a failed refresh keeps the controls enabled
when the RPC has answered before. `setMigrationNote()` clones the warning from
`tpl-trips-note` only on a confirmed miss and clears the `<p>` otherwise, so a
supported database never carries the warning text in the DOM.

### Produk filters and sort (0.28.0)

The Produk tab filters and sorts **on the server**, so the controls describe the
whole catalogue rather than the 25 rows on screen. `fetchProducts()` composes an `or()` over
`name.ilike` and `store_location.ilike` (through `sanitizeFilterTerm()`, which
strips the commas and wildcards PostgREST's `or()` mini-language would
misread), `eq('category', …)`, `gt('quota_available', 0)` for `Tersedia` and
`eq('quota_available', 0)` for `Habis`. `PRODUCT_SORTS` maps each choice to `[column, ascending]` pairs and
always ends with `['id', true]`, because equal prices or quotas would otherwise
page non-deterministically.

The query lives in `AdminStore.productsQuery` (`search`, `category`,
`availability`, `sort`) and is mirrored into the controls by
`renderProductQuery()`. A filter change resets `productsPage` to 1 and re-reads;
the search input is debounced 300 ms. `productsRequestId` discards a response
that arrives after the query moved, so a slow page cannot paint over a newer
one. `productsTotal` is the server count for the filtered tab, which is what the
Prev/Next bounds and "Halaman N dari M" use. The Aktif/Arsip badges remain
global counts (`countProducts()`), not filtered ones.

An empty filtered page says "Tidak ada produk yang cocok dengan filter."; the
"Belum ada produk" copy is reserved for a genuinely empty tab. The filter menus
are rebuilt by `renderProductFilterOptions()` after a category rename/add, so the
select never offers a category the catalogue no longer has.

### Manual couriers (0.29.0)

`Tanpa kurir (Ambil sendiri)` and `Tanpa kurir (Diantar langsung)` are ordinary
rows in `public.couriers`, so the checkout menu, the Kurir tab, the order filter
and the message templates need no new column. `0.29.0-manual-couriers.sql`
inserts them, skipping either one when the list is already at the ten-courier
limit; `schema.sql` seeds them too, with the same guard, so a re-run on a full
list does not hit `COURIER_LIMIT_REACHED`. The names are 29 and 33 characters,
inside `couriers_name_len_chk` (1–40) and `submit_jastip_order()`'s 2–60 check.

`config.js` is the single source for the behaviour:
`COURIER_MANUAL_PICKUP`, `COURIER_MANUAL_DELIVERY`, `isManualCourier()`,
`courierHint()` and `manualCourierTrackingLabel()`. Checkout shows
`#co-courier-hint` under the select with the matching sentence, repainted on
every change, after `fillCouriers()` and after `resetCheckoutForm()`. The reset
call matters: without it, a new checkout after a manual-pickup order showed
`GoSend` but kept the "Ambil sendiri" advice. The hint is display only; the
stored value stays the exact courier name.

`apply_order_status()` still refuses `SHIPPED` without a tracking number or URL.
For these two couriers the admin tracking dialog pre-fills `Ambil sendiri` /
`Diantar langsung` into the resi field and shows `#tracking-manual-hint`
explaining why. That keeps the server invariant without inventing a fake
expedition receipt; the admin can still replace the text with a note.

The buyer-facing rules live in `terms_text` under "6. Kurir tanpa kurir". The
migration appends that section only when the text is non-blank and does not
already contain `Tanpa kurir (Ambil sendiri)`, and skips an append that would
exceed 5000 characters. A blank `terms_text` is the admin's "no terms" choice
and is never resurrected. `schema.sql` carries the same section in its seed.

### Branding, SEO meta and colour presets (0.30.0)

The buyer-facing brand is one jsonb bundle on the settings singleton:
`trip_settings.branding`. It holds `site_name`, `header_subtitle`,
`title_template`, `meta_description`, `meta_keywords`, `header_icon`,
`logo_url`, `banner_icon`, `banner_label`, `footer_brand` and `theme`.

One column, not eleven. These are presentational values with no joins, no
relational integrity and no money/PII, so a per-column CHECK buys little and
would make the panel's column-fallback chain eight steps longer. The migration
adds the column, a `jsonb_typeof = 'object'` + 8 KB check, and a backfill that
only fills an **empty** bundle, so a re-run never overwrites an admin's edits.
`footer_tagline` stays its own column; it is the second footer line and sits
with `footer_brand` (the bold brand line) on **Tampilan → Footer & invoice**,
though only `footer_brand` lives inside the bundle.

`normalizeBranding()` in `config.js` is the single source of truth for shapes
and limits. Both the admin (pre-save) and the storefront/`cek` (on read) run
through it. Structural fields (`site_name`, `header_subtitle`, `title_template`,
icons, `banner_label`, `theme`) fall back to the built-in defaults when blank;
optional fields (`logo_url`, `meta_description`, `meta_keywords`,
`footer_brand`) honour an explicit blank so the admin can clear them — blank
footer brand hides the element, the same "blank means blank" rule as the
tagline. Values are trimmed, whitespace-collapsed, control-character-stripped
and length-capped. The Font Awesome class is sanitised to one style + one icon
(`sanitizeFaClass`), and a logo URL must pass `safeImageUrl()` (http/https);
both are re-checked in `applyBranding`.

`buildBrandTitle()` fills `{site}` and `{city}`. With no city the `{city}` form
collapses to the static tagline rather than leaving a dangling placeholder, so
the old "Jastip {city} — …" title still appears for an active trip and the
generic title when there is none. `app.js` passes the city from the trip, and
`cek.html` sets its own "Cek Pesanan — {site}" title with `title: false`.

**Colour presets are data, not code.** `THEMES` in `config.js` carries eight
full 50–900 ramps (teal default, terracotta, navy, berry, indigo, charcoal,
crimson, forest — 0.31.0 dropped amber). Buyer pages map
`brand-N` to `rgb(var(--brand-N) / <alpha-value>)`, which keeps the opacity
utilities (`bg-brand-700/90`, `ring-brand-500/20`, `shadow-brand-900/10`) working
where a plain `var(--brand-600)` would drop the alpha. `applyTheme()` sets the
ten variables plus `theme-color` and caches the resolved values in
`localStorage['jastip.theme.v1']`; an inline `<head>` script restores them
before first paint so a reload does not flash the default. A preset is only
applied when its key is known — `normalizeTheme()` maps anything else to
`teal`. Every preset's `500`, `600` and `700` stops are checked for AA contrast
against white in `tests/regression.test.mjs`, because the banner gradient runs
`800 → 700 → 500` under white text and the buttons are `600` with white text.

The **admin panel stays on its fixed functional palette** on purpose: the status
pills, quota badges and destructive buttons use semantic emerald/rose/amber, and
an operator reading dense tables benefits from stable contrast. The Tampilan
tab previews the buyer theme with the preset hexes directly, so the panel
itself never re-themes. If that ever changes, the mechanism is shared and only
the admin page's Tailwind config needs the `var()` mapping.

The favicon reuses the logo when it is a safe http(s) URL; otherwise
`faviconHref()` generates a letter-mark SVG (site initial, preset colour) as a
`data:` URI, which the existing `img-src data:` CSP already allows. The Font
Awesome icon is **not** rendered into a favicon — that needs the webfont on a
canvas and is not worth the fragility. A blank `logo_url` keeps the icon.

`cek.js` reads `branding` in its own small `trip_settings` select (the lookup
payload does not carry it) and applies it with `{ meta: false }` so the page
keeps its own `noindex` description. A database without the column returns null
and the page keeps its built-in defaults.

The Tampilan tab probes the column through the same `TRIP_COLUMN_SETS`
walk-back as the other settings: a pre-0.30 database shows the note from
`tpl-branding-note`, locks the form, and the storefront/`cek` keep their
defaults. Frontend-first is safe. Apply
`supabase/migrations/0.30.0-branding-theme.sql` before deploying if you want the
tab live on day one.

Verified live on 2026-12-16 against the staging project, with the migration
applied in the SQL Editor and `main` deployed to Pages. The storefront and
`cek.html` painted the teal defaults (header, banner label, footer brand and
tagline). The Tampilan tab loaded the live bundle with no migration note;
saving `Navy` plus a temporary site name updated the in-form preview, showed
"Tampilan toko disimpan." with a timestamp, and both buyer pages picked up the
new name and navy ramp on reload. The bundle was then restored byte-for-byte
through the admin's authenticated `PATCH` (the anon read matched the pre-test
object) and the storefront returned to teal. `user01@example.com` (non-admin)
saw "Akun ini tidak terdaftar sebagai admin." with no dashboard, and the admin
session ended cleanly.

### Tampilan polish, invoice branding and six presets (0.31.0)

Frontend-only: `invoice_note` rides inside the existing `branding` jsonb, and
the two new presets need no column, so there is no SQL to apply.

The form is five `<fieldset>` groups — *Identitas & SEO*, *Ikon & logo*,
*Banner trip*, *Footer & invoice*, *Skema warna* — so a long tab reads as short
sections on a phone. The footer brand and the invoice note share the last
content group because they are the same kind of thing: site copy that prints.
`setBrandingAvailable()` still disables every `input`/`textarea`/`select`/
`button` in the form on a pre-0.30 database, which is why the quick-pick buttons
are disabled there too.

`Ikon banner trip` carries seven quick-picks (`data-banner-icon` on
`#brand-banner-icon-picks`) that write into the same text field; they are
`type="button"` so a tap never submits the form, and each has an `aria-label`.
The helper text names the `fa-solid fa-…` format, links to the Font Awesome
free-solid browser (`target="_blank" rel="noopener"`; CSP allows links) and
states the fallback. That fallback is real now: `readBrandingForm()` stores
`sanitizeFaClass(value)` instead of rejecting junk, so a typo saves as the
default icon and the live preview shows it before the save. The logo URL is
still validated because a bad URL would break the `<img>` and the favicon.

**Colour presets are a swatch grid, not a select.** `#brand-theme` is a
`<div>` filled once from `THEMES` by `renderBrandingThemeOptions()`; each preset
is a radio (`name="theme"`) with `peer` styling so `peer-checked:` marks the
active chip. The grid is `grid-cols-2` on mobile and `sm:grid-cols-4` on
desktop (2×4 / 4×2). `renderBrandingThemeOptions()` only re-checks the current
radio on later calls, so filling the form cannot discard a tap, and
`selectedBrandingTheme()` / `setBrandingTheme()` are the only readers/writers
(`AdminApp` calls them through `AdminUI`, same rule as `categoryList()`).

Eight presets: Teal (default), Terracotta, Navy, Berry, Indigo, Charcoal,
Crimson, Forest. `Amber` was dropped because it read too close to Terracotta. A
stored `amber` is not an
error: `normalizeTheme()` maps it through `THEME_ALIASES` to `terracotta`, so an
old record keeps a warm palette. Every preset still has to clear AA contrast
for white text at `500`/`600`/`700` — the test loops `THEMES`, so a new preset
cannot land unchecked.

Verified live on 2026-12-19 against staging and Pages (`main` at `1515ac6`):
the Tampilan grid rendered all eight swatches in 2×4, selecting `Crimson` and
then `Forest` repainted the in-form preview, **Simpan tampilan** stored each
theme, and both the storefront and `cek.html` painted the matching ramp on
reload. The bundle was then restored to `charcoal` through the same save; the
anon read matched the pre-test object exactly, tagline included.

`branding.invoice_note` (≤ 500 chars) is the multi-line footer of the invoice.
It is an *optional* field: an explicit blank clears it and hides the paragraph,
while a bundle without the key gets `DEFAULT_BRANDING.invoice_note` (the
unboxing sentence `cek.html` used to hard-code). `normalizeBranding()` has a
`multiline()` variant for it — CRLF becomes LF, trailing spaces and blank runs
collapse, other control characters are stripped, and line breaks survive
because they are the point. `BRANDING_LIMITS.invoice_note` is the cap the form
validates against.

`invoiceSummary(order, { …, branding })` now carries `siteName`,
`invoiceNote` and `cancelled`. Both builders print `siteName` (fallback
`Jastip Lokal`) with `Invoice pesanan` underneath, so a rebranded store stops
sending bills headed "Jastip Lokal". The admin passes
`AdminStore.get().trip?.branding`; `cek.js` keeps the bundle it already reads in
`LookupUI.setBranding()`, which repaints an invoice that was rendered before the
branding read landed.

**The status row is gone from the invoice.** A bill is items, fees and the
`Dibayar`/`Sisa` totals; the workflow lives in the panel's table. A
`CANCELLED` order keeps a small `Dibatalkan` badge in the header (and a
`DIBATALKAN — invoice ini tidak berlaku.` line in `invoiceText()`), because a
voided invoice must not read as active. `summary.status` / `statusText` stay in
the model for the badges on screen; only the printed rows dropped them.

### The footer tagline joined the Tampilan tab (0.31.1)

`Teks footer` (`footer_tagline`) used to be the odd one out: `Teks branding
footer` and `Catatan bawah invoice` sat on Tampilan while the second footer line
sat on Setting, so the live preview could not show the footer the buyer actually
sees. It now lives in the same `Footer & invoice` fieldset, under `Teks branding
footer`, and Setting is strictly operational (`WhatsApp admin`, `Zona waktu
trip`, `Syarat & Ketentuan`).

The column did **not** move into the `branding` bundle. It stays
`trip_settings.footer_tagline` so `renderFooterTagline()` and the 0.13.0 CHECK
keep working, and `saveBranding()` writes `{ branding, footer_tagline }` in one
`update` — one save button, one toast, no new RPC and no migration. `readBrandingForm()`
validates the 200-character limit and returns `footer_tagline: tagline || null`,
so blank still stores `NULL`.

Two ordering rules matter:

- `saveBranding()` destructures the column out of the patch before
  `normalizeBranding()` sees it, and only writes it when `'footer_tagline' in
  patch`. An absent key means "leave the column alone"; otherwise a caller that
  forgot the field would silently wipe the tagline.
- `setTaglineAvailable()` locks the input when `taglineSupported` is false *or*
  the whole tab is locked (`!AdminApi.supportsBranding()`), and only names the
  0.13.0 migration when the rest of the tab works. Without the second half,
  `setBrandingAvailable(false)` on a pre-0.30 database would be undone by the
  next call and leave one live field inside a disabled form.

The preview paints the tagline under the footer brand line and hides the row
when it trims to nothing, exactly like `renderFooterTagline()` — the preview
receives it as a sibling of the bundle (`{ ...branding, tagline }`), because
`normalizeBranding()` drops unknown keys by design.

A project on 0.13.0–0.29.x (tagline column, no branding column) can no longer
edit the tagline from the panel until 0.30.0 lands, since the whole tab is
gated on `branding`. That is the documented cost of the move: `schema.sql`
carries both columns, and 0.13.0 always precedes 0.30.0 in the deployment list.

Verified live on 2026-12-17 with the staging accounts (`admin-test@example.com`
as admin, signed in on the deployed panel). Tampilan → *Footer & invoice* showed
the live tagline; typing a replacement repainted the preview line under
`Footer: …` before saving; **Simpan tampilan** answered "Tampilan toko
disimpan." and stored it in one update (`branding` came back byte-identical to
the pre-test bundle, so the split write does not disturb the jsonb). The
storefront and `cek.html` footers both showed the new line on reload. Saving a
single space stored `NULL`, the preview dropped the line, and both pages hid the
tagline while keeping the footer brand. The original sentence was then restored
and re-verified on both pages; the bundle was unchanged throughout. The Setting
tab now carries exactly WhatsApp admin, Zona waktu trip and Syarat & Ketentuan.
Invoices were checked in the same session: a `Disiapkan` order printed
`Jastip Lokalindo` over `INVOICE PESANAN` with no status anywhere, and a
`CANCELLED` order added only the rose `DIBATALKAN` badge; both carried the
invoice note at the bottom.

The session also confirmed two things worth remembering: the Trip tab renders
empty for a moment after `enterDashboard()` (the first screenshot caught it
before `loadAll()` resolved — a reload showed the trip, 20 orders and the trip
list), and the save toast's "Terakhir disimpan" uses the operator's browser
clock, so a machine whose clock is off prints a wrong date there.

Earlier, the same pair was checked on PGlite with the real `schema.sql`: the
exact pair `saveBranding()` sends — `update trip_settings set branding = $1::jsonb,
footer_tagline = $2 where id = 1` — updated one row and stored both; a `null`
tagline stored `NULL`; 201 characters answered `23514` (the 0.13.0 CHECK); an
`anon` caller sending the same pair answered `42501`. `npm test` covers the
payload shape (`footer_tagline` split out of the patch, skipped when
`taglineSupported` is false, blank → `null`), the field's new home in the
`Footer & invoice` fieldset, and `renderBrandingPreview()` run for real in jsdom
(text, blank-hides-row, no markup). Deployed on `main` the same day: the live
`admin.html` carries one `#brand-tagline` and no `#setting-tagline`, and the
storefront footer still paints the live tagline from `trip_settings`. The
signed-in click-through (type a tagline, save, watch the preview and the footer)
was not repeated in that session — it needs the staging admin password — but the
save path is the same `PATCH` + `fetchTrip()` the tab already used.

### Payment channels are destinations; the scheme is still DP/FULL (0.38.0)

`public.payment_channels` is the buyer-facing destination list: one row per
bank account, static QRIS, or e-wallet number. `kind` is `BANK | QRIS | EWALLET`;
`PROVIDER`/`LABEL` are copy, and the kind-specific fields are
`account_number`/`account_holder_name` for BANK and EWALLET, or
`qr_object_path`/`qr_image_url` for QRIS. Rows carry `is_active` and
`sort_order`; inactive rows stay for history but buyers never see them. The
table is capped at ten by `enforce_payment_channel_limit()`, and at most one
QRIS may be active (`payment_channels_one_active_qris_idx`).

The wording split matters: **Skema pembayaran** is the DP 50% / Full Payment
choice (`orders.payment_scheme`), while **Metode pembayaran** is the destination
(bank/QRIS/e-wallet). Do not use one label for the other. The admin Trip select
reads `Skema pembayaran default`; the Metode tab reads
`Metode pembayaran default`.

RLS is enabled and buyers see only `is_active` rows. The panel's `select` also
returns inactive rows through `payment_channels_admin_read`, and no client role
holds INSERT/UPDATE/DELETE. The only write paths are
`admin_save_payment_channel(patch jsonb)`, `admin_set_payment_channel_active`,
`admin_delete_payment_channel` and `admin_set_default_payment_channel`, all
`SECURITY DEFINER` + `assert_admin()`. Deleting is refused while active; the
panel makes the operator deactivate first. Deactivating the default clears
`trip_settings.default_payment_channel` in the same transaction, which is why
the panel also clears its local trip copy before repainting.

`trip_settings.default_payment_channel` is the checkout preselect. An explicit
`payment_channel_id` wins; otherwise `submit_jastip_order()` uses the active
default, then the first active row. An inactive or unknown explicit id answers
`PAYMENT_CHANNEL_INACTIVE` / `PAYMENT_CHANNEL_NOT_FOUND`; an inactive default is
ignored rather than blocking checkout, because an admin can still write that
column directly. The order stores both `payment_channel_id` and an immutable
`payment_channel` jsonb snapshot (id, kind, provider, label, account number,
holder, QR URL, instructions). Invoices and `lookup_order()` read the snapshot,
so editing or deleting the channel later does not rewrite an old bill.

Static QRIS images live in the public `payment-assets` Storage bucket
(`0.38.1`): public read is intentional because the image is buyer-facing copy,
writes are `is_admin()` only, paths are pinned to `qris/%`, and the bucket
limits files to 2 MB JPEG/PNG/WebP. `schema.sql` carries the table and RPCs;
`0.38.0-payment-channels.sql` adds them to an existing project, then
`0.38.1-payment-assets-storage.sql` creates the bucket and policies.

The 0.38.0 frontend degraded on a pre-0.38 project: `fetchPaymentChannels()`
treated the missing table as an empty list, the storefront kept its legacy
ranked `bank_accounts` block, the panel hid the **Metode** tab with the
migration note, and `submit_jastip_order()` without the channel key still
created the order. **0.39.0 removed that fallback** — the panel and storefront
read `payment_channels` only, so the migrations must land first. The
channel fallbacks `normalizePaymentChannel()`, `paymentChannelKindLabel()`,
`formatPaymentChannel()`, `paymentChannelInstructions()` and
`PAYMENT_CHANNEL_KINDS` live in `config.js`, so the storefront, `cek.html` and
the panel share one shape.

Verified on PGlite with the real files: `schema.sql` twice, 0.38.0 twice, an
active BANK, an inactive EWALLET that `anon` cannot see, an admin seeing both,
an inactive default refused with `PAYMENT_DEFAULT_INACTIVE`, the default set and
cleared, a channel order storing the snapshot, `lookup_order()` returning it
with no PII, an `anon` direct insert refused with `42501`, and RLS actually
enabled (the first draft forgot `enable row level security`, which the test
caught). `npm test` covers the admin tab markup and the storefront template.

Live on 2026-12-25 against the staging project and Pages (`main` at `0fe7194`):
the **Metode** tab listed BCA (default), Mandiri and an inactive BNI; the
storefront checkout headed the two choices **Skema Pembayaran** and **Metode
Pembayaran**, selected BCA by default, and switched to Mandiri or QRIS on a tap.
A 68-byte PNG uploaded to `payment-assets/qris/e2e-*.png` answered 200, the
public URL returned `image/png` with matching bytes, and the QRIS row rendered
`Gambar QRIS tersedia`. A QRIS checkout produced `JL261226-04A0FC` with the
snapshot and a wa.me message naming `QRIS E2E Staging`; `cek.html` showed
`Metode QRIS E2E Staging` and the DP invoice. Anon reads returned only BCA and
Mandiri, never BNI or the inactive QRIS, while the admin read returned all four.
The test order was cancelled (quota restored) and the QRIS row deactivated; it
cannot be deleted because `admin_delete_payment_channel()` refuses a channel
that an order still references (`CHANNEL_IN_USE`), which is why the cancelled
order and inactive QRIS row remain as staging residue.

A `select`/`delete` policy regression is easy to reintroduce here: the first
draft enabled policies but not RLS, so one `alter table ... enable row level
security` is now asserted by the DB suite. The bucket is public on purpose
(buyers render the image) and every write policy pins `qris/%` plus
`is_admin()`.

### Settlement is a money event, not a status (0.32.0)

A DP order can owe money while its workflow has already moved on. The status
enum stays the seven values it had: `orders.settled_at` (timestamptz) and
`orders.settled_by` (uuid) record that the remaining balance was collected, when
and by whom. `dp_amount` is still the deposit, `remaining_amount` is still the
billed balance, and `orders_amount_sum_chk` is untouched. A pre-0.32 order has
`settled_at is null`, which reads as "not settled" — no backfill.

`paymentState(order)` in `config.js` is the one display rule:
`CANCELLED → null`, `PENDING_DP → UNPAID`, `settled_at`/`settled` or
`remaining_amount <= 0 → SETTLED`, otherwise `BALANCE_DUE`. Its labels are
`Belum bayar`, `Belum lunas`, `Lunas`. `hasOutstandingBalance()` returns false
for a cancelled or settled order, so the balance-reminder template and the
`Sisa` row disappear together.

`admin_settle_order(p_order_id)` is the only write path. It is
`SECURITY DEFINER`, calls `assert_admin()`, locks the order, writes one
`order_edits` row of kind `SETTLEMENT`, and is idempotent: an already-settled
order or a zero balance returns `{ changed: false }` and writes nothing. It
refuses `PENDING_DP` (`PAYMENT_PENDING` — there is no balance before the
deposit) and `CANCELLED` (`ORDER_FINAL`). It is deliberately allowed on an
archived trip: it records money already received and does not move the bill.
Granted to `authenticated` only; `anon` and `service_role` hold no execute.

`freeze_settled_amounts()` is a `before update` trigger on `orders` that refuses
any change to `total_amount`, `dp_amount` or `remaining_amount` once
`settled_at` is set (`ORDER_SETTLED`). A trigger, not two function bodies,
because `admin_update_order_items()` and `admin_set_order_fees()` both
re-derive `remaining_amount` from `total - dp`, and a later RPC would have to
remember the rule too. `admin_settle_order()` only writes `settled_at` /
`settled_by`, so it passes.

The `Dikirim` guard lives in `apply_order_status()`, which gains a sixth
argument `p_allow_unpaid boolean default false`. It refuses `SHIPPED` when the
order is `DP`, `settled_at is null` and `remaining_amount > 0`, answering
`P0006` / `BALANCE_OUTSTANDING`. The override is an explicit operator decision
and writes an `UNPAID_SHIP` `order_edits` row with the balance and the override
flag. `admin_set_order_status()` gains the same fifth argument and re-raises
`P0006`; `release_expired_orders()` still calls `apply_order_status()`
positionally with three arguments, which resolves to the new form. The migration
drops the old five-argument `apply_order_status` and four-argument
`admin_set_order_status` first, or PostgREST would answer `PGRST203`.

The panel probes `admin_settle_order` with a sentinel id (`supportsSettlement()`)
and adds `settled_at, settled_by` as a fifth optional select pair
(`ORDER_SELECT_SETTLEMENT`, tri-state like the receipt pair). The row badge and
the **Tandai lunas** button are driven by `paymentState(order)`; the button only
shows while `BALANCE_DUE` and the RPC exists. The shipping dialog shows the
outstanding amount and the *Kirim tanpa pelunasan* checkbox only when
`supportsSettlement()` and `hasOutstandingBalance(order)`; `setOrderStatus()`
sends `p_allow_unpaid` only after the probe, because a pre-0.32 function would
answer `PGRST202` and break every status change. A frontend-first deploy is
safe: the badge still reads from `remaining_amount`, the settle action and the
override are hidden, and `cek.html` treats a missing `settled` key as not
settled.

`lookup_order()` returns `settled` (boolean) and `settled_at`; still no
`customer_name`, `shipping_address` or `customer_wa`. `invoiceSummary()` sets
`paid = total` and `remaining = 0` when settled (the deposit column is not
rewritten), `invoiceText()` adds `Lunas pada …`, and both printed sheets use the
same model. `cek.html` hides the `Sisa` row, prints `Lunas pada …`, and its hint
comes from `statusHint(status, scheme, settled)`.

Apply `supabase/migrations/0.32.0-order-settlement.sql` before the frontend.
`npm test` covers `paymentState`, the settled invoice math, the template and
lookup gating, the migration/schema agreement, and the admin/lookup wiring.
PGlite checks (22) covered `schema.sql` twice, 0.32.0 twice, a DP order settled
after `DP_PAID`, the frozen amounts, `SETTLEMENT`/`UNPAID_SHIP` audit rows, the
blocked and overridden `SHIPPED`, the `PENDING_DP`/`CANCELLED` refusals,
`lookup_order()` state with no PII, and `anon` refused.

### Settlement-aware terms (0.33.0)

`trip_settings.terms_text` now spells out the 1x24-hour remaining-balance
deadline, the `DP hangus` / item-becomes-admin's-property rule for a missed
settlement, the no-settlement/no-shipping guard and its audited override,
additional fees and the frozen total after `Lunas`, the Rp 10.000 / 5%
price-change threshold, the out-of-stock refund, the unboxing video rule, the
7-day / 2x24-hour self-pickup split, and a short privacy note. The default is
4,913 characters, inside the 5,000-character `trip_settings_terms_len_chk`.

`schema.sql` seeds the new text for fresh projects. Existing projects apply
`supabase/migrations/0.33.0-terms-settlement-update.sql`, which updates the
singleton **only while the row still matches the old default**. The comparison
normalises whitespace (`regexp_replace(..., '[[:space:]]+', ' ', 'g')`), so the
live CRLF copy matches, and it accepts either the old full default or the old
0.17.0 text without the manual-courier section. A customized row and a blank
row are left alone; a re-run on the new text is a no-op. The migration is a
`do` block, not an RPC, so it is run once from the SQL editor and needs no
grant.

Pasting the delta into the Supabase SQL Editor can store `terms_text` with
CRLF line breaks: the row then reports 4,958 characters instead of 4,913
(45 line breaks, one extra `\r` each). That is a line-ending artifact, not a
wording change, and the migration guard normalises whitespace, so a re-run
still reports "already up to date". `termsVersion()` hashes the exact stored
string, though, so saving once in **Setting → Syarat & Ketentuan** converts
the row to LF and changes the consent token, prompting buyers to accept the
same wording again. To keep the row byte-identical to `schema.sql`, run
`update public.trip_settings set terms_text = replace(terms_text, E'\r\n', E'\n')
where id = 1;`. Verified live on 2026-12-19: that normalisation left the row at
4,913/LF, identical to the default.

### The footer line is site copy (0.13.0)

`trip_settings` is the settings singleton, not just the trip mirror: the banner
fields, the WhatsApp number, the DP window, `footer_tagline` and `terms_text`
all live on row 1. The tagline is read by both `index.html` and `cek.html`
through `renderFooterTagline()` in `config.js` — one helper so the two footers
cannot drift — and edited on **Tampilan → Footer & invoice** (it moved there
from Setting in 0.31.1), not Trip.

Blank means blank. The value is trimmed, stored as `NULL`, and the element keeps
its `hidden` class; there is no fallback sentence in the JavaScript and none in
the markup (the `<p>` ships empty). If you are tempted to add one, that is the
behaviour the feature was asked for.

It is **not** written through `admin_save_trip()`. That RPC keeps `trips` and the
`trip_settings` mirror in step; the tagline is not trip state, so the panel
writes it with a plain `update` under the existing admin policy. That also means
this migration does not have to restate the RPC body, and a tagline failure
cannot roll back a trip save. Since the move it rides on `saveBranding()`'s
single `update` (`{ branding, footer_tagline }`), not on `saveSettings()`:
`saveBranding` strips the column out of the patch before `normalizeBranding()`
sees it, writes `NULL` for a blank value, and skips the column entirely when
`taglineSupported` is false, because a pre-0.13.0 database would reject the whole
update. An absent key means "leave it alone", so no caller can clear the tagline
by omission.

The migration carries the sentence the pages used to hard-code into the column,
but only when it is *adding* the column (guarded by `information_schema`). A
re-run must not resurrect a tagline an admin cleared.

### Settings columns arrive one at a time (0.13.0–0.18.0)

`default_payment_scheme`, `terms_text` and `admin_timezone` are written the same
way, and their migrations land independently, so the panel tracks a capability
flag per column (`taglineSupported`, `schemeSupported`, `termsSupported`,
`timezoneSupported`). `fetchTrip()` walks the column lists newest-first
(`TRIP_COLUMNS` → `TRIP_COLUMNS_NO_TIMEZONE` → `TRIP_COLUMNS_NO_TERMS` →
`TRIP_COLUMNS_NO_SCHEME` → `TRIP_COLUMNS_BASE`) and sets the flags from which
list answered: a database with 0.13.0 but not 0.18.0 keeps the tagline field and
locks the timezone input. One `update` carries every supported setting, so four
flags never mean four round trips.

The Setting tab owns `admin_whatsapp`, `terms_text` and `admin_timezone`;
`saveSettings()` writes them directly to row 1 under the existing admin policy.
`footer_tagline` moved to Tampilan in 0.31.1 and is written by `saveBranding()`
(see above) — it keeps its own `taglineSupported` flag, which now locks just that
one field. Trip state (`destination_city`, `close_date`,
`arrival_estimate`, `is_open`, `default_payment_scheme`) stays on
`admin_save_trip()` / the Trip form. Do not put store-wide fields back into the
trip RPC: a settings failure must not roll back a trip save, and
`admin_save_trip()` already treats an absent key as "leave it alone".

### The trip timezone is display state (0.18.0/0.20.0/0.37.0)

From 0.37.0, `trips.timezone` is the authoritative IANA display zone for that
trip. `orders.trip_timezone` snapshots it when the order is created and the
order-code date prefix is computed in that zone, so an old order keeps the zone
it was placed in after a later trip changes. `trip_settings.admin_timezone`
stays as the active trip's mirror: the storefront still reads it, `trip_settings`
is still the storefront's read model, and a pre-0.37 panel can still write it.
A compatibility trigger (`trip_settings_sync_active_timezone`) copies such a
legacy write into the active trip and leaves historical orders alone. The stored
`close_date` remains a `timestamptz` and every open/closed check stays absolute,
so changing the zone changes the label, never the deadline.

`safe_timezone()` is the read-side fallback (unknown/blank → `Asia/Jakarta`) and
`require_timezone()` is the write gate (unknown → `22023/VALIDATION_ERROR`); both
are internal functions, revoked from every client role. A `before insert or
update of timezone` trigger on `trips` runs the write gate, so a direct PostgREST
update cannot store junk. `trips_recent_idx` and `admin_list_trips()` now return
`timezone` with each row.

`formatDateTimeId()` accepts `{ timeZone }` for one row (trip lists, order rows,
dashboard dates, invoices) without changing the page zone; `tripLabel()` and
`tripCode()` use the trip's own zone. `isValidTimezone()` guards a value because
a typo would make `Intl.DateTimeFormat` throw a `RangeError` and blank every date.
`normalizeTimezone()` is still the only fallback — invalid, blank or absent
becomes `Asia/Jakarta`, never the browser's local zone. It also accepts the
human abbreviations `WIB`/`WITA`/`WIT` and `GMT±…` strings.

The **Trip** tab and **Mulai trip baru** dialog present `TIMEZONE_OPTIONS` with
the local labels `WIB (GMT+7)`, `WITA (GMT+8)`, `WIT (GMT+9)` and `JST (GMT+9)`
for `Asia/Jakarta`, `Asia/Makassar`, `Asia/Jayapura` and `Asia/Tokyo`; other
entries keep their GMT label. The label is display only; the option value
written to the column stays IANA. `renderTripTimezoneOptions()`,
`renderStartTripTimezoneOptions()` and `renderTimezoneOptions()` keep a stored
zone outside the menu selectable as one legacy option. The admin saves the zone
through `admin_save_trip({ timezone })` / `admin_start_trip(..., p_timezone)`;
the panel sends the new argument only after `supportsTripTimezone()` confirms the
column, because a pre-0.37 function would answer `PGRST202`.

Setting keeps `admin_timezone` hidden as soon as `supportsTripTimezone()`
confirms `trips.timezone`, so there is only one editor;
`saveSettings()` also stops writing it once that probe succeeds, so a stale
field cannot copy an old zone back over the active trip. The wrapper must stay
in the cached-handle list (`setting-timezone-field`), or `setTimezoneMode()`
silently toggles an undefined handle — that shipped once and left the legacy
field visible on a 0.37 database. On a pre-0.37 project the Setting field
remains visible as the only editor and the panel shows
`tpl-trip-timezone-note`.

The Trip form's `datetime-local` value is read and written in the selected trip
zone: `toZonedDateTimeInput()` for display and `fromZonedDateTimeInput()` for
parsing, which returns `null` for a malformed value or a wall clock inside a DST
gap. Do not go back to `new Date(value).toISOString()`: that silently interprets
the typed clock in the browser's zone, so an admin in WITA would save a close
date one hour off from the one the banner shows.

`js/app.js` requests `admin_timezone` in the newest `TRIP_COLUMN_SETS` entry.
If an older fallback list answered instead, `attachAdminTimezone()` asks for that
one column alone; a missing column or network failure is non-fatal and leaves the
page on WIB. `App.load()` and `refreshTrip()` call `setDisplayTimezone()` before
`Store.setState()`, because that notification is what paints the banner.
`cek.js` prefers the `trip_timezone` field returned by `lookup_order()` and falls
back to `admin_timezone` for a pre-0.37 function. The order-code date prefix uses
the validated trip zone, with `Asia/Jakarta` as the fallback when the value is
not in `pg_timezone_names`.

Verified live on 2026-12-25 against staging after the 0.37.0 migration: the Trip
tab showed `WITA (GMT+8)` in an enabled selector, **Mulai trip baru** defaulted
to the same zone, the Setting tab showed only WhatsApp and Syarat & Ketentuan,
and all 12 seeded orders rendered `WITA` timestamps in the rows. `cek.html`
returned `trip_timezone: "Asia/Makassar"` for `JL261210-A10001`. The same pass
caught the missing `setting-timezone-field` handle; it is fixed in `8df89ac` and
covered by a jsdom toggle test.

### The legacy bank roster is retired (0.39.0)

0.18.0–0.38.x shipped `public.bank_accounts` as a two-slot public read model
(`selected_rank` 1/2 = shown to buyers, `NULL` = hidden) with
`admin_set_bank_selection(uuid[])` as the only rank writer. 0.38.0 copied those
rows into `payment_channels` and kept the table for one release; 0.39.0 drops
it. Do not reintroduce it, and do not read `bank_accounts` from any client: the
panel's **Bank** tab, its form/list, `fetchBankAccounts()`, the checkout
`#checkout-banks` block and `formatBankAccount(s)` are all gone.

`supabase/migrations/0.39.0-retire-bank-accounts.sql` is the only historical
bridge. It copies any bank row whose id is not already a channel, sets the
former rank 1 as `trip_settings.default_payment_channel` **only when no default
exists**, then drops `admin_set_bank_selection()`, the table (and its indexes,
policies, grants, limit trigger and delete guard) and the two helper functions.
It returns early when the table is already gone, so a re-run is a no-op, and it
raises `PAYMENT_CHANNELS_MISSING` when 0.38.0 never ran. The `0.38.0` backfill
is wrapped in `to_regclass('public.bank_accounts') is not null` for the same
reason: that file must stay replayable after the table is dropped.

The buyer-facing destination is the order's `payment_channel` snapshot
(`payment_channels` is the editable roster). `formatPaymentChannel()` falls back
to the literal `rekening admin`, so an order whose channel row was deleted still
prints an instruction instead of a blank.

0.39.0 also kept `{{akun_bank}}`/`{{akun_bank_1}}`/`{{akun_bank_2}}` as aliases of
that snapshot through `legacyBankTokens()` for overrides saved before payment
channels. **0.40.0 removed them** — see *The akun_bank aliases are retired*
below.

This release is **not** frontend-first-safe: the new panel and storefront no
longer read `bank_accounts`, so apply `0.38.0`, `0.38.1` and `0.39.0` before
deploying. Compare 0.13.0–0.38.x, where a missing column disabled one field.

Verified live on 2026-12-26 against staging (migration applied in the SQL
Editor) and Pages (`main` at `764532a`): `bank_accounts` answers
`404/PGRST205`, `admin_set_bank_selection` answers `404`, the anon channel read
returns exactly BCA, Mandiri and QRIS E2E Staging, and the unchanged security
probes still answer `401` for `orders`, `apply_order_status` and `admins`. The
storefront checkout headed **Skema Pembayaran** and **Metode Pembayaran** and
offered the three live channels with BCA preselected; choosing QRIS swapped the
card to the QR image and `JL261226-C08E6C` stored `kind: QRIS` with the image
URL in its wa.me message, while `JL261226-36D6D7` (default BCA) stored
`kind: BANK` with `account_number`/`account_holder_name`. Both payloads from
`lookup_order()` carried the snapshot and no PII, `cek.html` showed
`Metode BCA`, and `invoiceText()` printed `Metode: BCA 1234567890 a.n. Jastip
Lokal Bali` / `Metode: QRIS E2E Staging`. Running the deployed `config.js`
against the live BCA payload rendered `{{akun_bank}}` and `{{akun_bank_1}}` as
that bank label, `{{akun_bank_2}}` as an empty string, and
`unknownMessageTokens()` flagged nothing. That alias check is history: 0.40.0
removed the tokens (next section). Two gaps in that pass: no e-wallet is
active on staging (its copy was checked through the deployed helpers only —
`E-wallet`, `GoPay 081200000000 a.n. …`), and the signed-in **Metode** tab
click-through was not repeated for want of the staging admin password; the
deployed `admin.html` carries `#tab-metode`/`#panel-metode` and no `tab-bank`
or `panel-bank`. Both test orders are `PENDING_DP` and will expire on their own,
returning stock.

### The akun_bank aliases are retired (0.40.0)

Staging carries no real trips, products, orders or customers, so the
one-release compatibility window 0.39.0 opened has no data worth protecting.
0.40.0 closes it: `legacyBankTokens()` is deleted, `{{akun_bank}}`,
`{{akun_bank_1}}` and `{{akun_bank_2}}` are gone from `MESSAGE_TOKENS`, and the
three defaults that used them (`confirmed`, `payment_reminder`,
`remaining_balance`) now say `{{metode_pembayaran}}`. `buildContactLink()` fills
only `metode_pembayaran` (the formatted snapshot, `—` when the order has none),
`instruksi_pembayaran` (`paymentChannelInstructions()`) and `qris_url` (the QR
image URL, `—` for bank and e-wallet orders). `supabase/seed.sql`'s demo
override uses the same token.

Removing a token is not cosmetic. `renderMessageTemplate()` leaves an unknown
token visible on purpose, so a saved override that still says `{{akun_bank}}`
would send the buyer a literal placeholder, and `unknownMessageTokens()` now
refuses to save one. `supabase/migrations/0.40.0-message-token-rename.sql` is the
data half: a `do` block that rewrites `trip_settings.message_templates`, mapping
`{{akun_bank}}`/`{{akun_bank_1}}` to `{{metode_pembayaran}}` and deleting
`{{akun_bank_2}}` (it was always empty), tolerating spacing inside the braces,
skipping non-string values, and leaving the row untouched when nothing matched.
It is idempotent and reports a no-op the second time. It only touches the saved
overrides; the defaults live in `config.js`.

Apply the delta **before** deploying the frontend. A frontend-first deploy is
survivable rather than fatal (the storefront never rendered these tokens), but
until it runs the panel's `confirmed` override keeps the dead token and its save
is refused until the operator rewrites the body by hand.

`npm test` covers both halves: the web suite asserts no source file still names
`akun_bank`/`legacyBankTokens`, that the three default bodies use
`{{metode_pembayaran}}`, that `buildContactLink()` fills the three live tokens,
and that the delta still knows the old spellings; the DB suite seeds five
overrides (including a custom key and a non-matching one), runs the delta twice,
and checks the rewrite, the untouched template, the empty-object case and the
no-op re-run.

`normalizePaymentScheme()` in `config.js` is the only place that decides what a
scheme value means (`'FULL'`, everything else → `'DP'`). The admin select, the
trip row and the buyer's radio all pass through it, which is what keeps a third
option out of the checkout even if the database holds junk.

The storefront applies the default through `Store.applyDefaultScheme()`, which
respects `schemeChosen`: the preselect follows the admin's setting until the
buyer picks an option, and that choice survives a re-render. Emptying the cart
clears the flag and returns to the admin default.

### RPC

```js
const { data, error } = await supabase.rpc('submit_jastip_order', {
  payload: {
    customer_name: 'Budi Santoso',
    customer_wa: '08123456789',        // normalised to 62… server-side
    shipping_address: 'Jl. Merdeka No. 1, Jakarta Pusat',
    courier: 'JNE REG',
    payment_scheme: 'DP',      // 'DP' (50%) | 'FULL' (100%); omitted -> 'DP'
    terms_accepted: true,      // optional; omit when terms are blank
    terms_version: 't…',       // optional; termsVersion() output
    items: [{ product_id: '<uuid>', quantity: 2, notes: 'yang pedas' }]
  }
});
```

Returns `{ order_id, order_code, customer_name, total_amount, dp_amount,
dp_percentage, remaining_amount, payment_scheme, status, terms_accepted,
terms_version }`.

Client-supplied prices are ignored. Duplicate `product_id` in one payload is
rejected — merge quantities in the cart before submitting.

`courier` is stored as text: the RPC only checks 2-60 characters, which is why a
legacy `'JNE REG'` is legal. From 0.15.0 the menu is the `public.couriers` table
(admin-editable) with `COURIERS` in `js/config.js` as the fallback for an
un-migrated or empty table; `COURIER_DEFAULT` still picks the preselected one.
`orders.courier` references that table by name when every stored label matches
(`on update cascade`), so a rename keeps old orders inside their filter.

### Payment options are fixed (0.9.0)

Buyers get exactly two options, and the server decides both amounts:

| `payment_scheme` | amount due (`dp_amount`)   | `remaining_amount` |
|------------------|----------------------------|--------------------|
| `DP` (default)   | 50%, rounded up to Rp 100  | total − due        |
| `FULL`           | 100% (the total)           | 0                  |

The percentage is the constant `c_dp_pct` inside `submit_jastip_order()`. Do not
reintroduce a configurable percentage: `trip_settings.dp_percentage` still
exists but is deprecated and unread, and the admin form no longer sends it. The
`orders_amount_sum_chk` invariant (`dp_amount + remaining_amount = total_amount`)
holds for both schemes, which is why a full payment stores `dp_amount = total`
rather than a zero deposit.

`orders.payment_scheme` drives presentation only: `statusLabel()` in
`js/admin.js` shows "Menunggu Pembayaran"/"Lunas" for `FULL` and keeps
"Menunggu DP"/"DP Dikonfirmasi" for `DP`. The stored status enum is shared, so
never add scheme-specific status values — that would break `orders_status_chk`
and the workflow arrays.

**Deploy order matters.** `js/admin.js` selects `payment_scheme` from `orders`,
so running the new frontend against an unmigrated database fails with `42703`
and the orders panel stays empty. Apply the SQL first, then deploy.

Error mapping (`error.code` / `error.hint`):

| code  | hint                 | meaning                          |
|-------|----------------------|----------------------------------|
| 22023 | VALIDATION_ERROR     | payload invalid                  |
| P0002 | PRODUCT_NOT_FOUND    | product deleted/unknown          |
| P0003 | OUT_OF_STOCK         | quota < requested qty            |
| P0004 | TRIP_CLOSED          | `is_open = false` or past close  |
| P0005 | TRIP_NOT_CONFIGURED  | no `trip_settings` row           |
| 23505 | ORDER_CODE_FAILED    | order_code collision             |
| P0001 | INTERNAL_ERROR       | unexpected (details in PG logs)  |

### UI wording: "Skema Pembayaran", not "Metode Pembayaran"

The `DP 50%` / `Full Payment` choice is a **payment scheme**, so every label
that names it reads **Skema Pembayaran** (admin default select: **Skema
pembayaran default**; checkout legend, banner stat, per-order dialog title, the
invoice `Skema:` row, the save button **Simpan skema**, and the locked/saved
toasts and notes). Reserve **Metode Pembayaran** for the *how* — bank transfer,
QRIS, e-wallet, card — which do not exist yet.

This is copy only: `orders.payment_scheme`,
`trip_settings.default_payment_scheme`, `admin_set_order_scheme()` and the
`SCHEME_LOCKED` hint are unchanged, so a label rename never needs a migration.
Wording that is genuinely about paying money — status labels like "Menunggu
Pembayaran", the `Pengingat pembayaran`/sisa templates, and the invoice
`Nilai pembayaran`/`Nilai DP` paid label — keeps the word "pembayaran".

### Jastip terms and consent (0.17.0)

`trip_settings.terms_text` is the buyer-facing rules. It is site copy like the
tagline: trimmed, stored as `NULL` when blank, and edited on the **Setting** tab.
`UI.renderTerms()` paints it with `textContent` and `whitespace-pre-line`, so
the admin's line breaks survive but nothing becomes markup. It also stores the
rendered `termsVersion()` on `#checkout-terms` and unticks `#co-terms` when a
new render carries different wording, so a buyer never submits consent to text
they did not see.

Checkout shows `#checkout-terms` only when the text is non-empty.
`readCheckoutForm()` requires `#co-terms` in that case; when the text is blank
the block is hidden and the check is skipped. `termsVersion()` in `config.js`
hashes the trimmed text (FNV-1a plus its length) so the admin can tell which
wording was accepted without copying the whole text onto every order.

The order payload carries `terms_accepted: true` and `terms_version` only when
the buyer accepted. `submit_jastip_order()` records `terms_accepted_at = now()`
and the token, but deliberately does not require the key: a client cached before
0.17.0 must still be able to check out. The storefront is the gate; the columns
are the audit trail. Do not turn the RPC into a hard requirement without a
migration that first accounts for in-flight clients.

The column arrives with the default wording and its default is dropped after the
singleton insert, so a re-run cannot resurrect terms an admin cleared. Existing
orders keep null consent columns; nothing is backfilled.

The buyer-facing name is **Syarat & Ketentuan** — the Setting tab label, the
checkout consent line and the `#terms-dialog` title all use it. The older
wording "Aturan Main" is gone from the UI. The `0.17.0` and `0.33.0` migration
files still contain "aturan main" inside their *old-default* strings on
purpose: `0.33.0` normalises and compares the live row against them before it
overwrites, so those literals must stay byte-identical to what an older
database actually stored. Do not "clean" them without a new migration that
also rewrites the comparison.

### RPC: status changes (admin)

```js
const { data, error } = await supabase.rpc('admin_set_order_status', {
  p_order_id: '<uuid>',
  p_status: 'DP_PAID'
});
```

Returns `{ status, previous, changed }` — `changed: false` means the order was
already in that status and nothing was written.

This is the only way to move an order. It authorises the caller, then delegates
to `apply_order_status(id, status, actor)` — SECURITY DEFINER, and the only
place that locks the order row (`for update`), compensates quota (cancelling
returns stock, leaving `CANCELLED` re-reserves it and fails with `P0003` when
the stock is gone) and appends to `order_events`. `CANCELLED` is terminal in the
UI's step buttons; re-activating it requires picking another status explicitly.

`apply_order_status` does no authorisation of its own: it must stay revoked from
`anon` and `authenticated` or anyone could move any order. Quota is compensated
product-by-product in ascending id order, which is the order
`submit_jastip_order()` locks products in — a cancel cannot deadlock a checkout.

| code  | hint             | meaning                                  |
|-------|------------------|------------------------------------------|
| 22023 | VALIDATION_ERROR | unknown status                           |
| P0002 | ORDER_NOT_FOUND  | order id does not exist                  |
| P0003 | OUT_OF_STOCK     | re-activation impossible, stock is gone  |
| 42501 | FORBIDDEN        | caller is not an authenticated admin     |
| P0001 | INTERNAL_ERROR   | unexpected (details in PG logs)          |

### RPC: admin order edits (0.23.0–0.23.3)

The panel edits an existing order without changing its `order_code`, so the
buyer's "Cek pesanan" link keeps working. Three RPCs, one audit table:

| RPC | Edits | Allowed when |
|-----|-------|--------------|
| `admin_update_order_details(id, patch)` | `customer_wa`, `shipping_address`, `courier` | any non-terminal status, even an archived trip |
| `admin_set_order_scheme(id, scheme)` | `payment_scheme`, recomputed `dp_amount`/`remaining_amount` | `PENDING_DP` only |
| `admin_update_order_items(id, items)` | the whole line set | `PENDING_DP` … `DISIAPKAN`; not `SHIPPED`/final/archived trip |

Every change writes one `public.order_edits` row (`kind` = `DETAILS`,
`SCHEME`, `ITEMS`) with `before`/`after` jsonb and the admin id. The table is
append-only: RLS is enabled, the only policy is `select` for `is_admin()`, and
no client role holds `insert`/`update`/`delete`. `anon` cannot read it.

Money rules:

- `PENDING_DP` recomputes the split through `order_amounts(total, scheme)`, the
  same helper `submit_jastip_order()` uses.
- After the first payment (`DP_PAID` onward) the collected `dp_amount` is
  frozen: an item edit moves only `remaining_amount`, and a new total below the
  deposit is refused with `TOTAL_BELOW_DEPOSIT` (that would be a refund).
  `dp_amount + remaining_amount = total_amount` still holds.
- The scheme cannot change after `PENDING_DP` (`SCHEME_LOCKED`): the deposit is
  a record of money received, not a formula.

Quota rules:

- Item edits move `quota_available` by the per-product difference
  (`new_qty − old_qty`) in ascending `product_id` order — the same lock order as
  `submit_jastip_order()` and `apply_order_status()`. A failed edit rolls the
  whole transaction back, so quota never goes negative and the old lines stay.
- Existing lines keep `price_at_purchase`/`fee_at_purchase`; only newly added
  products snapshot today's price and fee.
- A new product must be non-archived and belong to the order's trip when both
  are tagged (`PRODUCT_OTHER_TRIP`). A product already on the order may be
  archived; the historical line stays editable.
- `COMPLETED`/`CANCELLED` answer `ORDER_FINAL`; `SHIPPED` answers
  `ORDER_LOCKED`; an archived trip answers `TRIP_ARCHIVED`.

The phone is normalised with `normalize_wa()`, the same helper
`submit_jastip_order()` and `lookup_order()` use. Changing it changes the key
the buyer must type on `cek.html`; the dialog warns about that.

The panel probes each RPC (`admin_update_order_details`,
`admin_set_order_scheme`, `admin_update_order_items`) with a sentinel id, so a
frontend-first deploy hides the controls instead of failing. The edit buttons
are hidden on terminal orders and, for products, on `SHIPPED`. The item dialog's
preview uses `calcAmountDue()` (the `config.js` mirror of `order_amounts()`),
and its save button is blocked when the preview total is below the frozen
deposit.

Apply `0.23.0-order-edits-audit.sql` before the frontend. `0.23.1`, `0.23.2`
and `0.23.3` each add one RPC and are safe to re-run.

### RPC: additional fees and the invoice (0.24.0/0.25.0)

`public.order_fees` is one row per labelled charge: `order_id`, `label`
(trimmed 1–60), integer `amount` (1..50 000 000) and `created_at`. It is not a
column on `orders` because the invoice must itemise each charge and a label is
part of the record. RLS is enabled; the only policy is `select` for
`is_admin()`, and no client role holds `insert`/`update`/`delete`. `anon` reads
nothing. The panel embeds the rows as `order_fees(id, label, amount)` on the
admin order select, which is why that select has a 0.24.0 retry pair. The retry only works because `PGRST200` ("Could not find a relationship between 'orders' and 'order_fees'") is in `SCHEMA_ERROR_CODES`; without it the pre-0.24 fallback threw the raw PostgREST text and left the orders tab empty.

The bill has one definition, `order_totals(order_id)` (SECURITY DEFINER,
revoked from every client role):

```
items_total = Σ quantity * (price_at_purchase + fee_at_purchase)
fees_total  = Σ order_fees.amount
total       = items_total + fees_total
```

`admin_set_order_fees(order_id, fees)` replaces the whole set atomically (an
empty array clears it), locks the order first, and follows the same money rules
as the item edit:

- `PENDING_DP` recomputes `dp_amount`/`remaining_amount` through
  `order_amounts(total, scheme)`.
- From `DP_PAID` onward the collected `dp_amount` is frozen; only
  `remaining_amount` moves, and a new total below the deposit is refused with
  `TOTAL_BELOW_DEPOSIT` (that would be a refund).
- `COMPLETED`/`CANCELLED` answer `ORDER_FINAL`; an archived trip answers
  `TRIP_ARCHIVED`. `SHIPPED` is deliberately allowed because fees move no
  stock. Quota is never touched.
- Every change writes one `order_edits` row of kind `FEES` with before/after
  fees and totals; `order_edits_kind_chk` was widened to include `FEES`.

`admin_update_order_items()` was replaced in the same migration because its
0.23.3 total summed only `order_items`. Shipping that unchanged would have
erased every fee from `total_amount` on the next product edit. It now calls
`order_totals()`, so the two money-editing RPCs cannot disagree.

The panel probes `admin_set_order_fees` with a sentinel id and hides the
**Biaya tambahan** button when the function is missing; the Pesanan tab shows a
0.24.0 note instead. The dialog's preview mirrors the RPC: unpaid orders use
`calcAmountDue()`, paid orders keep `dp_amount`, and the save button is blocked
when the preview total falls below the deposit. The fee button stays visible on
`SHIPPED` and disappears on terminal orders.

The invoice is one model, `invoiceSummary(order, { items, fees, productName,
includeCustomer })`, plus `invoiceText(summary)` in `js/config.js`. The admin
and `cek.html` both build their printable sheet from it with
`createElement`/`textContent` only. The sheet prints through a body class
(`printing-invoice`) that hides every direct body child except `#invoice-print`;
the admin dialog preview is the same tree. **Bagikan** uses `navigator.share`
when available, then the clipboard, then a `wa.me` send to the buyer. No PII is
in the cek.html invoice because the lookup payload still has none.

`lookup_order()` in 0.25.0 adds `price`/`fee` per item, the `fees` rows,
`fees_amount` and `items_total`. It still returns no `customer_name`,
`shipping_address` or `customer_wa`. A pre-0.25 function returns none of the new
keys, so `cek.js` sets `priced = false`, hides the price columns and falls back
to the stored `total_amount`/`remaining_amount`; a pre-0.24 database has no
`order_fees`, so the panel hides the fee button and the `{{biaya_tambahan}}`
token renders `—`.

Apply `0.24.0-order-fees.sql` before the frontend if you want fee editing on
day one, then `0.25.0-invoice-lookup.sql` for the buyer's itemised invoice. Both
are safe to re-run. The storefront and lookup keep working against an older
database; only the fee/invoice detail is missing.

### RPC: fee receipts (0.26.0/0.26.1)

`public.order_fee_receipts` holds **one optional receipt per `order_fees` row**
(`order_fee_id` is `unique`, FK `on delete cascade`). It stores only metadata:
`object_path`, `mime_type`, `byte_size`, `signed_url`, `signed_url_expires_at`,
`uploaded_by`. The file itself is in the private `order-receipts` Storage
bucket. The constraints are the same as the panel's checks: MIME is one of
`image/jpeg`, `image/png`, `image/webp`, `application/pdf`; `byte_size` is
1..5 242 880; the path starts with `orders/` and the URL is `https://`.

RLS is enabled with one `select` policy for `is_admin()`. No client role holds
`insert`/`update`/`delete`, and `anon` has no grant at all. The private
`order-receipts` bucket has admin-only `select`/`insert`/`update`/`delete`
policies, and each policy also pins `name like 'orders/%'`. `lookup_order()`
returns a fee's receipt only as `{ mime_type, url, expires_at, expired }`, and
only after `order_code` + `customer_wa` match. The stored URL is returned only
while `signed_url_expires_at > now()`; otherwise `url` is null and `expired` is
true. No customer PII is added.

| RPC | Purpose |
|-----|---------|
| `admin_set_order_fee_receipt(order_id, fee_id, object_path, mime_type, byte_size, signed_url, expires_at)` | Upserts the one receipt, validates the path/mime/size/URL, writes an `order_edits` row of kind `RECEIPT` |
| `admin_clear_order_fee_receipt(order_id, fee_id)` | Deletes the metadata and returns `{ object_path }` so the panel can remove the Storage object |

`admin_set_order_fees()` was replaced in 0.26.0. It now **upserts by id**: rows
present in the payload keep their id (and receipt), rows missing from the
payload are deleted, and new rows are inserted. A payload with no ids keeps the
old replace-all behaviour, so a cached 0.24 panel still works; re-saving the
same label/amount sequence is a no-op, which is what keeps a cached panel from
wiping receipts without an edit.

The panel's fee dialog owns upload, view, refresh, replace and remove:
`uploadFeeReceipt()` checks the MIME/size, writes to `order-receipts` and asks
for a 7-day signed URL; `setOrderFeeReceipt()` stores the metadata. `Lihat`
opens the stored URL while it is live (disabled with a tooltip after expiry);
`Perbarui` re-signs for 7 days and writes the new URL back; `Ganti` uploads a
new object and removes the old one after the save; `Hapus` stages removal, and
the Storage object is deleted after the fee RPC. A file selected before a list
rebuild is kept in `feesRequest.lines`, because a file input cannot be
repopulated. The panel probes `admin_set_order_fee_receipt` and hides the
receipt card (with a migration note) when the function is missing. `cek.html`
shows "Lihat bukti" for a live URL and "Bukti kedaluwarsa" when the stored URL
is expired.

`Info biaya tambahan` is a `fees_info` message template, offered in `Pesan
lain...` only when `hasAdditionalFees(order)` is true. `{{rincian_biaya}}`
lists each fee's label and amount and appends `Bukti: <url>` only when
`feeReceiptUrl()` sees a live `http(s)` URL; expired links are omitted rather
than sent dead. `MESSAGE_RENDER_MAX` is 8 000 characters, enough for several
long signed URLs.

PostgREST returns the one-to-one `order_fee_receipts` embed as an **object**,
not a one-element array. `fetchOrders()` normalises every fee row to
`order_fee_receipts: [receipt]` on read, and `feeReceiptUrl()` accepts both
shapes. Without that, a freshly loaded panel showed the upload field instead of
the existing receipt, and the `fees_info` message dropped its receipt link even
though the row was present.

The receipt card's `Lihat` button carries `data-blocked="1"` while its URL is
expired, and `setOrderFeesBusy()` respects that flag (0.26.3). Before that,
opening the dialog called `setOrderFeesBusy(false)`, which re-enabled every
control and made the expired button clickable; the click only produced an error
toast.

Apply `0.26.0-order-fee-receipts.sql` first, then
`0.26.1-order-receipts-storage.sql` (it needs the table and the Storage schema).
Both are safe to re-run. A frontend-first deploy is safe: the panel hides the
receipt card and shows the note, the fee dialog still edits labels/amounts, and
`cek.html` simply has no receipt links.

Verified on PGlite with the real files: `schema.sql` twice, a DP order, a
`5 000` fee, a receipt row, a fee edit that preserved the id and receipt, a
`lookup_order()` that returned the live URL and no PII, `anon` refused on
`order_fee_receipts`, a clear that returned the object path, a non-admin
refused with `42501`, an archived trip refused with `TRIP_ARCHIVED`, and
`0.26.0` / `0.26.1` re-run cleanly against stub Storage tables.

Live end-to-end on 2026-12-14 with the staging accounts: an order with a
`5 000` fee accepted a PNG receipt, `Lihat` fetched `image/png` 200, `Perbarui`
produced a different live URL, `Ganti` replaced it with a PDF (`application/pdf`
200), and `Info biaya tambahan` carried the fee label, amount and receipt link.
`cek.html` showed "Lihat bukti (PDF)" with no customer PII; after the stored
expiry passed it showed "Bukti kedaluwarsa", the admin `Lihat` button was
disabled with "Tautan kedaluwarsa — klik Perbarui.", and `Perbarui` restored
the link. `Hapus` cleared the metadata and left zero Storage objects. `user01`
saw "Akun ini tidak terdaftar sebagai admin." and the fee/receipt RPCs answered
`42501`; cancelling the test order restored its quota.

### `Info biaya tambahan` follows the order's remaining work (0.26.5)

`fees_info` is offered in `Pesan lain…` only while it still has a job. A
`CANCELLED` order owes nothing, so the recap is hidden even when the order has
fees. A `COMPLETED` order keeps it only while `remaining_amount > 0`; a finished,
fully paid order is a closed record, and the invoice on `cek.html` still shows
the fees and receipts. Every active status (`PENDING_DP` through `SHIPPED`)
keeps it whenever the order has at least one non-zero fee. The rule lives in
`messageTemplateApplies()`'s `fees_info` case and is covered by
`tests/regression.test.mjs`.

Verified live on 2026-12-15: `JL261214-560C66` (`CANCELLED` with a Rp 5 000 fee)
offered only `Pesan custom`; `JL261211-FF76B5` (`COMPLETED` with a Rp 15 000 fee
and Rp 71 500 remaining) offered `Info biaya tambahan`; `JL261213-0AB3D1`
(`COMPLETED` without fees) did not. A `COMPLETED` order with fees and a zero
balance is the remaining unit-tested branch.

### RPC: purchase receipts (`bukti/struk belanja`) (0.27.0)

`public.order_purchase_receipts` holds up to 10 receipts per order (`order_id`
FK `on delete cascade`). Files live in the same private `order-receipts` bucket
under `orders/<order_id>/purchases/`; the row stores the path, MIME, size and a
signed URL. RLS is enabled with one `select` policy for `is_admin()`; no client
role holds `insert`/`update`/`delete`, and `anon` has no grant.

| RPC | Purpose |
|-----|---------|
| `admin_add_order_purchase_receipt(order_id, path, mime, size, url, expires_at)` | validates the path (`orders/<id>/purchases/%`), MIME, 5 MB cap and live URL; refuses a cancelled order (`ORDER_CANCELLED`) and the 11th receipt (`RECEIPT_LIMIT_REACHED`); writes a `PURCHASE_RECEIPT` audit row |
| `admin_refresh_order_purchase_receipt(order_id, receipt_id, url, expires_at)` | re-signs the URL without touching the object |
| `admin_clear_order_purchase_receipt(order_id, receipt_id)` | deletes the metadata and returns `{ object_path }` for Storage cleanup |

Receipts are optional and never move stock, so adding one is allowed on any
non-cancelled order (including `COMPLETED`); the panel only offers the button
from `PURCHASED` onward. `lookup_order()` returns `purchase_receipts` with
`{ id, mime_type, url, expires_at, expired }` only after code + phone match and
only while the URL is live. Still no customer PII.

The panel probes `admin_add_order_purchase_receipt` with a sentinel id and hides
the **Bukti belanja** button (with a 0.27.0 note) when it is missing. The dialog
uploads immediately on file selection, keeps at most 10, and reuses
`uploadReceiptObject()`/`feeReceiptUrl()`; `Hapus` is a two-step inline confirm.
`cek.html` renders the same live/expired rule as fee receipts. The default
`purchased` message now carries `{{link_cek}}`, so the buyer reaches the
receipts through the lookup page rather than a short-lived direct link.

Apply `0.27.0-order-purchase-receipts.sql` before the frontend. A frontend-first
deploy is safe: the probe hides the button and shows the note, and the
storefront/lookup keep working because a pre-0.27 `lookup_order()` simply has no
`purchase_receipts` key.

Verified on PGlite with the real files: `schema.sql` twice, an anon order, ten
receipts, an 11th refused, a path outside the order refused, refresh, clear with
the object path, audit rows, `anon` refused on the table, `lookup_order()`
returning nine live links and no PII, a cancelled order refused, and the 0.27.0
migration re-run twice.

Staging applied 0.27.0 on 2026-12-15. A live PNG upload to
`orders/<id>/purchases/e2e-*.png` answered 200, the signed URL was stored and
added through `admin_add_order_purchase_receipt()` (`changed: true`, one row),
and `cek.html` rendered the live link. The panel shows **Bukti belanja** from
`Barang Dibeli` onward, and the default `purchased` message carries `{{link_cek}}`
so the buyer reaches the receipt through the lookup page.

0.28.0 is frontend-only: the product filters and sort ride on columns that have
existed since 0.21.0, so there is no SQL to apply. Verified live on 2026-12-15:
category `Kuliner` plus `Harga: murah → mahal` listed Keripik (Rp 32 000) before
Brownies (Rp 65 000), and adding `Habis` showed "Tidak ada produk yang cocok
dengan filter." with Reset.

0.29.0 is the manual couriers. A frontend-first deploy is safe: `COURIERS` in
`config.js` already carries both options, so an empty `couriers` table offers
them immediately, and a non-empty table simply keeps its old list until the
migration inserts them. The tracking prefill is client-side and works either
way. Apply `0.29.0-manual-couriers.sql` before the frontend if you want the
options on a catalogue that already has custom couriers and the terms section
appended.

Verified live on 2026-12-15: the staging `couriers` list has 8/10 rows including
both manual options, checkout explains the selected one, and the "6. Kurir tanpa
kurir" section is in `terms_text`. A real order (`JL261215-212035`) was placed
with `Tanpa kurir (Ambil sendiri)`, then cancelled; its quota returned. The
cancelled order is the only residue of that test.

### RPC: stale-order expiry (`release_expired_orders`)

Quota is deducted when an order is *created*, so abandoned `PENDING_DP` carts
can pin a product's stock until an admin notices — and since the storefront
disables "Tambah" at quota 0, nobody can place the order that would have sweeped
them. Two things break that deadlock:

1. the storefront calls `release_expired_orders()` once per page load, before it
   reads the catalog;
2. `submit_jastip_order()` calls it again after payload validation, so a buyer
   arriving late is not blocked by phantom stock (if that checkout then fails,
   the sweep rolls back with it — harmless, the boot call is the durable one).

```js
const { data, error } = await supabase.rpc('release_expired_orders');
// -> { released: 2, skipped: 0, minutes: 120 }
```

It cancels `PENDING_DP` orders older than
`trip_settings.pending_dp_expiry_minutes` (default 60, `0` disables) and
returns their quota, writing a `PENDING_DP -> CANCELLED` event with a `null`
actor to mark it as the system rather than an admin.

Callable by `anon` **on purpose**: it takes no input, is bounded to 50 orders
per call, is idempotent (the status guard makes a second run a no-op), and the
cutoff is `now()` minus a server-side window — a caller can never expire a fresh
order. Repeated traffic drains a large backlog, 50 per request.

`orders_pending_age_idx` is a partial index on `created_at` for `PENDING_DP`
rows, so the sweep stays cheap on an empty queue.

### Admin identity (0.7.0)

`authenticated` is a role, not an authorisation. This project allows public
sign-up, so `create policy ... to authenticated using (true)` — what 0.5.0 and
0.6.0 shipped — made every self-registered account a full admin: edit the trip
and products, read all customer PII, move any order. Authorisation is now
membership in `public.admins`, resolved by one function:

- `is_admin()` — `exists(select 1 from admins where user_id = auth.uid())`,
  `SECURITY DEFINER`, `STABLE`, granted to `authenticated` only. Used by every
  admin policy (`using` **and** `with check`) and by the panel's gate.
- `assert_admin()` — raises `42501` unless the caller is listed, returns the id
  for the audit column. `admin_set_order_status()` calls it and passes the
  result as `p_actor`.
- `grant_admin(email)` / `revoke_admin(email)` — `SECURITY DEFINER`, revoked
  from `public, anon, authenticated`, so PostgREST cannot reach them; run them
  from the SQL editor. `grant_admin` raises `P0002` when the email has no
  `auth.users` row: create the account in Authentication → Users first.

`public.admins` has RLS enabled, **no policies, and no grants to any client
role** — not even SELECT. That is deliberate: the roster cannot be enumerated,
and the panel only ever receives a boolean from `is_admin()`. Do not add a
self-read policy "so the UI can show the admin's role".

Verifying the check is still in place, with only the anon key (expect `42501`
and zero rows, never `200`):

```bash
curl -s -X POST "$URL/rest/v1/rpc/apply_order_status" -H "apikey: $ANON" \
  -H "Content-Type: application/json" \
  -d '{"p_order_id":"00000000-0000-4000-8000-000000000000","p_status":"CANCELLED","p_actor":null}'
curl -s "$URL/rest/v1/admins?select=user_id" -H "apikey: $ANON"   # permission denied
```

Browser-level regressions live in `tests/regression.test.mjs` (`npm run test:web`)
and run under dev-only `jsdom`; keep them focused: each check names a bug that
shipped, so a failure is a regression and not a style opinion. They load the
real `config.js`, the `admin.js` constants and both HTML files — no mocks of our
own code, and no Supabase calls.

Database-level regressions live in `tests/db.test.mjs` (`npm run test:db`). It
boots PGlite (PostgreSQL in WASM), creates the `anon` / `authenticated` /
`service_role` roles plus a stub `auth.users` / `auth.uid()`, then applies the
**real** `supabase/schema.sql` twice and drives the RPCs by switching role and a
`test.uid` GUC. It covers schema idempotency on a populated database, the RLS
matrix, server-side pricing and quota deduction, forward-only status moves and
quota compensation, `Tandai lunas` + the frozen-amount trigger + the unpaid
Dikirim guard, fees/invoice totals, both receipt types, `lookup_order()`
returning no customer PII, and the Ringkasan aggregates (money split, status
counts, DP aging, stock, trip scope). `npm test` runs both suites; CI
(`.github/workflows/test.yml`) runs `npm ci && npm test` on every push to `main`
and on pull requests.

The DB suite caught a real re-run bug: `schema.sql` replayed the 0.26.0
`order_edits_kind_chk` (`…, 'FEES', 'RECEIPT'`) with a plain `ADD CONSTRAINT`,
which failed on a project that already held `SETTLEMENT` / `UNPAID_SHIP` /
`PURCHASE_RECEIPT` rows. That intermediate constraint is now added `NOT VALID`
(the final constraint still lists every kind and is validated), so re-running
`schema.sql` never re-checks history.

### Courier limits and the default courier (0.19.0)

At most ten couriers. `enforce_courier_limit()` is a `SECURITY DEFINER` trigger
(advisory lock per table), so a direct PostgREST write hits the same `22023` plus
`COURIER_LIMIT_REACHED` hint as the panel. The five-bank rule and its
`enforce_bank_account_limit()` / `guard_bank_account_delete()` helpers were
retired with the table in 0.39.0.

`trip_settings.default_courier` is the checkout preselect. It references
`couriers(name)` `on update cascade on delete restrict`, so a rename follows and
deleting the default is refused. `fillCouriers()` uses it until the buyer picks
another; clearing it falls back to `COURIER_DEFAULT`. Saving a courier name that
does not exist answers `23503` and the panel says to add it on the Kurir tab.

The Pesanan tab loads 25 rows per page (`ORDER_PAGE_SIZE`). Keep the pending
badge as a separate `head: true` count; never derive it from the loaded page.

The 0.19.0 migration keeps its name in the panel's migration note even though it
also carried the bank columns; those columns and their notes are gone, but the
courier default still arrives in that file.

### Deployment order

Run these in order, and all of them are safe to re-run:

1. `supabase/schema.sql`
2. the deltas in `supabase/migrations/` the project has not seen yet (today:
   `0.10.0-order-lookup.sql`, `0.11.0-trip-attribution.sql`,
   `0.12.0-trip-quotas.sql`, `0.13.0-footer-tagline.sql`,
   `0.14.0-default-payment-scheme.sql`,
   `0.15.0-disiapkan-tracking-templates-taxonomy.sql`,
   `0.15.1-tracking-url-scheme.sql`,
   `0.16.0-forward-only-status.sql`, `0.17.0-terms-consent.sql`,
   `0.18.0-admin-timezone-bank-accounts.sql`,
   `0.19.0-bank-holder-courier-limits.sql`,
   `0.20.0-trip-timezone-display.sql`,
   `0.21.0-fresh-trip-products.sql`,
   `0.22.0-trip-scaling.sql`, `0.23.0-order-edits-audit.sql`,
   `0.23.1-order-details-edit.sql`, `0.23.2-order-scheme-edit.sql`,
   `0.23.3-order-items-edit.sql`, `0.24.0-order-fees.sql`,
   `0.25.0-invoice-lookup.sql`, `0.26.0-order-fee-receipts.sql`,
   `0.26.1-order-receipts-storage.sql`,
   `0.27.0-order-purchase-receipts.sql`,
   `0.29.0-manual-couriers.sql`,
   `0.30.0-branding-theme.sql`,
   `0.32.0-order-settlement.sql`,
   `0.33.0-terms-settlement-update.sql`,
   `0.35.0-admin-dashboard.sql`,
   `0.36.0-lookup-rate-limit.sql`,
   `0.37.0-trip-timezone-snapshot.sql`,
   `0.38.0-payment-channels.sql`,
   `0.38.1-payment-assets-storage.sql`,
   `0.39.0-retire-bank-accounts.sql`,
   `0.40.0-message-token-rename.sql`) — an existing project needs these even
   though `schema.sql` already contains their objects
3. `select public.grant_admin('<operator-email>');` — otherwise the panel locks
   you out (fails closed) until you do
4. deploy the frontend

Run `supabase/schema.sql` **before** deploying the frontend. The storefront
selects `pending_dp_expiry_minutes`; an un-migrated project would reject the
whole trip row and the shop would look closed. `fetchTripSettings()` falls back
to the legacy column list on `42703`/`PGRST204` so a wrong-order deploy degrades
(the deadline hint disappears) instead of going down, and the admin panel maps
those codes to "run schema.sql first". Don't rely on the fallback: migrate first.

0.11.0 follows the same rule, with one more fallback on the admin side: the order
list asks for `trip_id, trip_city`, and if PostgREST answers `42703` it retries
without them (`ORDER_SELECT_BASE`), hides the trip filter and shows the note. The
panel therefore survives a frontend-first deploy, but nobody gets attribution
until `0.11.0-trip-attribution.sql` runs. Both are safe to re-run: the backfill
only touches `orders.trip_id is null`, and the trip insert only happens when no
trip is active.

0.14.0 degrades the same way as 0.13.0: the storefront's newest column list
carries `default_payment_scheme` and falls back to the tagline list, and the
panel disables the select with a note. Until it runs, checkout preselects DP —
which is what it did before the column existed.

0.17.0 adds `terms_text` at the head of that chain, so a frontend-first deploy
loses the terms block and the consent gate, not the shop: `renderTerms()` hides
`#checkout-terms` when the field is absent, and `submit_jastip_order()` records
consent only when the payload carries it. Apply the migration first if you want
the gate on day one. The order RPC itself never requires the key, so a client
that loaded before the deploy is not locked out.

0.18.0 added `admin_timezone` and `bank_accounts`. Its frontend-first fallback
is history: the Bank tab and `#checkout-banks` were retired in 0.39.0. Only the
timezone half still exists, and it degrades as described (`fetchTrip()` falls
back one list and disables the field).

0.20.0 is a function-only delta. A frontend-first deploy is safe: the storefront
reads the existing `admin_timezone` column and shows the trip zone immediately;
only `cek.html` and the order-code date need the new function bodies. Until the
delta runs, `lookup_order()` returns no `admin_timezone` (the page falls back to
WIB) and order codes keep the old WIB date prefix. Apply it before claiming the
lookup page and order codes use the trip zone.

0.13.0 degrades in three places instead of failing: the storefront tries the
newest column list and falls back twice (the tagline, then the DP window), the
`cek.html` read catches its own error, and the panel disables the field with a
note. The cost of a frontend-first deploy is a footer with no tagline, not a
broken page — the migration puts the old sentence back.

0.12.0 has **no** such fallback, on purpose. The Produk tab selects
`quota_per_trip`; on an older database that select fails whole and the panel says
"Skema database belum diperbarui" instead of showing products whose allowance it
cannot edit correctly. A silent fallback there would mean a Trip tab that claims
to restock and a form that quietly writes a different column. Run the SQL first —
the order list still works meanwhile, because its columns degrade one at a time.

### RLS summary

| table          | anon           | admin (in `public.admins`) |
|----------------|----------------|----------------------------|
| trip_settings  | SELECT         | all                        |
| trips          | —              | all                        |
| products       | SELECT         | all                        |
| orders         | —              | SELECT                     |
| order_items    | —              | SELECT                     |
| order_events   | —              | SELECT                     |
| order_edits    | —              | SELECT (append-only)       |
| order_fees     | —              | SELECT                     |
| order_purchase_receipts | —     | SELECT                     |
| payment_channels | SELECT (active) | all                      |
| admins         | —              | — (owner only)             |

A signed-in non-admin can read `trip_settings` and `products` and nothing else:
`orders`/`order_items`/`order_events` return 0 rows, writes hit 0 rows or the
policy, and `admin_set_order_status()` answers `42501`. `trips` is admin-only on
purpose — the storefront reads the mirror in `trip_settings`, so `anon` has no
privilege on it at all and cannot enumerate past or upcoming trips.

No client role holds `INSERT`/`UPDATE`/`DELETE` on `orders`, `order_items` or
`order_events`; both RPCs are `SECURITY DEFINER` and write as the table owner.
A forged order or a hand-edited `total_amount` therefore fails at the database,
not merely in the UI. `anon` also has no SELECT on any order table — that is
intentional PII protection.

## Verification

`schema.sql` was tested on PostgreSQL 17 with `anon`/`authenticated` roles:
RLS matrix, payload validation, server-side re-pricing, out-of-stock rollback,
and a 3-way concurrent race on the last unit (exactly one order wins, quota
never negative).

The v0.5.0 hardening was re-verified the same way from an empty database: direct
`INSERT`/`UPDATE` on `orders`/`order_items` rejected for both roles, status RPC
guards, quota compensation (no double restore on a repeated cancel), audit rows,
and idempotent re-runs of `schema.sql`.

0.18.0 was checked on PGlite: `schema.sql` twice and the migration twice, the
`admin_timezone` default and an admin updating it, an admin inserting three
banks and selecting two through `admin_set_bank_selection()`, a third selection
rejected with `22023`, and both `anon` and a non-admin `authenticated` seeing
only the two ranked rows.

0.20.0 was checked on PGlite too: `schema.sql` and the delta re-ran cleanly,
`admin_timezone = 'Asia/Makassar'` produced a WITA-dated order code, and
`lookup_order()` returned that zone alongside the existing payload.

No local Postgres here, and no root to install one. `@electric-sql/pglite`
(Postgres in WASM, `npm i` in a scratch dir, no root needed) runs the real files
end to end — worth the two minutes before shipping anything that touches stock:

```js
const db = await new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role;
  create schema auth; create table auth.users (id uuid primary key, email text);
  create or replace function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;`);
await db.exec(read('supabase/schema.sql'));       // then re-run it: idempotent
await db.exec(`set role authenticated; set test.uid = '<admin-uuid>';`);
// … drive admin_start_trip(), submit_jastip_order() as `anon`, assert, `reset role`
```

That is how 0.11.0 and 0.12.0 were checked: an order is stamped with the active
trip, `admin_start_trip()` restocks to `quota_per_trip` (and reports how many
rows it touched), cancelling still returns stock, the storefront mirror follows,
and the 0.12.0 delta upgrades a 0.11.0-era catalogue in place.

0.17.0 was checked the same way: a fresh `schema.sql` seeds `terms_text` and
drops its default; an order with `terms_accepted: true` stores a timestamp and
the token, one without the key stores nulls; a 100-character token is clamped to
64; clearing `terms_text` is allowed; and dropping the 0.17.0 columns to
simulate a 0.16-era project then applying the migration backfills the text,
adds the consent columns, and a re-run does not resurrect cleared terms.

0.24.0/0.25.0 were checked on PGlite with the real files: `schema.sql` twice,
then a 150 000 order, a 5 000 fee (`155 000`, split 77 500/77 500), an identical
save (`changed: false`), `DP_PAID` then two fees (`162 500`, DP frozen at
77 500, balance 85 000), an item edit to one unit (`87 500 = 75 000 + 12 500
fees`), a fee edit on `SHIPPED` (allowed), a fee edit on `COMPLETED`
(`ORDER_FINAL`), `lookup_order()` returning prices, fee rows and no PII, anon
refused on `order_fees`, a non-admin seeing zero rows, and `order_edits` holding
both `FEES` and `ITEMS` before/after snapshots. Re-running 0.24.0 and 0.25.0
twice more was clean.

`npm test` covers the shared invoice model (items + jastip + fees, FULL vs DP,
pre-0.25 fallback), the fee-token renderer, the probe/retry shape, and the
migration guards. It does not call Supabase.

## Phase 3 — cart, DP calculator, Supabase + WhatsApp checkout

Flow inside the single cart drawer (`#cart-drawer`), three stacked sections:

| step       | element                | notes                                   |
|------------|------------------------|-----------------------------------------|
| `cart`     | `#cart-step-cart`      | lines, notes, cost breakdown, CTA       |
| `checkout` | `#cart-step-checkout`  | `<form novalidate>`, mirrors RPC limits |
| `success`  | `#cart-step-success`   | order code + wa.me confirmation link    |

`UI.setCartStep(step)` only toggles `hidden`; the step is read back from the DOM
(`App.currentStep()`), so no duplicate state exists.

Cart lines are `{ id, qty, notes }` in `localStorage["jastip.cart.v1"]`. Notes are
capped at 200 chars and rendered with `textContent`. `Store.setNote()` is
intentionally silent (no `notify()`), otherwise re-rendering the list would steal
focus from the field being typed into.

Money: `getCartSummary()` returns `productSubtotal`, `totalFees`, `grandTotal`,
`dp`, `remaining` — all integers. DP uses `calcDp()` (round up to Rp 100, cap at
total) which mirrors `submit_jastip_order()` in `supabase/schema.sql`. Keep both
in sync if either changes.

Checkout posts only `{ product_id, quantity, notes }` — the RPC re-prices, checks
quota and generates `order_code`. Double submits are blocked by an `isSubmitting`
flag plus a disabled button, and `OUT_OF_STOCK` / `PRODUCT_NOT_FOUND` / `TRIP_CLOSED`
trigger a product refresh so the cart re-clamps to the new quota.

When `trip_settings.terms_text` is non-empty, the checkout step also shows
`#checkout-terms`. `readCheckoutForm()` refuses to submit until `#co-terms` is
ticked, and the payload adds `terms_accepted: true` plus `terms_version` from
`termsVersion()`. The dialog (`#terms-dialog`) is a native `<dialog>` so Escape
and focus trapping are the browser's; the page-level Escape handler ignores keys
while it is open. Blank terms hide the block and send neither key.

After success the cart is cleared and the customer gets a `wa.me` deep link with
the order code, itemised lines, DP and remaining balance pre-filled. The code
chip sits next to a "Salin kode" button (`#success-copy`) — the clipboard API on
https, `execCommand('copy')` from a throwaway textarea otherwise, and if both
fail the toast prints the code so it can still be copied by hand.

The success panel scrolls as one block but its action block (WhatsApp link,
note, "Selesai") is `sticky bottom-0` with an opaque `bg-white` and a `-mx-5`
bleed. Sticky, not fixed or a split flex footer: on a tall viewport it sits right
under the copy with no dead space, and on a short one it stays pinned to the
bottom while the totals scroll underneath. Measured at 375×400 the panel scrolls
(512px of content in 331px) while the code chip and both buttons are on screen
without scrolling.

### The PO window closes on its own

Ordering is open when the admin switch is on **and** the scheduled close has not
passed. `isTripAccepting(trip)` in `config.js` is the single JavaScript copy of
that rule, and it matches `submit_jastip_order()`, which raises `TRIP_CLOSED` on
`not is_open` or `close_date <= now()` — the closing minute counts as closed, so
the browser must not advertise one extra minute. `tripClosedBy()` returns
`'switch'`, `'schedule'`, `'unknown'` or `null` so the banner and the admin pill
can say which rule closed the shop instead of a vague "ditutup".

Nothing writes the close to the database. `trip_settings.is_open` keeps whatever
the admin set; the schedule is a computed window. That is deliberate — there is
no cron to drift, no stale flag to re-open by hand, and moving the date forward
reopens the shop in one save. If a future feature needs the stored flag itself to
flip, that belongs in a server-side sweep with a migration, not in the browser.

The banner keeps both pieces of information. `#trip-close` is the exact
trip-zone date/time from `formatDateTimeId()`; `#trip-countdown` is the relative
label from `formatTripCountdown()`. The relative label compares **trip calendar
days**, not elapsed 24-hour windows: at 23.00 WITA on 6 Dec, a deadline of 10.00
WITA on 7 Dec is "Berakhir besok", even though it is only 11 hours away. Once
the deadline is today or tomorrow the label also carries the finer
`formatCountdown()` value ("Berakhir besok · 11 jam lagi", "Berakhir hari ini ·
3 jam 15 menit lagi"). `zonedDayIndex()` reads `getDisplayTimezone()`, so a
WITA trip does not get a WIB day boundary. Comparing UTC days would be wrong too
— at 00.30 WITA the UTC date is still the previous day.

The window is watched, not just read at load. `App` arms a `setTimeout` for the
exact deadline plus a 15 s interval and a `visibilitychange` re-check (background
tabs get their timers throttled), and repaints only when the answer changes. The
same 15 s tick calls `UI.renderTripCountdown()` even when the open/closed answer
has not changed, so the countdown advances without a full re-render. A tab left
open on the storefront used to advertise "PO Dibuka" and live "Tambah" buttons
indefinitely after the deadline; the RPC still rejected the order, so the damage
was a customer filling a cart they could not submit. `armTripWatch()` runs after
every trip load, so an admin extending the date re-arms the timer without a
reload.

The admin panel follows the same rule: the pill reads "Ditutup otomatis" (amber)
when the schedule is what closed it and "PO Ditutup" (rose) when the switch is
off, re-checked every 15 s so an open panel does not lie. The form warns when the
date typed in is already past, because the "PO dibuka" switch stays checked in
that state — the date wins, and the hint is what stops that looking like a bug.

### Payment actions: copy the number, save the QR (0.41.0)

Every surface that shows a destination now offers the action that kind needs,
and the rule lives in one place (`renderPaymentChannels()` in `app.js`,
`renderSuccessPayment()` for the success screen, `renderPaymentChannel()` in
`cek.js`):

| kind | action | feedback |
|------|--------|----------|
| `BANK` | **Salin** copies `formatPaymentChannel()` (`BCA 1234567890 a.n. …`) | `Detail pembayaran disalin.` |
| `EWALLET` | **Salin** copies `channel.accountNumber` only | `Nomor e-wallet disalin.` |
| `QRIS` | **Unduh QRIS** saves the image; no copy button | `Gambar QRIS diunduh.` |

An e-wallet copies the number, not the sentence, because that is what a wallet
app pastes; a bank keeps the whole line because a buyer forwards it to whoever
pays. A QRIS row has nothing worth copying, so its button is hidden rather than
copying a URL. A QRIS row with **no** `qrImageUrl` shows neither button — the
instructions still say to scan, which is the honest state of a half-filled row.

`downloadQrImage(url, label)` in `config.js` is the downloader. It refuses a
non-`http(s)` URL through `safeImageUrl()`, `fetch`es the object (the
`payment-assets` bucket answers `access-control-allow-origin: *`, and
`connect-src https://*.supabase.co` already covers it), saves the Blob through
an object URL — the `download` attribute is ignored on a cross-origin URL — and
names the file `qris-<slug>.<ext>` with the extension taken from the blob MIME
type (`image/jpeg` → `.jpg`). The object URL is revoked after 10 s because
revoking immediately cancels the save in Safari. Failure degrades twice: a
failed fetch falls back to `window.open(src, '_blank', 'noopener')`, and a
blocked popup returns `'failed'` so the caller can tell the buyer to ask the
admin for the image. Nothing here writes an attribute from data: the file name
is a slug, and the URL passed `safeImageUrl()` first.

`copyTextToClipboard()` also moved into `config.js` (it was a private
`writeClipboard` in `app.js`), so the order-code copy, the payment copy, the
`cek.html` invoice share and the new e-wallet button share one implementation
and one fallback chain: async clipboard → hidden textarea + `execCommand`.

The success screen repeats the destination on purpose. A buyer closes WhatsApp
between placing the order and paying, and the code chip alone does not say
where the money goes; `#success-pay` shows the detail line, the QR image, and
the same two actions. `cek.html` gets the same card (`#result-pay`) because the
invoice only prints the QR *URL*, which nobody can scan from paper.

`npm test` covers the three surfaces in jsdom: the per-kind buttons and their
payloads on the checkout card, the no-image QRIS row, the downloader's four
endings (saved PNG, saved JPEG extension, opened tab, blocked popup) with a
stubbed `fetch`/`URL`, the success card for bank/e-wallet/QRIS/no-channel, and
the lookup card rendered by the real `LookupUI`.

Verified live on 2026-12-26 against Pages (`main` at `05cb30d`) and staging:
the checkout card showed **Salin** on BCA and Mandiri and only **Unduh QRIS** on
the QRIS row; that button saved `qris-qris-e2e-staging.png` (68 B, byte-identical
to the bucket object) under the real CSP, so the fetch → Blob → object-URL path
works cross-origin, and the copy button flipped to **Tersalin** without changing
the selected destination. A QRIS order (`JL261226-B58DB4`) rendered the
**Metode pembayaran** card on the success screen (QR preview, instructions,
**Unduh QRIS**) and the same card on `cek.html` with the QR image and no copy
button, and its `Unduh QRIS` saved the file again. The e-wallet variant has no
active row on staging, so it is covered by the jsdom checks rather than live;
the test order stays `PENDING_DP` and expires through `release_expired_orders()`.

### Customer order lookup (`cek.html`)

The buyer knows two things: the order code from the success screen, and the
WhatsApp number they typed. `lookup_order(p_code, p_wa)` requires both in one
`WHERE`, so a code that leaks — a screenshot, a shared phone — reveals nothing
without the number, and the endpoint cannot be used to test whether a code
exists because a wrong code and a wrong phone get the same answer: `null`. A miss
returns null rather than raising, so a typo — the likeliest event on the page —
does not show up as a 500 in the PostgREST log next to the errors that matter.

The payload is deliberately smaller than the row: status, scheme, amounts,
courier, timestamps, item names, and — since 0.25.0 — each item's unit price and
jastip fee, the additional-fee rows and their subtotal. No `customer_name`, no
`shipping_address`, no `customer_wa`. The buyer already knows those; echoing them
back turns a guessed code into a disclosure. `anon` still has no `SELECT` on
`orders`, and the function is `SECURITY DEFINER` with `set search_path = ''` like
every other RPC here.

`admin_whatsapp` rides along in the same payload even though it is trip config,
not order data. It is already public on the storefront, and carrying it here
keeps the page to a single round trip instead of a lookup plus a settings read
that can fail on its own. `admin_timezone` rides along for the same reason:
`cek.js` calls `setDisplayTimezone(order.admin_timezone)` before rendering the
timestamps. A pre-0.20.0 function returns no key, so the page falls back to WIB
rather than throwing.

The same payload feeds the buyer's **Cetak / PDF** and **Bagikan** actions.
`cek.js` passes `order.items` and `order.fees` to `invoiceSummary()`; when a
pre-0.25 function omits prices, `priced` is false, the per-line price columns
stay hidden and the invoice prints the stored `total_amount`/`remaining_amount`.
The print sheet is `#invoice-print`, a direct body child that the
`printing-invoice` class isolates; sharing uses Web Share, then the clipboard.

There is no per-IP rate limit: PostgREST does not offer one, and Supabase's
edge protection is not a substitute. The barrier is the factor pair — the code
is date plus six hex, and the phone must match exactly. If abuse ever shows up,
the fix is a `lookup_attempts` table with a window, or a signed token issued at
checkout, not a sleep in the function (which would hold a connection).

Before the 0.10.0 migration is applied, PostgREST answers `PGRST202` and the page
says the service is not active yet. That is the intended pre-deploy state, not a
bug — the same reason `cek.js` maps `42883` too (a direct Postgres call says
"function does not exist").

Status wording moved to `config.js` (`ORDER_STATUS_LABELS`, `statusLabel`,
`statusHint`) because two pages now describe the same enum. `statusLabel` is the
operator's wording; `statusHint` is the buyer's next action. Both are plain
globals shared by `admin.js` and `cek.js`, so neither page can drift.

### Gotcha: `hidden` + `flex` on the drawer steps

`setCartStep()` only toggles `hidden`. Each step panel therefore carries `flex`
in its base classes, so removing `hidden` restores the flex column — `.hidden`
still wins over `.flex` because Tailwind emits it later.

That only holds for two utilities. `admin.html` and `cek.html` each carry
`.hidden { display: none !important }`, because their custom block is emitted
*after* the utilities: a `@apply`-ed `.btn-ghost` (inline-flex) beat `.hidden`
outright, so the orders panel's Reset button showed up with no filter applied.
Same trap, same guard, would have hit `cek.html`'s "Tanya admin" link. The checkout form
shipped without `flex`, so it rendered as `display: block`: `flex-1` and
`flex-col` went inert, the scroll body grew to its full 810 px, and the footer
("Buat Pesanan", "Kembali ke keranjang") landed at y≈879 in a 667 px viewport —
off-screen and unreachable, because the page behind the drawer is scroll-locked.

The drawer is also sized with `.cart-drawer { height: 100vh; height: 100dvh }`
rather than `inset-y-0`. A fixed box pinned top *and* bottom uses the layout
viewport, which on mobile is the tallest state — the footer hides under the URL
bar or the on-screen keyboard. Header and footers carry `shrink-0` so a short
viewport (landscape, keyboard open) scrolls the body instead of squashing the
buttons.

Anything that adds a step to the drawer needs `flex min-h-0 flex-1 flex-col` on
the panel and `shrink-0` on its footer.

### Gotcha: TDZ in the module IIFEs

`Store` builds its initial `state` object (which calls `readCart()`) at the top of
the IIFE. Any helper it uses must be declared **above** that object literal —
`const` helpers declared below are in the temporal dead zone and the `try/catch`
in `readCart` swallows the `ReferenceError`, silently losing the persisted cart.
This exact bug shipped once; keep `cleanNotes()` above `state`.

## Phase 4 — admin panel (`admin.html` + `js/admin.js`)

Four IIFEs, same shape as the storefront: `AdminApi` (only Supabase caller),
`AdminStore` (session + data snapshot + pub/sub), `AdminUI` (renders, never
mutates), `AdminApp` (auth flow, validation, event wiring).

### Auth gate

`boot()` calls `supabase.auth.getSession()`. Only a non-null session reaches
`enterDashboard()` — no data is fetched before that, so a logged-out visitor
never triggers a single query. While signed out the dashboard element keeps
`hidden` + `inert` and `AdminUI.clearSensitive()` wipes previously rendered
rows, so an expired session cannot leave customer PII on screen or in the tab
order. `onAuthStateChange` is wrapped in `setTimeout(0)` because Supabase warns
against awaiting its own calls inside that callback; it only reacts to
`SIGNED_OUT`/`session === null`.

`requireAdmin()` then asks `is_admin()` and fails closed: not listed, or the
function missing (`PGRST202`/`42883`, an un-migrated project) both send the user
back to the login screen with an explanation. A session alone never opens the
dashboard. That is convenience, not security — the database refuses the same
user regardless, so keep `requireAdmin()` and keep the policies in step.

The explanation has to survive the sign-out it triggers. `clearSensitive()`
therefore does not touch the login error (0.26.4); `handleLogout()` clears it on
an explicit sign-out. Before that, the `SIGNED_OUT` handler ran on the next tick
and wiped the message the catch block had just set, leaving a rejected
non-admin on a blank login form.

Security is enforced by RLS, not by this page: `anon` can read `trip_settings`
and `products` but cannot write anything or read `orders`. Anyone can open
`admin.html`; without a session every write fails and no order data is
returned. Status changes go through `AdminApi.setOrderStatus` →
`admin_set_order_status()`; a direct `orders` UPDATE is rejected by the
database, so never reintroduce one. Do not "fix" that by adding client-side role checks and calling it
security.

### Tabs

`#panel-ringkasan`, `#panel-trip`, `#panel-produk`, `#panel-pesanan`,
`#panel-pesan`, `#panel-kategori`, `#panel-kurir`, `#panel-metode`,
`#panel-setting` and `#panel-tampilan` toggled by `AdminUI.selectTab` via `aria-selected` on the
`[role="tab"]` buttons. The orders tab shows a badge with the count of
`PENDING_DP` orders. **Ringkasan** is the first tab and the post-login default
when `admin_dashboard()` exists; a pre-0.35 project lands on **Pesanan** (see
*Admin Ringkasan dashboard* below).

The **Katalog** tab is gone. Categories and couriers have one tab each, shaped
like Produk (form card on top, list card below), and the operational/policy
settings (`WhatsApp admin`, `Zona waktu trip`, `Syarat & Ketentuan`) live
on **Setting**. All footer copy (`Teks branding footer`, `Teks footer`,
`Catatan bawah invoice`) lives on **Tampilan → Footer & invoice** so it shows in
the live preview. **Bank** follows the same form-plus-list shape and is where the
transfer accounts are managed. Trip-specific fields stay on **Trip**. The old
Katalog markup and its `els` handles were removed; do not reintroduce a shared
tab for the two lists.

### Validation quirks worth keeping

- Numeric inputs are read as trimmed strings first. `Number('')` is `0`, so an
  empty price/quota field would otherwise save as a zero — the raw string is
  checked for emptiness before the numeric range check.
- `categoryList()` and `courierList()` are `AdminUI` internals. `AdminApp` must
  call `AdminUI.categoryList()`; a bare call throws after the product submit
  handler starts, leaving the form filled and the button busy. `npm test`
  asserts the prefix.
- The trip form no longer sends `dp_percentage`; `close_date` is converted with
  `new Date(value).toISOString()` and rejected when `NaN`.
- `admin_whatsapp` and `terms_text` are read and saved by the Setting form, not
  the trip patch. `readTripForm()` no longer validates them, so a bad number
  cannot block a trip save; `readSettingsForm()` validates the same fields
  against the Setting form and `saveSettings()` writes them in one `update`.
  `footer_tagline` moved to Tampilan (0.31.1): `readBrandingForm()` validates its
  200-character limit and hands it to `saveBranding()`, so a long tagline cannot
  block a Setting save either.
- Product delete uses a two-step inline confirm (`Hapus` → `Yakin?`, auto-reset
  after 4 s) instead of `window.confirm()`: a blocking native dialog cannot be
  styled, freezes mobile Safari, and silently no-ops in automated tests.
- `DELETE /products` on a product referenced by `order_items` returns `23503`.
  `mapDbError()` turns that into "set the quota to 0 instead", which is the
  supported way to retire a product without breaking order history.

### Order list: one page at a time

`AdminApi.fetchOrders({ status, search, page })` asks for `ORDER_PAGE_SIZE` (25)
rows with `.range(from, to)` and `count: 'exact'`. Until 0.11.0 it pulled 200 rows
with `.limit(200)` and said nothing, so order 201 did not exist as far as the
panel was concerned.

- Optional column pairs are composed, not assumed: `ORDER_SELECT_BASE` plus
  `ORDER_SELECT_TRACKING` (0.15.0) plus `ORDER_SELECT_TRIP` (0.11.0). The first
  request asks for the newest shape; on `42703`/`PGRST204` it retries with each
  pair dropped, ending at the base list. `trackingColumns` remembers the answer,
  so a database without tracking still lists orders and hides Update resi.
- Status filter: `eq('status', …)`. Search: one `or()` over `order_code`,
  `customer_name`, `customer_wa`.
- Courier filter: `eq('courier', …)`, options built from `COURIERS` in
  `config.js`. Exact match on purpose — every label the storefront writes comes
  from that menu, so `eq` counts what the filter claims. An order carrying a
  legacy free-text label (`JNE REG`) matches only "Semua kurir"; switch to
  `ilike('courier', '*…*')` if such rows ever appear.
- Sort: `AdminApi.ORDER_SORTS` maps each choice to a list of
  `[column, ascending]` pairs that ends with an `id` tiebreak — `NEWEST`,
  `OLDEST`, `TOTAL_DESC`, `TOTAL_ASC`. It is applied in the request, never to the
  loaded rows, which would order 50 of N. `normalizeOrderSort()` /
  `findOrderSort()` are the only places an unknown value becomes `NEWEST`.
- Filtering and sorting are separate concerns: the courier choice narrows the
  result set (and feeds the `(difilter)` summary in `renderOrders()`), the sort
  only reorders it.
- WhatsApp wording is data. `MESSAGE_TEMPLATES` in `js/config.js` holds the
  defaults and the ids; the admin's edits live in
  `trip_settings.message_templates` as overrides only, so a blank textarea means
  "use the default" and a new template needs no migration.
  `renderMessageTemplate()` does plain `{{token}}` substitution — no eval, and it
  never touches `innerHTML`; the result only ever reaches a textarea or an
  `encodeURIComponent`'d wa.me URL. An unknown token is left visible on purpose,
  so a typo shows up in the panel instead of vanishing from the message — which
  is why `unknownMessageTokens()` guards the save: a body carrying a token the
  renderer cannot fill is refused rather than shipped to a buyer.
- `messageOptionsForOrder()` builds the row's `Pesan lain…` menu, and it is
  status-specific. `PENDING_DP` offers `Pengingat pembayaran`; `DP_PAID` offers
  only `Pesan custom`; `PURCHASED`, `DISIAPKAN`, `SHIPPED` and `COMPLETED` offer
  `Tagih sisa pelunasan` plus `Pesan custom`; `CANCELLED` offers only
  `Pesan custom`. The balance reminder still passes through
  `messageTemplateApplies()`, so it disappears when nothing is left to collect.
  `Pesan custom` is not a template: it opens `wa.me` with no prefilled text, and
  `buildContactLink()` returns that bare URL before reading any template.
- The picker only stages a choice; the row's `Kirim` button sends it. A native
  select fires `change` on every arrow key, so sending from there opened one
  WhatsApp tab per keypress — the same trap the status column already avoids.
- The 0.15.0 probe (`probeFeatures()`) decides what the panel may offer. When it
  fails, the status menu drops `DISIAPKAN`, the Pesan, Kategori, Kurir and
  Setting tabs explain which file to run, and `setOrderStatus()` keeps sending
  the two-argument RPC call — sending four would answer `PGRST202` and break
  every status change, not only Dikirim.
- Categories and couriers are edited on the **Kategori** and **Kurir** tabs.
  Renames go through the name (foreign key `on update cascade`), so products and
  old orders follow; deletes are refused while something still uses the row
  (`23503`), and the panel says so instead of showing a raw Postgres error.
- The term passes through `sanitizeFilterTerm()` (`config.js`). PostgREST's
  `or()` is a comma-separated mini-language: a comma, paren or quote typed into
  the box would shift the filter or 400 the request, and `* % _` are ILIKE
  wildcards. Apostrophes survive — `Ma'ruf` is a real name here.
- Numbers are stored as `62…`, so a `08…` search is re-tried without its leading
  zeros. Without that, the most natural way to type a phone number never matched.
- The pending badge is a separate `head: true` count of `PENDING_DP`. Counting
  the loaded rows stopped meaning anything once a page became a slice.
- A status change updates the page in place (`applyStatusLocally`). When a status
  filter is on and the row no longer matches, it leaves the list and both totals
  follow; otherwise the panel would show a "menunggu bayar" row under that very
  filter until the next reload.
- A page can fall off the end after a filter change or a cancellation;
  `loadOrders()` steps back one page once instead of showing an empty list under
  "Halaman 4 dari 2".
- A filter change that lands while a request is in flight is queued
  (`ordersReloadQueued`), and an older response is discarded if the query key or
  `ordersRevision` moved. Without that, the controls could show a query the table
  never ran, or a status change could be painted over by a stale page.
- The controls and the query agree on empty: an empty `<select>` becomes `ALL`,
  and a search term that `sanitizeFilterTerm()` reduces to nothing does not make
  the summary claim "(difilter)". Reset appears for a courier or sort change too.
- `renderOrders()` memoises its last inputs. Unrelated store notifications
  (templates, channels, lookups) must not rebuild the rows, or a staged status or
  message selection disappears mid-edit.
- Sign-out clears the queue, revision and tracking dialog; `loadOrders()` refuses
  to run without a session.
- A status change updates the row in place, including the resi line
  (`applyTrackingLocally`), and reloads when it removed the last row on a
  filtered page. A resi without a URL uses "halaman cek pesanan" as the shipped
  message's link text instead of printing an em dash.
- The order select has three optional pairs: trip (0.11.0), tracking (0.15.0)
  and `order_fees(id, label, amount)` (0.24.0). `buildPage(withTrip,
  withTracking, withFees)` walks back one pair at a time on `42703`/
  `PGRST204`; `feesColumns` is tri-state like the other two, so a network blip
  does not hide the fee button on the next load.
- `applyFeesLocally()` writes `total_amount`, `dp_amount`, `remaining_amount`
  and `order_fees` from the RPC result and bumps `ordersRevision`;
  `applyItemsLocally()` does the same for `order_items`. The **Invoice** action
  reads that store row, so an invoice opened after an edit shows the new lines
  without a reload.
- The **Biaya tambahan** button is hidden on `COMPLETED`/`CANCELLED` and when
  the fee RPC is missing; it stays visible on `SHIPPED`. **Invoice** is always
  available and never writes.

### Searchable trip filter (0.34.0)

The Pesanan trip filter is a combobox, not a `<select>` with a search box above
it. `#orders-trip` is still the native select and still holds the value; it is
just `hidden` now, so `renderOrderQuery()`, `clearSensitive()`,
`setOrdersBusy()` and the one `change` listener (`applyOrderFilters`) keep
working. `#orders-trip-button` shows the selected label
(`#orders-trip-label`), and `#orders-trip-panel` holds
`#orders-trip-search` plus the `role="listbox"` `#orders-trip-options`.

`renderTripFilterOptions()` still rebuilds the select from one page of trips and
still keeps a selected trip that fell outside that page — it now captures that
row's label before replacing the options (`selectedTrip` is not always known).
It then paints the list from the same entries. `filterTripOptionList()` is a
*view* filter over a snapshot (`tripFilterSource`), so typing never removes the
selected `<option>` and never blanks the value; it matches `entry.city` — the
same field `admin_list_trips()` searches with `ilike` — so a code or date match
cannot appear locally and then vanish when the debounced RPC answers. The local
filter is instant and the 300 ms `queueTripFilterSearch()` then refreshes the
page through `admin_list_trips()`. On a pre-0.22 database `tripScalingMissing()`
short-circuits that refresh, and the local filter works over the fallback read.
The store's `tripOptions` deliberately keeps the unfiltered page, because
closing the panel restores it from there.

The panel is `absolute left-0 top-full z-20` inside the `relative`
`#orders-trip-field`; `z-20` keeps it under the `z-30` sticky header, and
`max-w-[calc(100vw-3rem)]` stops the `w-72` panel from leaving a narrow
viewport. `setTripFilterOpen()` focuses the search, resets the term and marks
the selected row; `setTripFilterActive()` paints `data-active` (focus stays in
the search input, with `aria-activedescendant`) instead of moving DOM focus.
`moveTripFilterActive()` and `activeTripFilterValue()` back ArrowUp/ArrowDown
and Enter; Escape and a document-level click outside close it. Selecting an
option sets the hidden select and dispatches `change`, so there is still one
write path. `clearSensitive()` closes the panel and empties the list, and
`setTripAttributionAvailable(false)` closes it without hiding the search: the
search itself works on every schema.

`tests/regression.test.mjs` parses the markup and runs the real `AdminUI` IIFE
in jsdom (with an `AdminApi` stub) to check the first row, the live filter, the
empty state, the focus-on-open and the "selected trip keeps its label" rule.

Verified live on 2026-12-19 against `main` at `f41bfe3` (Pages built): signed in
as the staging admin, the Pesanan combobox opened with `#orders-trip-search`
focused; `ban` narrowed the list to `BAN-2026-12` while the button still read
`Semua trip`; `zzz` showed "Tidak ada trip yang cocok."; selecting
`BAN-2026-12` set the full label and filtered the table to 31 orders; reopening
restored the full list with that row marked selected; `Escape` closed the panel
and returned focus to the button; a click outside closed it as well. Under a
375×812 mobile emulation the 288 px panel sat at x=33–321 inside the visual
viewport, so it was not clipped. Read-only: no order, trip or setting data was
changed.

### Admin Ringkasan dashboard (0.35.0)

`public.admin_dashboard(p_trip_id uuid default null)` is one read-only,
admin-only aggregate for the panel's first tab. It is `stable security definer`
with `set search_path = ''`, starts with `perform public.assert_admin()`, and is
granted to `authenticated` only (`public`/`anon`/`service_role` revoked). It
never writes and never sweeps; `release_expired_orders()` still owns expiry.

`p_trip_id` null scopes to every trip; a uuid scopes orders and events to that
trip. Stock always describes the live catalogue (`archived_at is null`), because
that is what the operator can restock — the UI labels it "Katalog aktif".

Money is split so a `PENDING_DP` order is not counted twice:

- `awaiting_dp_count` / `awaiting_dp_amount`: `status = 'PENDING_DP'`, sum of
  `dp_amount` (for FULL, `dp_amount` is the whole total).
- `balance_due_count` / `balance_due_amount`: not `PENDING_DP`/`CANCELLED`,
  `settled_at is null`, `remaining_amount > 0`, sum of `remaining_amount`.
- `outstanding_total` is the sum of the two.

The UI calls the first bucket "Menunggu pembayaran" and the aging card "Pembayaran
lewat batas", because a FULL order is also `PENDING_DP`; the function/key names
keep the `dp` shorthand.

`status_counts` always returns all seven keys with zeros. `dp_aging` compares
`PENDING_DP` age to `pending_dp_expiry_minutes`; `0` disables it and returns an
empty list. Caps: 5 overdue rows, 10 out-of-stock, 10 low-stock (threshold 3),
8 recent events. The two partial indexes the reads use are
`orders_balance_due_idx` and `products_stock_idx`.

The panel adds `#panel-ringkasan` as the **first** tab (`#tab-ringkasan`). It
shows four KPI cards, a status breakdown, the overdue-payment list, the stock
lists, and recent events. `#dash-scope` chooses Semua trip (default) or Trip aktif.
Everything is rendered through `<template>` clones and `textContent`; no
`innerHTML`.

`AdminApi.fetchDashboard({ tripId })` returns `{ supported, data }`; a
`PGRST202`/`42883` answer is `supported: false` (pre-0.35), any other failure
propagates. `dashboardSupported` is tri-state, so a network blip cannot produce
the migration note. On `supported: false` the tab clones `tpl-dashboard-note`
(naming `0.35.0-admin-dashboard.sql`), hides `#dash-body`, and the panel lands on
**Pesanan** after login; a supported project lands on **Ringkasan**.

Refresh rules: `loadAll()` reads the dashboard alongside the other data;
`#dash-refresh` refetches, `#dash-scope` refetches on change, and opening the tab
refetches when the snapshot is older than 30 s or `ordersRevision` moved (every
order mutation bumps it, so status/settle/fee/item/receipt edits mark it stale
without extra plumbing). Signing out clears the DOM and bumps the request id so
an in-flight read cannot paint into the next session.

Apply `supabase/migrations/0.35.0-admin-dashboard.sql` before the frontend for
day-one metrics; frontend-first is safe. `tests/db.test.mjs` covers the admin
gate, both money buckets, status counts, aging (including the disabled window),
stock/archive exclusion, trip scoping, recent events and the migration re-run.
The web suite checks the tab order, the schema/migration agreement, the
fallback note and the renderer in jsdom.

### Lookup rate limiting (0.36.0)

`lookup_order()` is the only public endpoint that returns order details, so it
now runs a sliding-window guard before it touches `orders`. Two private tables
back it: `lookup_rate_config` (one row: the hash seed plus `phone_limit`,
`ip_limit`, `window_seconds`, `retention_hours`) and `lookup_attempts`
(`phone_hash`, nullable `ip_hash`, `attempted_at`). Both have RLS enabled, no
policies and **no grants** to `public`/`anon`/`authenticated`/`service_role`;
only the SECURITY DEFINER helpers write them. No raw phone, IP or order code is
stored.

Keys are `hashtextextended(normalized_phone, seed)`; the seed is generated at
install and `on conflict do nothing`, so a re-run never rotates it. The phone,
not code+phone, is the primary key: keying by the pair would let an attacker
change the code on every request. IP is a higher-limit backstop from
`request.headers` (`cf-connecting-ip`, then `x-real-ip`, then the last
`x-forwarded-for` token); absent/malformed headers fall back to phone-only.
PGlite has no `pgcrypto`, which is why the built-in `hashtextextended()` is used
rather than HMAC-SHA256.

Defaults are 20 phone / 100 IP attempts per 15 minutes, 24 h retention.
`lookup_rate_guard()` locks per phone then per IP (`pg_advisory_xact_lock`), deletes
that key's expired rows, counts the window, raises when over, otherwise inserts
one attempt. It checks **before** the order query: an over-limit caller never
reaches `orders`, even with a correct pair. A hit calls `lookup_rate_reset()` and
clears the phone's window; IP rows stay. There is no `pg_sleep`.

Over-limit answers use `errcode = 'PT429'`, `hint = 'RATE_LIMITED'`, and a JSON
`detail` with `scope` (`phone`/`ip`/`phone+ip`), `retry_after_seconds`,
`window_seconds` and the triggering `limit`. PostgREST maps `PTxxx` to HTTP 429.
Raw PostgreSQL/PGlite exposes the payload as `error.detail`; PostgREST/Supabase
JS exposes it as `error.details`. `cek.js` reads both. An old client against the
new database shows its generic error on a 429; a new client against an old
database never sees one.

`cek.html` adds `#lookup-rate` (amber, `role="status"`, `aria-live="polite"`) with
a static sentence and an `aria-hidden` per-second countdown. `LookupUI` keeps
`rateLimitUntil`/`rateLimitTimer`; `syncControls()` ORs `busy`, the config lock
and the rate limit for the submit (inputs stay editable). A rate-limit catch
hides the normal error/result, keeps the typed values, disables the submit and
starts the countdown; expiry says "Silakan coba lagi." and re-enables it, with
no auto-retry. Editing the phone clears the client timer (the server remains
authoritative); editing the code does not. The guard's response is not logged
with PII.

`prune_lookup_attempts()` deletes rows older than `retention_hours`; schedule it
daily with pg_cron (`select cron.schedule('prune-lookup-attempts', '17 3 * * *',
$$select public.prune_lookup_attempts()$$);`) or run it from the SQL Editor.
Per-key deletes keep the hot rows bounded; a flood of unique keys is bounded by
retention and Supabase's edge/API limits.

Verified live on 2026-12-25 against staging and Pages (`main` at `4582883`):
`lookup_rate_guard` answered `42501` for anon (the migration was applied and the
helpers stay gated); 20 misses with a test phone returned `null`, and the 21st
answered HTTP 429 / `PT429` / `RATE_LIMITED` with
`{"scope":"phone","retry_after_seconds":889,"window_seconds":900,"limit":20}`.
The live `cek.html` painted the amber panel, changed the submit to "Tunggu…",
kept the code and phone values, and showed the countdown. No order data was read
or changed; the test phone stays limited for its 15-minute window.

Apply `supabase/migrations/0.36.0-lookup-rate-limit.sql` before the frontend for
the countdown UI; frontend-first is safe (the old function never raises 429).
The DB suite covers the phone key (08…/628…), sliding expiry, the IP backstop,
`ip_limit = 0`, pre-check blocking a correct pair, success reset, the error
detail, table privacy/revokes, retention prune and the migration re-run. The web
suite runs `cek.js` in jsdom for the 429 panel, the short-circuited second
submit, phone-edit reset, expiry, the missing-detail fallback and the unchanged
normal miss/error paths. Nothing in the admin panel changes; tuning is SQL-only.

### Order status updates

`applyStatus(orderId, status, control)` returns a `Promise<boolean>` — `true`
only when the database accepted the change. The row re-renders from the store on
success, so the UI can never show a status the server rejected. Valid values must
mirror `ORDER_STATUS_ORDER`, which mirrors the `orders_status_chk` constraint.

The status `<select>` only stages a choice; the row's action button is the only
thing that writes. Chromium fires `change` on every arrow key in a closed native
select, so applying from the change handler meant one stray keypress moved a live
order — PENDING_DP to SHIPPED on a single Down, observed in production data.
`syncStatusAction(row, scheme)` re-points the button at whatever is staged
(`data-next`), flips `data-pending` so it renders solid instead of tinted, and
falls back to the next happy-path step when the staged value matches the stored
one. Keep `applyStatus` out of the change handler; a test asserts it.

Two arrays drive the panel: `ORDER_STATUS_ORDER` feeds the `<select>`, while
`ORDER_STATUS_FLOW` is the happy path the "next step" button walks. Both must
list `SHIPPED`; dropping it from the flow silently skips "Dikirim" and jumps
from "Barang Dibeli" to "Selesai" (fixed in 0.7.1).

The panel never moves a finished order. `ORDER_STATUS_TERMINAL`
(`COMPLETED`, `CANCELLED`) disables the status `<select>` for that row and leaves
the action button disabled at "—", because a stray click out of "Selesai" would
re-reserve stock and reopen a closed payment trail. Reopening a final order is
deliberately impossible from the UI; do it with SQL if it ever becomes necessary.

Cancelling moves stock, so the "Muat ulang" button fetches orders *and* products
in one `Promise.all` — refreshing only the orders table left the quota column
and the "· N kuota" line showing pre-cancel numbers, which reads as a failed
cancel. The cancel toast says the stock came back for the same reason. Anything
that changes `quota_available` outside the panel (an RPC, a script) only reaches
the screen through that button or a page reload.

## Deployment (GitHub Pages)

1. Repository → Settings → Pages → Source: *Deploy from a branch*, branch
   `main`, folder `/ (root)`. Everything is static; there is no build step.
   Point it at `main`, never a feature branch — GitHub App tokens usually lack
   the `pages:write` permission, so `PUT /repos/{o}/{r}/pages` returns 403 and
   the switch has to be a UI click.
2. Fill `js/config.js` with the project URL and the **anon** key before pushing.
   The anon key is public by design — RLS is what protects the data.
3. Supabase → Authentication → URL Configuration: add the Pages origin
   (`https://<user>.github.io`) to *Site URL* / *Redirect URLs*, otherwise the
   session cookie flow breaks on the custom domain.
4. Supabase → Authentication → Users: create the admin account manually. There
   is no public sign-up form, and none should be added.
5. `https://<user>.github.io/<repo>/` serves the storefront, `/admin.html` the
   panel. Both share `js/config.js`, so keep the paths relative (they already
   are) — a leading `/` would break project pages.
