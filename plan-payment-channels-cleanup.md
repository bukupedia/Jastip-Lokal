# Implementation Plan — 0.39.0: Retire `bank_accounts`

**Status:** Ready for review · **Date:** 2026-12-26 · **Scope:** planning only; no code or SQL in this step
**PRD:** [prd-payment-channels-cleanup.md](prd-payment-channels-cleanup.md)
**Predecessor:** [plan-payment-channels.md](plan-payment-channels.md) (§11 “Later, after
one compatibility release”)

Prerequisite: 0.38.0 and 0.38.1 are applied and verified (staging done
2026-12-25). Release 0.39.0 is one SQL delta plus a frontend cleanup. Decisions
D39.1–D39.8 live in the PRD.

## 1. Delivery sequence

1. **WS1 — wire the admin** (frontend): order select pair, message tokens,
   invoice row, transitional Bank-tab hide.
2. **WS2 — aliases** (same commit): `akun_bank*` from the snapshot.
3. **WS4a — tab rename** (frontend): **Metode** → **Pembayaran**, ids unchanged.
4. **WS3 — seed, migration, guard** (SQL + dev files): `0.39.0` delta,
   `schema.sql`, `seed.sql`, `reset-demo.sql`, `0.38.0` absence guard.
5. **WS4b — remove the legacy paths** (frontend): Bank tab, storefront bank
   block, formatters, API calls. After WS3, so nothing references dropped
   objects.
6. Tests and docs, then deploy **SQL → frontend**, then the staging checklist.

WS1–WS2 and WS4a are safe on a 0.38 database and degrade on a pre-0.38 one.
WS4b assumes 0.38+; see §8.

## 2. Workstream 1 — Wire the admin

### 2.1 Load the order snapshot (`js/admin.js`)

The admin order read is `ORDER_SELECT_BASE` composed with optional pairs in
`buildPage()`, then walked back through `attempts` / `addAttempt()` on
`42703` / `PGRST204`. Add a seventh pair:

```js
/** 0.38.0 payment snapshot, separate so a pre-0.38 database still lists orders. */
const ORDER_SELECT_CHANNEL = ', payment_channel, payment_channel_id';
let paymentChannelColumns = null;   // tri-state: null untested, true/false answered
```

- Add `withChannel` to `buildPage()` and append `ORDER_SELECT_CHANNEL`.
- Add `withChannel` to the attempt descriptor and write the flag on success
  (`paymentChannelColumns = chosen.withChannel`), exactly like
  `settlementColumns` / `orderTimezoneColumns`.
- Do not normalise in `fetchOrders()`; `invoiceSummary()` and
  `buildContactLink()` already call `normalizePaymentChannel()`.

**Fix the walk-back while here.** The current Cartesian product over six pairs
is up to 32 sequential requests on an old database; a seventh makes 64. Replace
it with an ordered newest-first drop list, skipping pairs already known missing:

| Attempt | Included pairs |
|---|---|
| 1 | channel, timezone, settlement, fees + receipts, tracking, trip |
| 2 | drop channel |
| 3 | drop timezone |
| 4 | drop settlement |
| 5 | drop receipts (fees base only) |
| 6 | drop fees |
| 7 | drop tracking |
| 8 | base (`ORDER_SELECT_BASE`) |

Receipts always drop before fees because `order_fee_receipts` needs
`order_fees`. Ship the list as one array of descriptors, not nested loops; the
existing `isMissingSchema()` guard and the “first success wins” loop stay.

Expose `supportsOrderChannel()` (reads the tri-state) if the panel needs to
explain a missing snapshot; the message path can just see `undefined`.

### 2.2 Fill the channel message tokens (`buildContactLink()`, `js/admin.js`)

```js
const channel = normalizePaymentChannel(order?.payment_channel);
// …
metode_pembayaran: channel ? formatPaymentChannel(channel) : '—',
instruksi_pembayaran: channel ? paymentChannelInstructions(channel) : '—',
qris_url: channel?.kind === PAYMENT_CHANNEL_KINDS.QRIS && channel.qrImageUrl
  ? channel.qrImageUrl
  : '—',
```

This is what makes the default `payment_instructions` body render. That template
is already in `ORDER_MESSAGE_TEMPLATE_IDS` for `PENDING_DP`, `DP_PAID`,
`PURCHASED`, `DISIAPKAN`, `SHIPPED` and `COMPLETED`, and
`messageTemplateApplies()` already hides it when there is no snapshot, the order
is cancelled, or `paymentState()` is `SETTLED`.

### 2.3 Show the destination on the invoice sheet

`invoiceSummary()` already returns `paymentChannel`, `paymentChannelText`,
`paymentChannelInstructions` and `paymentChannelKind`, and `invoiceText()`
already prints `Metode:`. The on-screen sheets do not:

- `js/admin.js` → `buildInvoiceNode()`: after the `Skema:` row, add
  `Metode: <summary.paymentChannelText>` when non-empty, and a text QRIS row
  when `paymentChannelKind === QRIS && paymentChannel.qrImageUrl`.
- `js/cek.js` → `buildInvoiceSheet()`: the same row.

Use `createElement` / `textContent` only. Keep instructions off the sheet
(D39.5); they stay in the WhatsApp message and the shared text.

No change to `openInvoice()`: once §2.1 lands, the order row carries the
snapshot and `invoiceSummary(order, …)` finds it.

### 2.4 Transitional Bank-tab hide (`AdminUI`)

Add `setBankTabVisible(visible)`:

- toggle `#tab-bank` with `hidden` **and** `tab.hidden`;
- if the hidden tab is `aria-selected="true"`, call `selectTab('metode')`;
- make `selectTab()` ignore a hidden tab so a programmatic path cannot reopen it;
- call `setBankTabVisible(false)` from `clearSensitive()` so a sign-out never
  reveals it.

Call it from `loadAll()` next to `setBankAvailable()`:

```js
const channelsConfirmed = AdminStore.get().settingsLoaded
  && AdminApi.supportsPaymentChannel();
AdminUI.setBankTabVisible(!channelsConfirmed);
```

Starting from “hidden” avoids a flash of the legacy tab while the first read is
in flight. `supportsPaymentChannel()` is the trip-column probe from
`fetchTrip()` (same 0.38.0 file as the table) and is only written on a
successful read, so a network blip cannot un-hide the dead editor. On a
confirmed pre-0.38 database it is false and the Bank tab shows, which keeps
R1.7.

This is a one-release stopgap. WS4 deletes the tab, the function and the call.

## 3. Workstream 2 — Keep the legacy tokens as aliases

### 3.1 One helper in `js/config.js`

```js
/**
 * Deprecated 0.39.0 aliases kept for saved template overrides. An order has one
 * destination, so the second slot is deliberately empty.
 */
function legacyBankTokens(channel) {
  const label = formatPaymentChannel(channel);
  return {
    akun_bank: label || 'rekening admin',
    akun_bank_1: label,
    akun_bank_2: '',
  };
}
```

- `buildContactLink()` spreads it: `...legacyBankTokens(channel)`.
- `MESSAGE_TOKENS` keeps the three entries, labelled
  “(lama) Rekening dari metode pesanan”.
- `unknownMessageTokens()` is untouched; the tokens stay valid.
- The storefront uses no templates, so `app.js` needs none of this.

### 3.2 Semantics and exit

- Before 0.39: `akun_bank` was up to two selected banks joined by ` / `.
- From 0.39: the order's one channel. `akun_bank_2` is empty.
- 0.40.0: a migration rewrites stored `trip_settings.message_templates`
  bodies (`{{akun_bank}}` and `{{akun_bank_1}}` → `{{metode_pembayaran}}`,
  `{{akun_bank_2}}` → empty), then another delta removes the tokens and
  `legacyBankTokens()`. Do not bundle that into 0.39.

## 4. Workstream 3 — Seed, migration and guard

### 4.1 `supabase/seed.sql`

Replace the whole “3. Bank accounts” block with a channel block. Fixed ids keep
the seed idempotent and reuse the old bank ids so a database that already ran
the 0.38 backfill matches by id.

| id suffix | kind | active | sort | notes |
|---|---|---|---|---|
| `…0001` | `BANK` | yes | 1 | BCA, holder “Jastip Lokal Bali”, default |
| `…0002` | `BANK` | yes | 2 | Mandiri |
| `…0003` | `EWALLET` | no | 100 | GoPay, inactive showcase |
| `…0004` | `QRIS` | no | 101 | `qr_image_url` placeholder (D39.7) |

- `insert … on conflict (id) do update set …` so a re-seed refreshes the demo.
- The 10-row cap trigger is insert-only, so 4 rows are safe.
- The inactive QRIS keeps the one-active-QRIS index satisfied.
- Section 3 must run **before** the `trip_settings` upsert, because
  `default_payment_channel` references `payment_channels(id)`.

Add `default_payment_channel` to the `trip_settings` insert column list and its
`on conflict … do update set`, with `'f1000000-0000-4000-8000-000000000001'`.

Keep the demo `message_templates` override (it uses `{{akun_bank}}`): it is the
live proof that the alias still renders.

Remove every `update`/`delete`/`insert` touching `bank_accounts`.

### 4.2 `supabase/reset-demo.sql`

Replace the bank block (after `delete from public.orders`) with:

```sql
-- trip_settings.default_payment_channel is ON DELETE SET NULL; clearing it
-- first keeps the reset explicit and independent of cascade behaviour.
update public.trip_settings set default_payment_channel = null;
delete from public.payment_channels;
```

Keep it before `delete from public.trips` / `trip_settings` as today. No delete
guard exists on channels, so no unhide step.

### 4.3 `supabase/migrations/0.39.0-retire-bank-accounts.sql`

One `do` block for the copy + verify, then the drops. Every step is
`if exists` / `if to_regclass(…) is not null`, so a re-run is a no-op.

```sql
-- 0.39.0 — retire the legacy bank roster (D3).
-- Copies any bank row that post-dates the 0.38 backfill, then removes the
-- table and its admin RPC. Safe to re-run.

do $fn$
begin
  if to_regclass('public.payment_channels') is null then
    raise exception 'Jalankan 0.38.0-payment-channels.sql dulu.'
      using errcode = 'P0001', hint = 'PAYMENT_CHANNELS_MISSING';
  end if;
  if to_regclass('public.bank_accounts') is null then
    return;
  end if;

  insert into public.payment_channels (
    id, kind, provider, label, account_number, account_holder_name,
    is_active, sort_order
  )
  select
    b.id,
    'BANK',
    btrim(b.bank_name),
    btrim(b.bank_name),
    btrim(b.account_number),
    coalesce(nullif(btrim(b.account_holder_name), ''), btrim(b.bank_name)),
    b.selected_rank is not null,
    coalesce(
      b.selected_rank::int,
      100 + row_number() over (
        order by b.selected_rank nulls last, b.bank_name, b.id
      )::int
    )
  from public.bank_accounts b
  where not exists (
    select 1 from public.payment_channels p where p.id = b.id
  );

  if exists (
    select 1 from public.bank_accounts b
    where not exists (
      select 1 from public.payment_channels p where p.id = b.id
    )
  ) then
    raise exception 'Sebagian rekening belum tersalin ke metode pembayaran.'
      using errcode = 'P0001', hint = 'BANK_NOT_MIGRATED';
  end if;

  if not exists (
    select 1 from public.trip_settings where default_payment_channel is not null
  ) then
    update public.trip_settings ts
       set default_payment_channel = (
         select b.id from public.bank_accounts b
          where b.selected_rank = 1
          limit 1
       )
     where ts.id = 1;
  end if;
end
$fn$;

drop function if exists public.admin_set_bank_selection(uuid[]);
drop table if exists public.bank_accounts;          -- drops indexes, policies,
                                                    -- grants and its triggers
drop function if exists public.enforce_bank_account_limit();
drop function if exists public.guard_bank_account_delete();
```

Notes:

- `admin_set_bank_selection()` returns `setof public.bank_accounts`, so it must
  go before the table.
- `drop table` without `cascade`: there is no FK to `bank_accounts` anywhere
  (verified), so a dependency here would be a real bug worth failing on.
- The re-copy is what makes D39.2 safe for a bank added after 0.38. Existing
  channel rows are never overwritten, so an admin edit survives.
- A project that never ran 0.38 gets `PAYMENT_CHANNELS_MISSING`; the deploy
  order is 0.38 → 0.39.
- The `payment_channels` 10-row cap trigger still runs on the copy. If the
  combined roster would exceed 10, the insert aborts the whole `do` block and
  the table is left intact; prune the channel list first and re-run. Say so in
  the error path docs rather than bypassing the trigger.

### 4.4 `supabase/schema.sql`

Delete every bank object. Current blocks (line numbers at `389328b`; match by
symbol, not by line):

| Block | Current location |
|---|---|
| `create table public.bank_accounts` + checks + index + comments | ~613–646 |
| `enforce_bank_account_limit()` + trigger | ~652–671 |
| `guard_bank_account_delete()` + trigger | ~673–691 |
| `alter table public.bank_accounts enable row level security` | ~1346 |
| `bank_accounts_*` policies | ~1482–1512 |
| `grant … on public.bank_accounts …` | ~1536–1537 |
| `admin_set_bank_selection()` + comment + grants | ~4014–4070 |
| bank→channel backfill `do` block | ~4381–4415 |

Keep `payment_channels`, its RPCs, `orders.payment_channel*` and
`trip_settings.default_payment_channel`. The fresh script must not mention
`bank_accounts` at all.

### 4.5 Historical replay: guard `0.38.0`

`tests/db.test.mjs` applies `0.38.0-payment-channels.sql` after `schema.sql`.
Once `schema.sql` has no `bank_accounts`, that file fails in two places: the
explicit grants and the backfill. Keep the file's behaviour and make it
absence-tolerant (D39.3):

```sql
-- Keep the legacy editor working on a 0.38-only project, but stay replayable
-- after 0.39.0 drops the table.
do $fn$
begin
  if to_regclass('public.bank_accounts') is not null then
    execute 'grant select on public.bank_accounts to anon, authenticated';
    execute 'grant insert, update, delete on public.bank_accounts to authenticated';
  end if;
end
$fn$;
```

and in the backfill block:

```sql
if to_regclass('public.bank_accounts') is not null
   and not exists (select 1 from public.payment_channels) then
```

`GRANT` is a utility statement, hence `execute` inside `plpgsql`. Do not remove
the 0.38 grants outright: a hardened 0.38-only project still relies on them.

Rejected alternative: create an empty `bank_accounts` stub in the test setup.
It keeps the migration files pristine but leaves a real replay bug for anyone
who applies 0.38 after 0.39, and it hides the missing dependency from the suite.

## 5. Workstream 4 — Retire the UI and SQL surface

### 5.1 `admin.html`

- Remove `<button id="tab-bank">` and `<section id="panel-bank">` (form, list,
  count, empty state, notes).
- Rename the tab label only: `<button id="tab-metode" … data-tab="metode">
  <i class="fa-solid fa-wallet"></i> Pembayaran</button>`.
- Keep `panel-metode`, `tab-metode`, `data-tab="metode"`, all `channel-*` ids
  and every “Metode Pembayaran” string inside the panel.
- The tab strip is `overflow-x-auto` with `shrink-0` tabs; today it holds 11
  tabs (10 after Bank is removed), and “Pembayaran” is longer than “Metode”, so
  check 375 px for horizontal scroll rather than wrapping.

### 5.2 `js/admin.js`

Remove, in dependency order:

- **AdminApi**: `BANK_COLUMNS`, `BANK_COLUMNS_LEGACY`, `bankHolderSupported`,
  `supportsBankHolder()`, `sortBanks()`, `fetchBankAccounts()`,
  `bankWriteColumns()`, `createBankAccount()`, `updateBankAccount()`,
  `deleteBankAccount()`, `saveBankSelection()`, their exports,
  `supportsBanks()`, `BANK_ACCOUNT_LIMIT`.
- **probeFeatures()**: `has('bank_accounts', 'id')`, the `banks` destructure and
  `features.banks`.
- **AdminStore**: `bankAccounts`, `editingBankId`, and both reset points.
- **AdminUI**: `bankRows`, `resetBankForm()`, `syncBankFormState()`,
  `setBankBusy()`, `renderBankForm()`, `setBankHolderAvailable()`,
  `setBankAvailable()`, `renderBankList()`, `showBankError()`,
  `setBankTabVisible()` (once WS4 lands; it was WS1's stopgap), their exports,
  and the `bank-*` ids in the `els` handle list.
- **AdminApp**: `refreshBanks()`, `handleBankSubmit()`, `startEditBank()`,
  `cancelEditBank()`, `deleteBank()`, `handleBankSelection()`, and the
  `bank-form`, `bank-cancel`, `banks-body` listeners.
- **loadAll()**: `banksResult` in `Promise.allSettled`, `bankAccounts`, the
  `setBankAvailable` / `setBankHolderAvailable` / `renderBankList` calls.
- **mapDbError()**: `BANK_NOT_FOUND`, `BANK_LIMIT_REACHED`, `BANK_ACTIVE`.

Keep every `channel-*` handler, `PAYMENT_CHANNEL_LIMIT`, the QRIS upload path
and the Metode panel copy.

### 5.3 `index.html`

Remove `#checkout-banks` and `#checkout-bank-list` (the `<div>` at ~412 and its
`<ul>`). Keep `#checkout-channels`, `#checkout-channel-list`,
`#checkout-channel-empty`, `#tpl-payment-channel`, and the **Metode Pembayaran**
legend.

### 5.4 `js/app.js`

- Remove `fetchBankAccounts()` and its export.
- Remove the `bankAccounts` slice from the store (initial state, reset) and the
  `ApiService.fetchBankAccounts()` entry in `load()` (the only caller).
- Remove `UI.renderBankAccounts()` and the `checkoutBanks` /
  `checkoutBankList` handles, including the `data-copy-bank` click listener.
- In `renderPaymentChannels()`, drop the “hide the legacy block when supported”
  toggle; the legacy block no longer exists.
- `buildOrderConfirmationLink(digits, order, trip)`: drop the `bankAccounts`
  parameter, `bankLabels` and the bank fallback. Keep the channel lines
  (`Metode pembayaran`, instructions, QRIS image).
- `renderSuccess(order, trip)`: drop the third argument and update the caller.

### 5.5 `js/config.js`

- Remove `formatBankAccount()` and `formatBankAccounts()`.
- Add `legacyBankTokens()` (§3.1) and export it in the header comment block.
- Update `MESSAGE_TOKENS` labels for the three aliases.
- Keep `normalizePaymentChannel`, `formatPaymentChannel`,
  `paymentChannelInstructions`, `PAYMENT_CHANNEL_KINDS`.

### 5.6 Docs

- `CHANGELOG.md`: a 0.39.0 entry under `[Unreleased]` (moved to its own block on
  release): admin uses the snapshot, aliases, one payment tab, legacy table
  removed. Call out the `akun_bank_2` semantic change.
- `AGENTS.md`: replace the 0.18/0.19 bank sections with a short historical
  note; add a 0.39.0 section; drop `bank_accounts` from the RLS table; add
  `0.39.0-retire-bank-accounts.sql` to the deployment order; update the tab
  list and the message-token section.
- `README.md`: drop the Bank tab bullet and the `bank_accounts` mention; describe
  **Pembayaran**.
- `plan-payment-channels.md`: mark “Later, after one compatibility release” as
  landed in 0.39.0.

### 5.7 What stays

- `public.payment_channels`, its RPCs, the `payment-assets` bucket and policies.
- `orders.payment_channel` (jsonb snapshot) and `orders.payment_channel_id`
  (`on delete set null`): permanent bill history; never derive old bills from
  the live table.
- `trip_settings.default_payment_channel` and its FK.
- `legacyBankTokens()` and the three tokens, until 0.40.0.
- The historical `0.38.0` / `0.38.1` files.

## 6. Test plan

### 6.1 DB suite (`tests/db.test.mjs`)

1. **Schema list** — replace `bank_accounts` with `payment_channels` in the
   table-count list (still 14) and assert `to_regclass('public.bank_accounts')`
   is null after a fresh `schema.sql`.
2. **0.38 replay** — keep `db.exec(paymentChannelMigration)`; assert it does not
   recreate `bank_accounts` and does not error (the guard works).
3. **0.39 migration** — build the legacy fixture the migration will meet:
   ```sql
   create table public.bank_accounts (
     id uuid primary key,
     bank_name text not null,
     account_holder_name text,
     account_number text not null,
     selected_rank smallint,
     created_at timestamptz not null default now()
   );
   ```
   Insert three rows (rank 1, rank 2, null), clear
   `trip_settings.default_payment_channel`, run `0.39.0`, then assert:
   - three channels exist with the same ids; ranks 1/2 are active, null is not;
   - the default is the former rank 1;
   - `bank_accounts` is gone and `admin_set_bank_selection(uuid[])` is gone;
   - a second run is a clean no-op.
4. **Re-copy** — on a 0.38-shaped fixture, pre-create the rank-1 channel with an
   edited label, add a fourth bank row, run `0.39.0`: the edited row is untouched
   and the fourth is copied.
5. **Guard** — with `payment_channels` dropped/renamed, `0.39.0` raises
   `PAYMENT_CHANNELS_MISSING` and leaves `bank_accounts` in place.
6. Keep the existing channel tests (active-only RLS, snapshot on order, lookup
   PII, direct-write refusal, default set/clear).

### 6.2 Web suite (`tests/regression.test.mjs`)

Remove:

- `formatBankAccount` / `formatBankAccounts` cases and the harness imports;
- the “bank table and its two-account guard” block;
- “only an admin can change the selected accounts”;
- “the admin Bank tab is a form plus a list”;
- “the storefront shows selected banks …”;
- the 0.19 holder/limit/delete blocks and the `reset-demo` bank assertion.

Keep / add:

- the `akun_bank*` token presence (still in `MESSAGE_TOKENS`), but assert the
  bodies are now fed from `legacyBankTokens()`; add unit cases for BANK, QRIS
  and “no channel → `rekening admin` / empty second slot”;
- a source assertion that `buildContactLink()` reads `order?.payment_channel`
  and supplies `metode_pembayaran`, `instruksi_pembayaran`, `qris_url`;
- `payment_instructions` applicability with a snapshot, and its absence without
  one (extend the existing `messageTemplateApplies` block);
- `ORDER_SELECT_CHANNEL` + `paymentChannelColumns` + the ordered attempt list
  (source assertions, like the existing fallback tests);
- `admin.html`: no `tab-bank` / `panel-bank` / `bank-form`, `#tab-metode` text is
  `Pembayaran`, `#panel-metode` headings still contain “Metode Pembayaran”;
- `index.html`: no `checkout-banks`, still has `checkout-channels`;
- `schema.sql`: no `bank_accounts`; `seed.sql`: inserts `payment_channels`, no
  bank rows; `reset-demo.sql`: clears channels, no bank rows;
- the `0.39.0` migration text: `to_regclass`, the three drops, `BANK_NOT_MIGRATED`.

### 6.3 Manual staging checklist

1. Apply `0.39.0` after dumping `bank_accounts` (CSV).
2. Reload the panel: one payment tab **Pembayaran**, no **Bank**; headings still
   say “Metode Pembayaran”.
3. Open an order with a snapshot: **Pesan lain…** offers **Instruksi
   pembayaran**; the generated message names the channel and fills the aliases.
4. Open **Invoice**: the sheet shows `Metode:`, and the shared text matches.
5. `cek.html`: unchanged buyer view; the printed sheet shows `Metode:`.
6. Checkout: pick a channel, place a test order, pay nothing, cancel it; quota
   returns.
7. Fresh dev: `schema.sql` → `seed.sql` → storefront shows the two active bank
   channels; `reset-demo.sql` empties channels and the seed restores them.
8. Re-run `0.39.0`: no change, no error.

## 7. File map

**Add**

- `supabase/migrations/0.39.0-retire-bank-accounts.sql`
- `prd-payment-channels-cleanup.md` (this pair)
- `plan-payment-channels-cleanup.md`

**Modify**

- `supabase/schema.sql` (drop bank objects)
- `supabase/seed.sql` (channels, not banks)
- `supabase/reset-demo.sql` (clear channels)
- `supabase/migrations/0.38.0-payment-channels.sql` (absence guards)
- `js/config.js` (alias helper, drop bank formatters)
- `js/app.js` (drop bank read/render/branch)
- `js/admin.js` (order pair, tokens, invoice row, drop bank paths)
- `js/cek.js` (invoice `Metode:` row)
- `admin.html` (drop Bank section, rename tab label)
- `index.html` (drop checkout bank block)
- `tests/db.test.mjs`
- `tests/regression.test.mjs`
- `AGENTS.md`, `README.md`, `CHANGELOG.md`
- `plan-payment-channels.md` (mark D3 follow-up landed)

## 8. Deploy and rollback

**Order: 0.38 → 0.39 SQL → 0.39 frontend.** The 0.39 frontend no longer reads
`bank_accounts`, so applying the SQL first is required. Frontend-first against a
pre-0.38 database leaves no payment editor (the Metode tab shows the 0.38.0
note) and WhatsApp falls back to “rekening admin”; document it, do not support
it.

- **Before the migration**: export the roster.
  `copy (select * from public.bank_accounts) to stdout with csv header;` or
  `pg_dump -t public.bank_accounts --data-only`.
- **Frontend rollback** to 0.38.x is safe on a 0.39 database: 0.38 already
  prefers channels and only uses banks as a pre-0.38 fallback.
- **Database rollback** is not supported. Re-creating the table would not
  restore the old admin RPC or the policies. Restore from the dump only if the
  channel roster is also lost.
- **Staging residue**: the cancelled test order and the inactive QRIS channel
  from 0.38 stay; `admin_delete_payment_channel()` still refuses a referenced
  channel (`CHANNEL_IN_USE`). The drop does not touch them.

## 9. Definition of done

- `npm test` (web + db) green; CI green; Pages deploy green.
- No live `bank_accounts` reference outside historical migrations and the tests
  that assert the drop.
- The 0.39 migration is idempotent, lossless for post-0.38 banks, and refuses to
  run before 0.38.
- Admin: one payment tab; order messages/invoices use the snapshot; aliases
  fill; pre-0.38 note still works.
- Fresh `schema.sql` + `seed.sql` has active channels and a working checkout.
- CHANGELOG, AGENTS, README updated; the 0.40 alias removal is written down as
  the next step.

## 10. Risks

| Risk | Mitigation |
|---|---|
| Bank added after 0.38 is lost | Re-copy missing ids in the migration; CSV dump in the checklist |
| Combined roster exceeds the 10-channel cap | The trigger aborts the copy and leaves the table; prune channels, re-run |
| 0.38 replay fails on a 0.39 schema | `to_regclass` guards; db test asserts the no-op |
| Attempt walk-back explodes to 64 requests | Ordered newest-first drop list, ≤ 8 attempts |
| Alias keeps a false “second account” | `akun_bank_2` empty; changelog + docs |
| 0.39 frontend on a pre-0.38 database | Documented deploy order; Metode tab note; no silent bank writes |
| Two payment tabs remain | WS4 deletes the tab; WS1's hide is tested as transitional |
| QRIS seed placeholder looks broken | Row is inactive; buyers never see it; admin can upload the real image |
