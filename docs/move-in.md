# Move in

Preview your Odoo export, see every rejected row, commit what is right, and undo before you go live.

## 1. Export from Odoo

In Odoo, export each model as CSV with **I want to update data (import-compatible export)** ticked, and name each file after its model:

| File | What it brings |
| --- | --- |
| `res.partner.csv` | Customers and suppliers |
| `uom.uom.csv` | Units of measure and their sizes |
| `product.product.csv` | Items, with SKU, unit, variant, cost and list price |
| `stock.location.csv` | Internal locations |
| `mrp.bom.csv` | Bills of materials and routing steps |
| `stock.quant.csv` | Opening stock on hand, by location and lot |
| `sale.order.csv` | Open sales orders |
| `purchase.order.csv` | Open purchase orders |

## 2. Preview

On **Settings → Move in**, give the move-in a label, choose the files and, when `stock.quant.csv` is included, the count date, who counted and the valuation basis. **Preview move-in** changes nothing: it shows how many contacts, items, locations, bills of materials, opening lines and orders would come in, and every row it rejected, with its file, line, External ID and reason.

Rows are rejected on purpose when they would make the records wrong: a unit defined twice with different sizes, a conversion that is not exact, a repeated External ID, a product without an internal reference, a duplicate SKU, a malformed quantity, an open order without a promise date, a row that depends on a rejected one, or anything an earlier move-in already brought.

## 3. Commit

A manager presses **Commit, leaving N rejected rows out** (N is the number of rejected rows), confirming those rows stay out. If anything changed since the preview, Larder asks for a fresh preview. Every record keeps its Odoo External ID, and the original files are kept with the batch.

Confirmed sales orders arrive confirmed but unreserved, so reserve them when you are ready. Confirmed purchase orders arrive approved.

## 4. Undo before you go live

**Undo move-in** removes everything the batch created. It is refused once live work depends on the batch: a reservation, a later stock movement, a changed record, or a handoff batch that already gave the moved-in stock to your accountant. Then correct with reversals and counts instead; see [Stock and counts](stock.md).

## Katana CSV

In **Settings → Move in**, choose **Katana**. Save the relevant Katana tables as UTF-8 CSV and use the names and column headings below. Combine product and material variants in the items table. The synthetic examples are in `fixtures/katana/` in the Larder source.

| File | Required columns | Optional columns |
| --- | --- | --- |
| `items.csv` | Variant ID, SKU, Name, Unit of measure, Type, Average cost | Sales price, Archived |
| `recipes.csv` | Recipe ID, Product variant ID, Ingredient variant ID, Quantity | |
| `stock.csv` | Stock ID, Variant ID, Location ID, Location, Batch number, In stock, Unit cost | |
| `sales-orders.csv` | Order ID, Order number, Customer ID, Customer, Delivery deadline, Status, Variant ID, Quantity, Delivered quantity, Price per unit | Customer reference |

Use the same stable source IDs wherever rows refer to each other. A batch can refer to variants from an earlier Katana move-in. Use `Make` or `Buy` for Type and `true` or `false` for Archived. Repeat the recipe or order ID on every line of the same recipe or order. Recipes use the ingredient's item-card unit and quantity per one finished unit. Stock quantities and order prices use each variant's item-card unit. For stock rows, use a distinct stable Stock ID for each variant/location/batch and enter the source unit cost for that row.

Use YYYY-MM-DD delivery deadlines and decimals with up to six significant fractional places. Use `Open`, `Not shipped`, `Partially shipped` or `Partially delivered` for open orders, with `0` delivered for untouched lines. Archived variants, delivered or cancelled orders, and zero on-hand rows appear under skipped rows. Open sales orders arrive confirmed with only their remaining quantities, ready for reservation in Larder.

For stock, supply the count date, counter and valuation basis. Review rejected rows, unread columns and the stock-value difference before committing. The preview leaves business records and stock untouched. Commit posts accepted balances as opening movements and retains the source files and digests. Repeating the same files creates no duplicate items, recipes, stock or orders.

This adapter covers the four CSV tables above. XLSX, provider API access, open purchase or manufacturing orders, and existing source reservations require separate migration work.

## Try it beside what you have

Move in a copy of your Odoo export on your own computer and run this week's orders through both. Nothing in Larder writes back to Odoo.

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
