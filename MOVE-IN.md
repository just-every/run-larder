# Moving in from Odoo

Larder's first move-in kit reads Odoo 17/18 CSV exports made with **“I want to update data (import-compatible export)”** ticked: technical field names, the External ID in the `id` column, relations as `field/id`, and one2many lines (order lines, BOM lines, operations) on continuation rows whose parent cells are blank. Name each file after its model. Columns other than those below are listed as “not read”.

| File | Required columns | Also read |
| --- | --- | --- |
| `res.partner.csv` | `id, name` | `customer_rank, supplier_rank, email, vat, is_company` |
| `uom.uom.csv` | `id, name, category_id/id, uom_type` | `factor` (smaller units), `factor_inv` (bigger units), `active` |
| `product.product.csv` | `id, default_code, name, uom_id/id` | `type, product_tmpl_id/id, product_template_attribute_value_ids` (“Attribute: Value, …”), `route_ids/id` (manufacture route marks the item as made), `standard_price, list_price, active` |
| `stock.location.csv` | `id, complete_name, usage` | `active` (only `internal` locations hold stock) |
| `mrp.bom.csv` | `id, product_tmpl_id/id, product_qty, product_uom_id/id, bom_line_ids/product_id/id, bom_line_ids/product_qty, bom_line_ids/product_uom_id/id` | `product_id/id, code, type, operation_ids/name, operation_ids/workcenter_id/id, operation_ids/workcenter_id/name` (or `operation_ids/workcenter_id`), `operation_ids/time_cycle_manual` |
| `stock.quant.csv` | `product_id/id, location_id/id, quantity` | `lot_id/name, product_uom_id/id, inventory_date` |
| `sale.order.csv` | `id, name, partner_id/id, state, order_line/product_id/id, order_line/product_uom_qty, order_line/price_unit` | `commitment_date, validity_date, client_order_ref, order_line/qty_delivered, order_line/product_uom/id` |
| `purchase.order.csv` | `id, name, partner_id/id, state, order_line/product_id/id, order_line/product_qty, order_line/price_unit` | `date_planned, partner_ref, order_line/qty_received, order_line/product_uom/id` |

## What happens

1. **Preview (dry run).** Larder parses every file strictly, maps rows and shows counts, every rejected row with its file, line, External ID and reason, the rows skipped on purpose (services, archived records, non-internal locations, closed orders, fully delivered orders) and the columns it did not read. Nothing else is written.
2. **Commit.** A manager commits the exact preview, confirming that the rejected rows stay out. Larder re-maps the same files; if records changed since the preview it asks for a fresh preview. The batch is published through Base's import kit, which journals the job and keeps every original file with its digest. Every created record carries its Odoo External ID.
3. **Undo.** Before live use a manager can undo the whole batch. Once orders, stock movements, reservations or documents depend on it, undo is refused with the list of dependencies; correct with reversals and counts instead.

Rejected on purpose: a unit name used twice in one category with different sizes, conversions that are not exact at six decimal places, repeated External IDs, products without an internal reference, duplicate SKUs or contact names, references to rejected or unknown rows (and everything that depends on them), negative or malformed quantities, open orders without a promise or planned date, and anything already moved in by an earlier batch.

A routing step's work center moves in under its Odoo name when the export carries it (`operation_ids/workcenter_id/name`, or `operation_ids/workcenter_id` as a plain export writes it). With only the External ID, Larder reads a name from it (`__export__.mrp_workcenter_1_bench` becomes “Bench”; an ID ending in Odoo's generated hash becomes “Work center 1”); rename it in the BOM's next revision if needed.

Opening stock comes from `stock.quant.csv` at the product's Odoo standard cost; the preview asks for the count date, who counted and the valuation basis, and the quant file is kept as the count's evidence. Open orders move in with their open quantities (ordered minus delivered or received) and prices per base unit; confirmed sales orders arrive confirmed but unreserved, and confirmed purchase orders arrive approved.

The files in `fixtures/odoo/` were written from Odoo's published import/export guide, not exported from a live database. Acceptance against a real owner's export is still open.

## Valuation, rehearsal and cutover (MOVE-007)

Every preview with a `stock.quant.csv` shows two stock-value totals and their exact USD difference. The **source total** values every on-hand row at an internal location at the product's Odoo `standard_price`; the **Larder total** is what the proposed opening would post. Rows that did not move across (rejected products, unreadable quantities) or that round differently are listed as exceptions with a **review count**; locations that hold no company stock are listed as excluded. The preview says **Matched to the cent** only when the difference is zero.

A source that is not in USD names its currency code and the rate to USD with the date and where it came from. Larder converts item costs, sale prices and order prices at that rate and keeps the original amount, the currency and the rate on each moved-in record.

**Cutover** (More → Cutover): plan one cutover from your move-ins; rehearse it twice (each rehearsal maps the staged files again and writes nothing live; the last two must be identical, and the committed move-in must be what was rehearsed); commit; then compare a day's source totals with Larder's: stock units and value as of the day, and on the day itself reservations, active BOMs, open work, WIP value, capacity minutes and open sales and purchase order counts and values. A nonzero valuation difference blocks the cutover until an owner, manager or accounts person accepts that exact difference with a reason, or the source is corrected and previewed again; a day metric that differs must be accepted by name. The owner approves the exact opening total and one cutover time, and routes each channel (sales orders with their reservations, shipments and returns; purchase orders and receipts; the stock ledger; the accounting handoff) to Larder or to the source system. From the cutover time Larder refuses any command that would write a channel routed to the source. Undo stays refused once a shipment or other work depends on the move-in.

## Source history (MOVE-008)

In More → Move in from Odoo, **Import source history** accepts a source-history
JSON file and up to five original evidence files (each at most 1 MiB). A manager
or agent previews it; the owner or manager commits the exact preview version.
Preview retains the original files and proposed records; only commit publishes
searchable history. Neither step posts stock, creates live jobs/shipments/bills,
sends anything, nor interprets source text as instructions. Original files are
kept byte-for-byte, with SHA-256 digests, including source fields not mapped for
search. This is a documented interchange format; it does not claim a vendor
export adapter or provider verification.

```json
{
  "format": "larder-source-history-v1",
  "source": "Workshop export, December 2025",
  "records": [{
    "kind": "closed-job",
    "originalId": "mrp.production/712",
    "reference": "JOB-712",
    "occurredAt": "2025-12-01T17:30:00-05:00",
    "currency": "USD",
    "sourceStatus": "closed",
    "summary": "Three walnut boards completed",
    "references": ["LOT-WAL-62", "SHIP-241"],
    "quantity": "3",
    "unit": "each",
    "amount": "150.75",
    "attachments": ["job-closed.pdf"]
  }]
}
```

Kinds are `closed-job`, `shipment`, `bill`, `quality`, `lot`; up to 200 records
per file. Source, kind and original ID form the duplicate key. Original ID,
reference, original timestamp with explicit UTC offset or Z, original currency,
source status and summary are required. Missing currency/time-zone information
must be resolved from the source, never inferred from USD or this installation.
Currency is retained as its original three-uppercase-letter declaration, without
conversion or cross-currency aggregation. Optional quantity/amount are signed
exact decimal strings with up to six decimal places and ten whole digits;
quantity requires its original unit. References and filenames are searchable
through the top bar, the source-history screen and `/api/larder/history?q=...`.
The original file also retains any source-only fields and formatting. Historical
amounts and quantities never enter live stock valuations or planning totals.

### Portable business export

`GET /api/larder/archive` downloads `larder-archive-v1` JSON. Its `records` map
contains every implemented Larder collection, including history, settings/policies,
links, approvals, agent proposals/decisions and import outcomes. `movements` and
`reservations` use six-place **scaled integer strings**, while decimal values in
records retain their declared decimal-string representation. `commands` retains
recorded command outcomes and digests; `people` contains original actor ID/name
labels. `attachments` contains original bytes as base64, metadata and SHA-256.
`reconciliation` contains exact stock positions. `checksum` covers the canonical
JSON content excluding `exportedAt`, `checksum` and `ledger`.

`GET /api/larder/archive.csv` is the lossless RFC 4180 tabular companion, also
available from Business archive. Columns are `section,index,json`. A section
`records.<collection>` denotes that collection; every array first has an empty
index row with JSON `[]`, followed by numbered rows in original order. Other
empty-index rows contain scalar metadata. Parse the JSON cells to recover types,
nested links, decimal strings and base64 files. Empty collections are included.
The CSV contains the same archive content; use JSON for the restore screen.
Individual original files also download from `/api/larder/attachments/<id>`.

The business archive deliberately selects domain data and actor labels: it never
exports installation environment bindings, provider credentials, authentication
sessions, sign-in tokens or reusable connection configuration. Original evidence
files remain exactly as supplied. Restore writes records and recorded outcomes,
not commands to execute; it never reconnects a provider or repeats a remote action.
Only an empty installation accepts restore, in one authority- and emptiness-guarded
transaction, with file-digest and stock reconciliation checks. Original role
records whose people do not exist in the destination are retained in
`unmappedRoles` as inert historical evidence; they grant no authority. Original
actor names remain available in subsequent exports. Committed Odoo imports become
`restored` (undo requires the original installation's import journal).

Future record kinds, business settings, provider outcomes and import doors inherit
this export/restore obligation before shipping; see the receiver clauses listed
in MOVE-008. This does not assert implementation of those future capabilities.

CAP-007 schedule grants and automatic applications are included in JSON and CSV. Every restored grant is inactive (`draft`), with its old approval retained in history; live authorized people must approve it again before any new delegated booking. Restore itself never executes an event or duplicates a booking.

Costing policies, charge evidence, job-to-order allocations, exact output valuations and report schedules/snapshots inherit the complete JSON/CSV archive. Physical movements keep their original rates; valuation records carry correcting financial rates and their source IDs. Restored report schedules are paused, without consent or background authority. Old jobs without a release cost policy or historical rates stay unknown, and legacy unlotted output cannot receive a guessed valuation.

Cited variance snapshots, model outcomes and usage, exact owner consent and
improvement comparisons are included in the business archive. Unsent model
consent is revoked on restore; completed results remain inert history. Provider
credentials are never exported. Computed recovery comparisons retain every
option, its source identities, the selected option and exact approved bookings;
restore never sends a model request or repeats a planning event.

US business profiles round-trip in the business archive. New archives include
`currencyDeclarations` version 1: each record ID has a functional currency in
its collection, while source-history records retain their original currency.
Nested values with an explicit original currency retain that declaration; other
monetary values inherit their record declaration. Movement costs are declared USD.
Restore refuses a declaration conflicting with its record before any write.
Older USD archives without this additional map retain their existing USD
functional envelope; new exports emit the explicit per-record declarations.
A non-USD functional archive still requires an explicit recorded-rate migration;
no such archive migration is implemented and Settings cannot substitute for it.


Legacy AUD business archives require an explicit versioned conversion before
USD restore. The owner prepares it through the migration route documented in
API.md, reviews the recorded rate and each amount declaration and reconciles
the reported source stock value, converted stock value and rounding difference.
Preparation changes no source installation. Original AUD amounts and currencies,
recorded rate metadata, command outcomes and original files remain evidence;
converted native amounts declare USD. The original commands are inert after
restore. Re-export and compare the receipt, quantities, dates, currencies,
monetary totals and file digests before routing business traffic. Current record
shapes without a built-in legacy amount definition require explicit field
classifications; an omitted or ambiguous classification blocks preparation.

## Moving in from Katana

Use the unchanged JSON response bodies from [Katana REST API v1](https://developer.katanamrp.com/reference/api-introduction). This adapter uses saved files and makes no calls to Katana. Export read-only with all pages and the filters appropriate to your cutover. Check the [pagination headers](https://developer.katanamrp.com/reference/api-pagination) at capture time. A response body alone cannot prove the last page was fetched. Include archived product/material records and, for endpoints that expose them, soft-deleted rows using [Katana's filtering rules](https://developer.katanamrp.com/reference/api-filtering). Name files after their endpoints, for example `customers.json` followed by `customers.page-2.json`. Keep each page as `{"data":[...]}`; the shop-floor `operators` endpoint can also return an array. Larder accepts up to 64 files and 512 KiB total in one move-in.

| Capture | Destination and behavior |
| --- | --- |
| `products`, `materials`, `variants` | Native items by variant ID, with parent identity, SKU, name, stock unit, purchase conversion, configuration selections, list price, category, notes and archived status. Variants can be embedded or in their own files. Each parent counts as carried when at least one variant has a native item. |
| `customers`, `suppliers`, `locations` | Native business contacts and locations. Contact name, email, phone and comment are accessible in Items, contacts and locations. Soft-deleted entries and conflicting names or IDs have individual exceptions. |
| `bom_rows`, `product_operation_rows` | Recipe rows and exact sequential, uncosted setup/process operations form one current native BOM revision per variant. Each source row keeps a receipt link to that revision. |
| `inventory`, `batch_stocks` | Dated opening positions at the source's USD average cost, with batch codes and expiry days. The opening checks input quantity and stated value. Batch quantities must reconcile to the parent position. Positions already in Larder, positions with aggregate commitments, and mixes of usable and unusable stock need further evidence. |
| `sales_orders`, `sales_order_rows`, `sales_order_fulfillments` | Confirmed and partly delivered USD orders retain native open and shipped quantities. Delivered fulfillments on a carried order are source history with original timestamps and tracking references. Historical shipment quantities create no new dispatch or stock movement. |
| `purchase_orders`, `purchase_order_rows` | Regular USD orders in draft, open or partly received state, with portable quantities and prices normalized to stock UOM. A received source row contributes to the order's received quantity without creating a new receipt. |
| `users`, `operators` | The active `users` list supplies names and sign-in addresses. The owner selects a native role for each new identity or `keep` for an existing active email. The separate shop-floor operators list has no transferable sign-in address, so each supplied row is reported. |

Every capture has a receipt with input, carried and excluded counts per entity, including embedded variants and order lines. The receipt names every excluded row by source ID, file, array position and reason. A mapping note identifies fields that remain in the original bytes, including provider tracking URLs. Originals and their SHA-256 digests are retained in the import journal and business archive. Larder never fetches these links, executes descriptions, sends notifications, creates invite links or replays accounting or logistics actions during import.

Current limits include downloaded Katana CSV/XLSX, closed orders, tax and discount mapping, foreign-currency orders, serialized stock, detailed bin allocation, open picks, and manufacturing jobs with their pinned work, reservations and WIP. A passed preview covers the records shown in its receipt. The separate Cutover screen still covers Odoo valuation rehearsals.

### Agent command

Open **More → Move in** or send `import.katana.preview` through the [native command API](API.md) as an unscoped owner, manager or native agent. Supply `label`, `sourceCurrency: "USD"` (the Katana factory base currency), `files: [{name, content}]`, `opening: {countedOn, countedBy}` when carrying stock, and `roles: {"301":"keep","302":"sales"}` for explicit user access decisions. Capture roles are company decisions. The Katana user list does not contain a portable Larder role. Preview stages a review and changes no live records.

Review the counts, exclusions and source-only notes. Send `import.commit` with the preview's `importId`, `version`, `acceptRejected` row count and `acceptNotes` note count. Only the installation owner can commit a batch with the `users` endpoint. New people are active immediately using Larder's normal sign-in, with no re-invitation or re-confirmation step. Existing identities keep their existing authority. Take an installation checkpoint before importing people. A domain-only batch can use the normal dependency-checked undo. Reversing a batch that activated people requires the prior installation checkpoint.

A later order or stock capture that refers to a previously imported customer, supplier, location or item must also include its unchanged source row. For a variant, include the original product or material card. Katana IDs alone cannot identify a customer or item across factories. Orders with existing billing or invoicing, unresolved tax, fees, landed costs, missing unit conversions or inconsistent source totals stay out of live orders. The receipt identifies the affected order and lines. Orders requiring native spend or margin signatures also stay out. The committing manager needs the corresponding sales confirmation or purchasing approval authority.

The business archive preserves the historical receipt and domain records. Recovering active sign-ins requires an installation checkpoint. After a business archive restore, a repeated upload reports the source user IDs whose active accounts are missing.

Repeat preview with the same files and options to read the existing receipt. Repeating commit also returns the recorded result. Distinct captures report source IDs already carried instead of publishing a second copy. Download the receipt via `GET /api/larder/imports/<id>.json`. Saved files in `fixtures/katana/` are synthetic responses based on the public documentation.
