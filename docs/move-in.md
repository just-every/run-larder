# Move into Larder

Preview your local exports, review rejected rows and stock values, and commit the approved batch.

## Katana CSV files

In **Settings → Move in**, select **Katana** under **Source system**. Export products and materials with their item-card units, recipes from Items, batches from Stock, and open sales orders from Sell. Save any Excel exports as UTF-8 CSV. Use the filenames and column headings below, renaming or adding columns where necessary. One upload can include any subset of these files. Include item cards for SKUs that have yet to move in.

| File | Required columns | Optional columns |
| --- | --- | --- |
| `products.csv` | `Variant code / SKU`, `Name`, `Unit of measure` | `Type` (Make or Buy), `Archived` (Yes or No), `Sales price`, `Standard cost` |
| `materials.csv` | `Variant code / SKU`, `Name`, `Unit of measure` | `Archived` (Yes or No), `Standard cost` |
| `recipes.csv` | `Product variant code / SKU`, `Ingredient variant code / SKU`, `Quantity` per finished unit | `Notes` |
| `batches.csv` | `Variant code / SKU`, `Location`, `Batch number`, `Quantity`, `Unit cost`, `Stock value` | `Expiration date` |
| `sales-orders.csv` | `Order number`, `Customer`, `Delivery date`, `Status`, `Variant code / SKU`, `Quantity`, `Unit price` | `Delivered quantity` (required on every line of a partially delivered or partially shipped order) |

In the batch file, include one row per SKU, location and batch number. Supply the unit cost and extended stock value from the same dated source valuation. Enter dates as YYYY-MM-DD and supply a recorded USD exchange rate for another currency. For open orders, include one row per order line and use Open, Not delivered, Not shipped, Partially delivered or Partially shipped. Use a consistent customer name, delivery date and status across the order's lines.

Fill in the count date, counted by and valuation basis when uploading batches. **Preview move-in** shows the source total, proposed opening total and difference, along with rejected rows and unread columns. If a recipe or order contains a rejected line, the remaining lines appear under skipped rows. Fully delivered lines are also listed there. The order keeps its Katana status for reference and enters Larder confirmed and unreserved. An owner or manager with company-wide access can commit the reviewed batch. Reserve the remaining quantities before picking, packing and shipping a migrated order. Repeat imports skip records already brought in. If the original item-card SKU or unit differs from the one in Larder, correct it before moving in dependent rows. Use the stock count workflow if you need to change a previously imported balance.

This workflow covers the CSV tables above. XLSX and API captures, open purchase and manufacturing orders, source reservations, archived items and historical attachments need separate handling.

## Odoo CSV files

## 1. Export from Odoo

In Odoo, export each model as CSV with **I want to update data (import-compatible export)** ticked, and name each file after its model:

| File | What it brings |
| --- | --- |
| `res.partner.csv` | Customers and suppliers |
| `uom.uom.csv` | Units of measure and their sizes |
| `product.product.csv` | Items with SKU, unit, variant, cost and list price. Include Product Category → Name (`categ_id/name`) for a searchable, exportable catalog category. |
| `stock.location.csv` | Internal locations |
| `mrp.bom.csv` | Bills of materials and routing steps |
| `stock.quant.csv` | Opening stock on hand, by location and lot |
| `sale.order.csv` | Open sales orders |
| `purchase.order.csv` | Open purchase orders |

## 2. Preview

In **Settings → Move in**, choose **Odoo**, give the move-in a label, and select the files. When `stock.quant.csv` is included, enter the count date, who counted and the valuation basis. **Preview move-in** shows the counts and rejected rows, with their file, line, External ID and reason. Live records stay untouched.

Rows are rejected on purpose when they would make the records wrong: a unit defined twice with different sizes, a conversion that is not exact, a repeated External ID, a product without an internal reference, a duplicate SKU, a malformed quantity, an open order without a promise date, a row that depends on a rejected one, or anything an earlier move-in already brought.

## 3. Commit

A manager presses **Commit, leaving N rejected rows out** (N is the number of rejected rows), confirming those rows stay out. If anything changed since the preview, Larder asks for a fresh preview. Every record keeps its Odoo External ID, and the original files are kept with the batch.

Confirmed sales orders arrive confirmed but unreserved, so reserve them when you are ready. Confirmed purchase orders arrive approved.

## 4. Undo before you go live

**Undo move-in** removes everything the batch created. It is refused once live work depends on the batch: a reservation, a later stock movement, a changed record, or a handoff batch that already gave the moved-in stock to your accountant. Then correct with reversals and counts instead; see [Stock and counts](stock.md).

## Try it beside what you have

Move in a copy of your Odoo export on your own computer and run this week's orders through both. Nothing in Larder writes back to Odoo.

## Move in an MRPeasy catalogue

In MRPeasy, clear filters in **Stock → Items** and click **CSV**. Include **Part No.** and **Part description**. In Larder, open **Settings → Move in → Preview an MRPeasy Items export**. Upload the English UTF-8 CSV and confirm the fallback unit and item type for rows that omit them. Review each rejected or skipped row, then commit the catalogue. Existing items stay as they are. Stock balances and other unread columns stay in the retained CSV. [MRPeasy export instructions](https://www.mrpeasy.com/usage-tips/)

## Move in your Katana catalogue

In Katana, open **Stock → Inventory → Export → Inventory list (.csv)**. In Larder, open **Settings → Move in → Preview a Katana export**, upload the CSV and choose Buy or Make for the file's items. For a mixed export, keep the original and split a copy into two CSVs with the same header, one for each kind. Preserve SKUs as text so leading zeros survive. Enter a default unit only for rows that share it and have no unit in the CSV. For a historical export, enter the date selected in Katana. Review the results and commit the batch as an owner or manager.

Expand the mapped catalogue items to review each SKU, name, unit, category and item kind. Re-uploading a SKU you already moved in skips it. The preview lists columns kept only in the original CSV, including stock quantities, values, average cost and default supplier. An unscoped owner or manager can download the original from the batch to prepare opening counts. [Katana's Inventory list export guide](https://support.katanamrp.com/en/articles/5966096-viewing-and-exporting-historical-stock)

## Move in from Fishbowl Manufacturing

In the Fishbowl Advanced client, choose **File → Export → Part** and save as CSV. In **Settings → Move in → Preview a Fishbowl Part export**, upload the UTF-8 CSV and enter your Fishbowl version if you know it. Review the proposed items, rejected and skipped rows, and columns kept only in the original. Items default to **Buy**. Choose **Make** before previewing if the file lists parts you manufacture. The business archive keeps the original CSV. [Fishbowl export instructions](https://help.fishbowlinventory.com/advanced/s/article/Imports-and-Exports)

## Keep closed source history

On this same screen, **Import source history** previews a JSON interchange file
plus original evidence attachments; the owner or a manager then commits it.
Supported history kinds are closed jobs, shipments, bills, quality records and
lots. Each needs its original ID/reference, timestamp with time-zone offset,
currency, source status and summary. Quantity, amount, linked references and
original filenames remain searchable. The exact schema and portable CSV/JSON
export format are documented in the repository's [MOVE-IN.md](https://github.com/just-every/run-larder/blob/main/MOVE-IN.md#source-history-move-008).

Search original lot/job references or filenames in **Search source history** or
the top bar. Records are labeled **Source history** and retain their original
files with digests. They never post stock, create live shipments, or send anything.
From **More → Business archive**, download JSON for restore or its lossless CSV
companion. Restore into an empty installation preserves history/files without
reconnecting providers or replaying their actions.
