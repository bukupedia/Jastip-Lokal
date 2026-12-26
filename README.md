# Jastip Lokal Indonesia

Titip-beli (jastip) storefront for local products, built as a static site for
GitHub Pages with Supabase as the backend. No build step — plain HTML, Tailwind
and Font Awesome from CDN, Supabase JS v2 from CDN.

- `index.html` — customer storefront: trip banner, catalog, cart, DP checkout
- `admin.html` — admin panel: trip settings, product CRUD, incoming orders

## 1. Supabase setup

1. Create a project, then run `supabase/schema.sql` in the SQL editor. It
   creates the tables, RLS policies, grants and the `submit_jastip_order()` /
   `admin_set_order_status()` / `lookup_order()` RPCs. Re-run it after upgrading:
   it is idempotent and drops the pre-0.5.0 write policies. Upgrading an existing
   project also needs the deltas it has not seen yet, in order:
   `0.10.0-order-lookup.sql` (adds `lookup_order()`),
   `0.11.0-trip-attribution.sql` (trips, and `orders.trip_id`),
   `0.12.0-trip-quotas.sql` (adds `products.quota_per_trip`),
   `0.13.0-footer-tagline.sql` (adds `trip_settings.footer_tagline`),
   `0.14.0-default-payment-scheme.sql` (adds
   `trip_settings.default_payment_scheme`, and moves the payment-window default
   to 60 minutes), `0.15.0-disiapkan-tracking-templates-taxonomy.sql` (adds
   the `DISIAPKAN` status, `orders.tracking_number` / `tracking_url`,
   `trip_settings.message_templates`, and the `categories` / `couriers` tables),
   `0.15.1-tracking-url-scheme.sql` (restricts tracking links to `http(s)`),
   `0.16.0-forward-only-status.sql` (keeps status moves forward-only),
   `0.17.0-terms-consent.sql` (adds `trip_settings.terms_text` and the
   `orders.terms_accepted_at` / `terms_version` audit columns),
   `0.18.0-admin-timezone-bank-accounts.sql` (adds
   `trip_settings.admin_timezone` and the `bank_accounts` table),
   `0.19.0-bank-holder-courier-limits.sql` (adds the holder name, default
   courier and the five-bank / ten-courier guards),
   `0.20.0-trip-timezone-display.sql` (returns the trip zone from
   `lookup_order()` and uses it for the order-code date),
   `0.21.0-fresh-trip-products.sql` (archives the old catalogue when a new trip
   starts, plus the product copy RPC), `0.22.0-trip-scaling.sql` (server-paged
   trip list and archive action), `0.23.0-order-edits-audit.sql` (the
   `order_edits` log), `0.23.1-order-details-edit.sql`,
   `0.23.2-order-scheme-edit.sql`, `0.23.3-order-items-edit.sql`,
   `0.24.0-order-fees.sql` (the `order_fees` table and
   `admin_set_order_fees()`), `0.25.0-invoice-lookup.sql` (item prices and
   fee rows on the customer lookup for the printable invoice),
   `0.26.0-order-fee-receipts.sql` (one optional receipt per fee),
   `0.26.1-order-receipts-storage.sql` (the private `order-receipts` bucket),
   `0.27.0-order-purchase-receipts.sql` (purchase receipts for
   `Barang Dibeli`), `0.29.0-manual-couriers.sql` (the two
   `Tanpa kurir` options and their terms section), and
   `0.30.0-branding-theme.sql` (the `trip_settings.branding` bundle behind the
   Tampilan tab). `0.28.0` and `0.31.0` are frontend-only: the Produk filters
   and the Tampilan/invoice polish need no SQL.
2. Optional demo data: run `supabase/reset-demo.sql` first if you want a clean
   slate (it clears app/demo rows but keeps `auth.users` and `public.admins`),
   then run `supabase/seed.sql`. The seed builds five trips (active, upcoming,
   closed and archived, across WIB/WITA/WIT/JST), 21 products with active and
   archived rows, and 12 orders covering every status, FULL and DP schemes,
   settled and unsettled balances, regular and manual couriers, tracking,
   additional fees, edits, events, consent and receipts. Both files are
   idempotent; the seed alone is safe to re-run.
3. Authentication → Users → *Add user*: create the admin account with
   email + password. There is no public sign-up form, and none should be added.
4. Promote that account to admin, in the SQL editor:

   ```sql
   select public.grant_admin('admin@example.com');
   select public.revoke_admin('admin@example.com');  -- to take it back
   ```

   Being signed in is not enough. Admin rights come from the `public.admins`
   roster: `authenticated` is the role any account gets, so it cannot carry
   authority on its own. The panel refuses to open for an account that is not
   listed.

   Also turn off *Allow new users to sign up* (Authentication → Sign In /
   Providers). The database refuses non-admins regardless, but closed sign-up
   keeps strangers out of the user list and removes the need to reason about
   accounts you did not create.
5. Authentication → URL Configuration: add your site origin
   (`http://localhost:PORT` for local work, `https://<user>.github.io` in
   production) to *Site URL* and *Redirect URLs*.

## 2. Configure the frontend

Edit `js/config.js`:

```js
SUPABASE_URL: 'https://<project-ref>.supabase.co',
SUPABASE_ANON_KEY: '<anon public key>',
```

Use the **anon** key only. The service role key must never reach the browser —
row level security is what stops an anonymous visitor from writing data or
reading orders. RLS grants:

| table | anon | admin (`public.admins`) |
| --- | --- | --- |
| `trip_settings` | select | all |
| `products` | select | all |
| `orders` | — | select |
| `order_items` | — | select |
| `order_events` | — | select |
| `admins` | — | — (owner only) |

`authenticated` is a role, not an authorisation: every write policy asks
`public.is_admin()` instead. A signed-in account that is not on the roster can
read the catalogue and nothing else — no orders, no customer data, no admin
writes, and `admin_set_order_status()` answers `42501`.

No client role holds `insert`/`update`/`delete` on the order tables. Orders are
created by `submit_jastip_order()` and moved by `admin_set_order_status()`; both
are `SECURITY DEFINER`, so the browser needs no write privilege at all.

## 3. Run locally

Any static server works, for example:

```bash
python3 -m http.server 8000
# storefront: http://localhost:8000/
# admin:      http://localhost:8000/admin.html
```

## 4. Deploy to GitHub Pages

1. Settings → Pages → *Deploy from a branch* → branch `main`, folder `/ (root)`.
   Keep it on `main`: a Pages site tied to a side branch goes down when that
   branch is deleted, and stops tracking `main` the moment you branch off.
2. Push. The site appears at `https://<user>.github.io/<repo>/` — for this repo
   <https://bukupedia.github.io/Jastip-Lokal/>.
3. Open `https://<user>.github.io/<repo>/admin.html`, sign in with the account
   created in step 1.3.
4. All asset paths are relative (`./js/…`) so project pages work under a
   subdirectory. Do not switch them to absolute `/…` paths.

## How ordering works

The storefront posts `{ product_id, quantity, notes, payment_scheme }` to the
`submit_jastip_order()` RPC, plus `terms_accepted` / `terms_version` when the
buyer ticked the consent box. Prices, jastip fees, quotas and the amount due are
resolved server-side inside one transaction, so a tampered client cannot change
what it pays or oversell a product. The customer then gets a `wa.me` link with
the order code and the amount due pre-filled.

Buyers pick one of exactly two payment options at checkout: **DP 50%** or
**lunas 100%**. The percentage is a constant inside the RPC, not a setting —
`payment_scheme` is the only payment choice the client sends, and any value
other than `DP` or `FULL` is rejected with `VALIDATION_ERROR`.

Stock is reserved the moment an order is created, so an abandoned cart holds it.
Each order therefore has a payment window (`Batas waktu pembayaran`, default 60
minutes): once it passes, the order is cancelled automatically and its stock
returns to the catalogue. The storefront triggers that tidy-up on load, before
it reads the catalogue, so a burst of unpaid orders cannot leave a product
showing "Stok habis". Set the window to `0` to keep orders open indefinitely.

## Customer order lookup

`cek.html` lets a buyer check an order without messaging you. It needs the order
code from the success screen **and** the WhatsApp number typed at checkout; both
must match, so a shared or guessed code reveals nothing on its own.

The page calls one RPC, `lookup_order(p_code, p_wa)`. It returns the status,
amounts, item names and your WhatsApp number — never the customer's name,
address or phone, because `anon` still has no `SELECT` on `orders`. A wrong code
and a wrong phone get the same answer — nothing, because the function returns
null rather than raising, so a customer typo never lands in the API error log —
which also means the endpoint cannot be used to test whether a code exists.

The admin panel's WhatsApp messages include a link to this page with the code
already filled in, so customers learn it exists. Until the migration above is
applied the page shows "Layanan cek pesanan belum aktif" rather than a blank
error — PostgREST answers `PGRST202` for a function that is not there.

## Admin workflow

1. **Trip** — location, payment window, default payment method, PO close date,
   ETA, and the open/closed switch. *Lokasi* is deliberately broader than a
   city: a trip can target an event, a pop-up or a specific store. Closing PO
   disables ordering in the storefront; the payment window controls when unpaid
   orders expire. The DP percentage is not editable: it is fixed at 50%, and
   buyers choose between that and paying in full.
   "Mulai trip baru" archives the current trip (closed, no longer accepting
   orders) and opens the next one. Orders keep the trip they were placed under,
   so a finished trip stays readable as its own list. Every product is restocked
   to its *kuota per trip*, so last trip's leftovers do not carry over.
2. **Produk** — add or edit products. *Kuota per trip* is how many units you can
   bring on one trip; the badge shows what is left of it (`7/10`). Raising the
   number adds to what is left, so `+5` mid-trip means five more available, and
   saving the form without touching the number changes nothing. Set it to `0` to
   hide a product from the store while keeping past orders intact. Products
   already referenced by an order cannot be deleted (foreign key) — retire them
   via the quota instead.
   An optional description (500 characters) shows up in the storefront as a
   collapsible "Detail produk" panel on the product card.
3. **Pesanan** — advance an order through
   `Menunggu Pembayaran → Lunas → Barang Dibeli → Dikirim → Selesai`
   (or cancel it), then message the customer with one click. DP orders show the
   same steps as `Menunggu DP → DP Dikonfirmasi`; only the labels differ, the
   stored status is identical.
   The list pages 50 at a time and says where you are ("Menampilkan 51–100 dari
   123 pesanan"), so nothing disappears after the first screenful. Filter by
   status or by trip, or search a code, a name or a WhatsApp number — `0895…`
   finds a row stored as `62895…`. Each row names the trip it was placed under,
   so last month's orders cannot be mistaken for this month's. The number on the
   Pesanan tab is every order still waiting for payment, not just the ones on
   screen.
   Each row also has **Ubah data**, **Ubah produk**, **Biaya tambahan** and
   **Invoice**. Additional fees (parkir, packing, …) are labelled integer rows
   that roll into `total_amount`; a fee edit on an unpaid order recomputes the
   DP, and after the first payment the collected deposit is frozen while only
   the balance moves. **Invoice** opens a printable sheet (Cetak / PDF), a
   plain-text share through Web Share or the clipboard, and a WhatsApp send to
   the buyer.
4. **Setting** — operational and policy fields that must survive a trip
   change: the admin WhatsApp number, the panel timezone and the *Syarat &
   Ketentuan* text. Blank terms means checkout does not ask for consent. The
   timezone is an IANA name (`Asia/Jakarta` by default) used for every date and
   `datetime-local` input in the panel. All are saved separately from the trip
   RPC. Footer copy lives on **Tampilan** instead: the brand line, the tagline
   (blank hides it) and the invoice note all sit in one *Footer & invoice*
   group, next to the preview of the storefront footer.
5. **Kategori** and **Kurir** — one editor each, shaped like Produk (form above,
   list below). Renames cascade to products and old orders; deletes are refused
   while a row is still in use.
6. **Metode** — payment destinations, shaped like Produk. A row is a bank
   account, a static QRIS image or an e-wallet number; active rows are what the
   buyer can pick at checkout, and one of them is the default. Orders keep a
   snapshot of the row they were placed with, so editing or deactivating a
   destination never rewrites an old bill.
7. **Pesan** — WhatsApp templates. The defaults ship in `js/config.js`; the
   admin's edits are stored as overrides, so a blank textarea means "use the
   default". Unknown `{{tokens}}` are refused at save time. Payment templates
   can use `{{metode_pembayaran}}`, `{{instruksi_pembayaran}}` and
   `{{qris_url}}`.

When the terms text is filled in, checkout shows a consent block. The buyer can
open the full text in a dialog and must tick the box before `Buat Pesanan` is
accepted. The order records the acceptance time and an opaque version token
(hash of the wording), so you can tell which rules a buyer agreed to. The
database records consent but does not require it, which keeps a cached older
storefront able to check out; the storefront is the gate.
