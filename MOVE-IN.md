# Moving into Larder

## Katana Inventory list

In Katana, open **Stock → Inventory → Export → Inventory list (.csv)**. In Larder, open **Settings → Move in**, choose **Preview a Katana export**, and upload the CSV. Choose the item kind for this file (Buy for purchased goods and materials, Make for manufactured items). For a mixed export, keep the original and split a copy into two CSVs with the same header, one for each kind. Preserve SKUs as text so leading zeros survive. Use a default unit only when the rows without a unit all use that unit. If you selected a historical date in Katana, enter it as the inventory date.

Larder maps **Variant code / SKU**, **Name**, **Units of measure** and **Category** to catalogue items. Expand the mapped items in the preview to check their names, units and Buy or Make setting. The preview also lists rejected rows, skipped duplicates and columns kept only in the original CSV, such as default supplier, average cost, inventory quantity and value. An unscoped owner or manager can download that original from the batch, commit the preview and undo the batch before other work uses it. Re-uploading an imported SKU leaves the existing item unchanged.

Use Larder's counted-opening workflow for physical stock and valuation. This catalogue import leaves stock, lots, recipes and orders in Katana.

[Katana's Inventory list export guide](https://support.katanamrp.com/en/articles/5966096-viewing-and-exporting-historical-stock)

## Katana stock, recipes and open orders

In **Settings → Move in**, choose **Katana** as the source. Upload local CSVs using the filenames and columns in the [move-in guide](docs/move-in.md#katana-csv-files). The files in `fixtures/katana/` are synthetic examples of the supported schema.

Katana recipes use the ingredient unit from its item card. Batches retain their lot code, location, optional expiry and supplied USD value or original currency. Open sales orders group their lines by order number and arrive confirmed and unreserved, with only their undelivered quantities. Missing dependencies and unread columns appear in the review. The stock report compares the source's supplied value with the opening ledger value before approval, including the value of rejected stock when readable. The import kit retains the original local files and their digests.

Use the shared rehearsal and cutover workflow below to compare results before putting live orders through Larder.

## Odoo import-compatible CSV

Larder's first move-in kit reads Odoo 17/18 CSV exports made with **“I want to update data (import-compatible export)”** ticked: technical field names, the External ID in the `id` column, relations as `field/id`, and one2many lines (order lines, BOM lines, operations) on continuation rows whose parent cells are blank. Name each file after its model. Columns other than those below are listed as “not read”.

| File | Required columns | Also read |
| --- | --- | --- |
| `res.partner.csv` | `id, name` | `customer_rank, supplier_rank, email, vat` |
| `uom.uom.csv` | `id, name, category_id/id, uom_type` | `factor` (smaller units), `factor_inv` (bigger units), `active` |
| `product.product.csv` | `id, default_code, name, uom_id/id` | `type, product_tmpl_id/id, product_template_attribute_value_ids` (“Attribute: Value, …”), `route_ids/id` (manufacture route marks the item as made), `categ_id/name` (Product Category → Name, up to 200 characters), `standard_price, list_price, active` |
| `stock.location.csv` | `id, complete_name, usage` | — |
| `mrp.bom.csv` | `id, product_tmpl_id/id, product_qty, product_uom_id/id, bom_line_ids/product_id/id, bom_line_ids/product_qty, bom_line_ids/product_uom_id/id` | `product_id/id, type, operation_ids/name, operation_ids/workcenter_id/id, operation_ids/workcenter_id/name` (or `operation_ids/workcenter_id`), `operation_ids/time_cycle_manual` |
| `stock.quant.csv` | `product_id/id, location_id/id, quantity` | `id` (for row messages), `lot_id/name, product_uom_id/id` |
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

## Move in an MRPeasy catalogue

In MRPeasy, clear the filters in **Stock → Items** and click **CSV**. Export the English column labels **Part No.** and **Part description**. Include the unit, procurement flag, inventory flag and product group when available. In Larder, open **Settings → Move in → Preview an MRPeasy Items export**, upload the UTF-8 CSV and choose the fallback base unit and item type for blank or omitted values (initially **each** and **Buy**). Split mixed units or procurement types into separate exports if you need different fallbacks.

If Larder reports that the staged batch is too large, use MRPeasy filters to export smaller, nonoverlapping groups and preview each CSV separately. Cutover labels these batches **Catalogue only** because they carry no stock valuation.

Review the new catalogue items, rejected rows, skipped rows and unread columns. The owner or a manager can commit the preview. Existing SKUs are skipped and repeated part numbers within the file are flagged. The business archive retains the original CSV, including stock balances, costs, dates and other unmapped columns. The importer accepts both regional CSV separators, comma and semicolon. The fixture in `fixtures/mrpeasy/` uses the documented English Items grid with invented workshop data and the `mm/dd/yy` date setting. [MRPeasy export instructions](https://www.mrpeasy.com/usage-tips/) · [MRPeasy Items grid](https://www.mrpeasy.com/wp-content/uploads/2024/06/MRPeasy-Features-Deck-2024.pdf#page=12) · [MRPeasy item fields](https://www.mrpeasy.com/resources/user-manual/stock/items/details/) · [MRPeasy regional settings](https://www.mrpeasy.com/resources/user-manual/settings/system/regional/)

## Valuation, rehearsal and cutover (MOVE-007)

Stock previews show two totals and their exact USD difference. The **source total** comes from Katana's supplied `Stock value` column or, for Odoo, from the internal on-hand rows at each product's `standard_price`. The **Larder total** is what the proposed opening would post. The preview lists rows that could not move, unreadable values and rows with a different value, along with a **review count**. The preview says **Matched to the cent** only when the difference is zero.

A source that is not in USD names its currency code and the rate to USD with the date and where it came from. Larder converts item costs, sale prices and order prices at that rate and keeps the original amount, the currency and the rate on each moved-in record.

**Cutover** (Settings → Cutover): plan one cutover from your move-ins; rehearse it twice (each rehearsal maps the staged files again and writes nothing live; the last two must be identical, and the committed move-in must be what was rehearsed); commit; then compare a day's source totals with Larder's: stock units and value as of the day, and on the day itself reservations, active BOMs, open work, WIP value, capacity minutes and open sales and purchase order counts and values. A nonzero valuation difference blocks the cutover until an owner, manager or accounts person accepts that exact difference with a reason, or the source is corrected and previewed again; a day metric that differs must be accepted by name. The owner approves the exact opening total and one cutover time, and routes each channel (sales orders with their reservations, shipments and returns; purchase orders and receipts; the stock ledger; the accounting handoff) to Larder or to the source system. From the cutover time Larder refuses any command that would write a channel routed to the source. Undo stays refused once a shipment or other work depends on the move-in.

## Move in from Fishbowl Manufacturing

In the Fishbowl Advanced desktop client, choose **File → Export → Part**, select **CSV**, and save the file. Upload the UTF-8 CSV in Larder under **Settings → Move in → Preview a Fishbowl Part export**. Use the exported file directly to preserve leading zeros in part numbers. [Fishbowl export steps](https://help.fishbowlinventory.com/advanced/s/article/Imports-and-Exports) · [Part CSV columns](https://fishbowlhelp.com/files/csv/importPart.html)

Larder uses `PartNumber` as the SKU, `PartDescription` as the name, `UOM` as the base unit with Larder’s usual case normalization, and `UPC` as the barcode when present. `Tracks-Lot Number` and `Tracks-Serial Number` map to batch or serial tracking. If the corresponding flag is blank or absent, a recognized `PrimaryTracking` supplies the tracking mode. Rows with conflicting tracking settings, both modes enabled, or a custom tracking type enabled need review and stay out of the catalogue. Fill in the Fishbowl version when you know it. Procurement defaults to **Buy**. Choose **Make** before previewing a file of manufactured parts. A blank or absent `Active` value defaults to active. Larder skips inactive and non-inventory parts and existing SKUs.

The preview lists rejected rows by their starting line and names the columns kept in the original CSV only, including part details, PO item type, custom fields and tracking counters. Owners and managers can retrieve the original CSV and digest in **Settings → Business archive**. `fixtures/fishbowl/Part.csv` is a test fixture based on the published Part column reference.

Review the proposed items and have an owner or manager commit the batch. If the preview reports a batch size limit, split the CSV at record boundaries and copy the column headers into each smaller file. The same file can be uploaded again without creating duplicate parts. This export brings in catalogue items. Product records, inventory quantities and values, BOMs and orders require their own exports.

## Source history (MOVE-008)

In Settings → Move in, **Import source history** accepts a source-history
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
actor names remain available in subsequent exports. Committed move-ins become
`restored` (undo requires the original installation's import journal).

Future record kinds, business settings, provider outcomes and import doors inherit
this export/restore obligation before shipping; see the receiver clauses listed
in MOVE-008. This does not assert implementation of those future capabilities.

CAP-007 schedule grants and automatic applications are included in JSON and CSV. Every restored grant is inactive (`draft`), with its old approval retained in history; live authorized people must approve it again before any new delegated booking. Restore itself never executes an event or duplicates a booking.

Supplier reply reviews and their original files are included in JSON and CSV.
Restore retains the recorded planning version and adds `refreshRequired` to a
pending review. A buyer must refresh it before approving a date change.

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
