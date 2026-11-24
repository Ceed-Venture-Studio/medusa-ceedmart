# Inventory Manager — Decisions and Source-System Notes

Companion to `inventory-manager-brd.md` and `inventory-manager-fsd.md`. Where
this document and the BRD/FSD disagree, this one reflects what was decided for
Ceedmart. It also answers FSD Phase 0 (source discovery).

Status: **all open questions decided, 18–19 Nov 2026 — implementation not started.**

---

## 1. Source system (FSD Phase 0)

The source system is Medusa v2, running in this repo (`app/ceedmart`), using
the stock Medusa inventory and stock-location modules (no Ceedmart changes to
either).

| Concept in BRD/FSD | What it is in Medusa |
|---|---|
| Location | `stock_location`. One per shop (`lib/shops/create-shop.ts`), plus the location(s) linked to the default sales channel for web orders. No separate Location table. |
| Product (thing counted) | `inventory_item`. Stable ID `iitem_…`. A variant links to one or more inventory items with a `required_quantity`. |
| Scan keys | `product_variant.sku` and `.barcode` — both unique-indexed, so exact matching is safe. |
| Expected quantity | `inventory_level.stocked_quantity` at that location. |
| Source API | Inventory module via Medusa `query.graph`, in-process. Read-only. |
| Units | None. Every quantity is a plain count of the inventory item. |
| Cost | None. Medusa holds selling prices only. |
| History | None. Levels are overwritten in place; there is no movement ledger. |

### Why `stocked_quantity`, not available
Placing an order only **reserves** stock; `stocked_quantity` drops at
**fulfilment** (`core-flows/src/order/workflows/create-fulfillment.ts`). A paid
web order awaiting dispatch is reserved but still on the shelf, so comparing a
shelf count against `available` (stocked − reserved) would report every such
order as a loss. Snapshots record both stocked and reserved; variance is
computed against stocked; reserved is shown for context.

---

## 2. Decisions

### D1 — Runs in the Medusa Admin
All screens (sync, count entry, review, reports, manual comparison) are Medusa
Admin UI routes in `app/ceedmart/src/admin`, backed by `/admin/inventory-manager/*`
API routes and a custom module, following the existing pattern (shops,
preorders, stock transfers).

Implication: count entry must work on a tablet in the admin, including
barcode entry via a USB/Bluetooth scanner acting as a keyboard (no camera
scanning in the MVP).

### D2 — Admin-only access
Any authenticated Medusa admin user can use the Inventory Manager. No
operator/supervisor/viewer roles and no RBAC module in the MVP.

The BRD's segregation of duties is kept by workflow rule rather than role:
**a user cannot approve a count they counted.** (To confirm — see §4.)

### D3 — Count by variant; pack size is the variant (revised 19 Nov 2026)
**Supersedes the original D3 below, which is kept for the record.**

Pack sizes are already modelled as variants, with the size in the option
value (staging, 5 Nov snapshot: 153 of 686 products, e.g. Golden Penny
Spaghetti → "1 Piece" / "1/2 Carton(10 Pieces)" / "1 Carton(20 Pieces)"),
and each variant has its own inventory item. The Inventory Manager counts
**each variant as its own line, in its own unit**. No conversion table, no
pack-size sign-off, no catalogue migration; the FSD's unit-conversion
requirements (BR-06/07, FR-04, FSD §4 unit rules) are dropped for the MVP.

Accepted cost: breaking a carton to sell loose pieces is not recorded, so a
count shows the carton line down and the piece line up. The review screen
groups a product's variants together so such pairs are read side by side. A
"break carton" action may come later.

#### Original D3 (superseded) — one stock record per packaged good, in base units (option b)
Replaces the FSD's separate conversion table as the primary mechanism.

Each packaged good has **one** inventory item counted in its smallest saleable
unit. Pack and carton are **variants** of the product, each linking to that
same inventory item with `required_quantity` = units it contains (e.g.
Pack → 1 × 6, Carton → 1 × 24). Medusa then deducts the right number of base
units whichever variant is sold, and availability per variant is computed
for free (`getVariantAvailability` divides by `required_quantity`).

The count screen derives its unit choices from those links: counting
"2 Cartons" = 2 × 24 = 48 base units, using the configured
`required_quantity`. The count row stores raw quantity, unit (variant),
factor and base quantity, so a later factor change never rewrites a past count
(BRD §9, FSD scenario 11).

Prerequisite: a **catalogue migration**. Today units are free-text variant
labels (`seed-wholefoods.cjs` stores "Unit: <measurement>"), and pack/carton
are likely separate products with separate stock. Before building we need a
read-only inventory of the live catalogue: which goods are sold in multiple
pack sizes, and how they are modelled now. The migration merges them onto one
inventory item and must preserve existing order history.

### D4 — Movement log is in scope
A read-only, append-only log of every change to `stocked_quantity` and
`reserved_quantity`, per inventory item and location, with before/after, delta,
time and — where knowable — cause. This is a record of the source's movements,
not a second sales ledger, so it does not conflict with BR-02. It is what lets
a supervisor explain a variance ("−3: two POS sales and a manual edit after
the snapshot").

**Capture mechanism (decided: option A, see D6).** Medusa emits
`inventory-level.updated` with only the level id — no before/after, no
delta, no cause. A subscriber reading the level afterwards cannot reliably
recover the delta when updates land close together. Options:

| Option | How | Pros | Cons |
|---|---|---|---|
| **A. Postgres trigger (recommended)** | `AFTER UPDATE/INSERT/DELETE` trigger on `inventory_level` writes old/new rows to `inventory_movement` in the same transaction. | Lossless; catches every writer, including scripts and direct SQL. | Lives in a migration, outside Medusa's module conventions. |
| B. Last-known diff in a subscriber | Keep last-seen quantities per level; on each event diff against current. | Pure Medusa. | Merges rapid updates; misses changes if events are dropped; ordering issues. |

**Cause attribution** (applies to either): match each movement against the
records that explain it — fulfilment created/cancelled (order + line item),
return received, `stock_transfer` (auto-pull), and Inventory Manager's own
approved adjustments (if write-back is ever added). Anything unmatched is
labelled **unattributed** (typically a manual edit in Admin → Inventory).

### D5 — Blind counting
Count sessions are blind by default. The count API does not return expected
quantities for a session until it is submitted; enforced server-side, not just
hidden in the UI.

Limitation to accept: admins can still see stock levels on Medusa's own
Inventory pages. Blind counting is a workflow control, not secrecy. (Optional
later: hide the core Inventory page for counters — not possible without roles,
see D2.)

---

## 3. Prerequisites before the pilot

Existing behaviour that would otherwise show up as variances and erode trust
in the first counts:

1. **POS double-fulfilment.** The till fulfils server-side in
   `/pos/orders/:id/record-payment` and then calls `createFulfillment` again
   from `payment-dialog/hooks.ts:258` with a pre-payment copy of the order.
   Expected effect: a "Fulfillment failed" toast per sale and POS orders that
   never reach `delivered`. Verify on staging; then drop the client-side
   fulfilment. Also check for paid POS orders still holding reservations
   (`scripts/backfill-fulfillments.ts`, dry run).
2. **Auto-pull moves stock on paper instantly.** `subscribers/auto-pull-inventory.ts`
   moves `stocked_quantity` between locations at order time and marks the
   transfer `completed`, while the goods have not moved. A count at either
   shop will disagree. Decided: pause it (D15).
3. **Online orders not fulfilled in Admin** keep their stock reserved. Not a
   variance (stocked is right), but reports should surface old open
   reservations.

---

## 4. Further decisions (18 Nov 2026)

| # | Question | Decision |
|---|---|---|
| D6 | Movement log capture | **Database trigger** on `inventory_level` (D4 option A). |
| D7 | Self-approval | **Blocked.** The approver must be a different admin from whoever counted. |
| D8 | Which counts need approval | **All** submitted counts, including zero-variance ones. |
| D9 | Snapshot age | **Warn after 24 h** on an open session; session and reports flagged. No block. |
| D10 | Counting while trading | **Allowed.** Movements after the snapshot are listed against each variance from the movement log. |
| D11 | Cadence | **Weekly full count** per location. Ad hoc counts still possible. |
| D12 | Catalogue check for D3 | **Read-only query against staging**, producing a list of multi-pack goods for review. |
| D13 | Pack-size sign-off | ~~Each shop manager approves; operations lead settles conflicts.~~ **Withdrawn** — no pack sizes to sign off under revised D3. |
| D14 | POS double fulfilment | **Verify on staging, then remove** the till's client-side fulfilment. |
| D15 | Auto-pull | **Paused** before counting starts. Revisit with proper transfers later. |
| D16 | Export formats | **XLSX** only. |
| D17 | Write-back to Medusa stock | **Out of scope** (BRD default, not revisited). |

### D18 — Required quantity disabled (19 Nov 2026)
One variant always consumes exactly one unit of its own inventory item.

- **Data correction**, dry run first: set every `required_quantity` ≠ 1 back
  to 1 and repair mis-links. Staging found 14 such links, mostly created
  2026-06-29 and apparently stock counts typed into the wrong field (DELL N231
  mouse ×8, Lenovo Ideapad ×5, several ×2–3); Logitech Wired Keyboard linked
  to the Logitech Mouse item; Mullet Fish carton sharing the "medium size"
  item. Ops confirms Indomie Table ×10 and Banga ×4 first — they may be real
  bundles. Re-run the query against production before applying.
- **Guard**: a middleware on the admin variant ↔ inventory-item link routes
  rejects any `required_quantity` other than 1.

### D19 — Reservations made instant: every order is fulfilled when placed (19 Nov 2026)
Medusa cannot run without reservations — fulfilment refuses a managed item
with none (`core-flows/src/order/workflows/create-fulfillment.ts:302`) — so
"disabled" means **reserved is created and consumed at once**:

- POS: already fulfils inside `/pos/orders/:id/record-payment` (unchanged).
- Web: new subscriber on `order.placed` calls `fulfillOrderNow`. Web orders
  exist only after payment, so nothing unpaid is deducted. Failures are
  logged and left for the backfill script; they never block the order.
- One-off: `scripts/backfill-fulfillments.ts` clears existing open
  reservations.
- Consequences accepted: "fulfilled" means "out of stock", not "packed"
  (Shipped / Delivered unchanged); cancelling a web order means cancelling its
  fulfilment first (restores stock), then the order.
- Inventory Manager: expected = `stocked_quantity`; reserved is ~0 and no
  longer shown.

### D20 — Sold-not-dispatched goods shown at review (19 Nov 2026)
Under D19 a paid web order leaves stock before it leaves the shelf, so a count
sees it as a gain. The review screen lists, per counted variant, paid orders
placed before the count that are not yet shipped/delivered, next to the
variance (from the movement log, D4). Staff are not asked to set them aside.

Note on D2: there are no roles, so approvers are recorded by name on the
approval, not enforced by permissions.

---

## 5. Proposed build order

0. Prerequisites: §3 (POS double fulfilment, pause auto-pull), D18 data
   correction + guard, D19 instant-fulfil subscriber + reservation backfill.
1. Movement log (D4/D6) — starts accumulating history immediately and is
   useful on its own. **Built 24 Nov 2026** (module `inventory_manager`):
   - Trigger `ceedmart_inventory_movement` on `inventory_level` writes
     `inventory_movement` rows (before/after/delta for stocked and reserved,
     time, transaction id) for inserts, quantity updates, soft deletes,
     restores and deletes. A logging failure raises a WARNING and never
     blocks the stock change.
   - Job `attribute-inventory-movements` (every 5 min, 2-min settle, 2-min
     match window) labels each movement: fulfilment, fulfilment cancelled,
     reservation made/released, return received, transfer in/out, location
     added/removed — otherwise *Manual or unexplained*.
   - `GET /admin/inventory-movements` and a *Stock movements* panel on the
     inventory item page.
   - Limits: a reservation removed with the inventory service's hard delete
     (no Medusa workflow does this; they soft-delete) leaves nothing to match
     and shows as unexplained. Fulfilment and return matching are unit-tested
     but still to be checked against real orders on staging.
2. Module + migrations: snapshot, snapshot rows, count session, count rows,
   review events, comparison runs, audit. **Built 24 Nov 2026** (data model
   and rules; screens and API routes come with step 3):
   - Tables `stock_snapshot`, `stock_snapshot_row`, `stock_count`,
     `stock_count_row` (Migration20261124120000). Review decisions and
     status changes go to the shared `audit_event` trail via
     `lib/state-machine`, not a table of their own. Comparison runs are
     left to step 4, where their mapping is designed.
   - Snapshot = every live inventory level at a location, read in one
     repeatable-read transaction, with product details copied. Its Postgres
     snapshot is stored, so movements after it are found exactly
     (`pg_visible_in_snapshot`), with no time window to tune (D10).
   - Count: draft → submitted → approved | rejected | recount_requested;
     draft → cancelled. Rejecting, recounting and cancelling need a reason.
     Whoever started, counted or submitted a count cannot review it (D7).
     A recount is a new attempt: chosen lines blank, the rest carried over
     and locked; earlier attempts are kept.
   - Lines: blank = not counted; 0 is a count; whole numbers only;
     "not present" needs a reason and counts as 0. Expected stock is
     withheld while a blind count is in draft (D5). Variances are fixed at
     submission. Database check constraints back these rules up.
   - Scan: exact barcode, then exact SKU (case-insensitive); two lines
     sharing a code is reported as ambiguous, never guessed.
   - Code: `lib/inventory-manager/{rules,snapshots,counts}.ts`.
3. Count workflow in Admin: snapshot pin, blind entry with scanner, one line
   per variant (D3), submit / review (grouped by product, with D20's
   undispatched orders) / recount.
4. Reports (weekly cadence, daily/weekly/monthly views, XLSX) and manual
   comparison.
