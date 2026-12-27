# Stock and counts

Record opening stock, move it between shelves, count it, and correct mistakes without losing the original record.

## How Larder counts stock

On-hand stock is the sum of recorded movements including receipts, shipments, issues, output, transfers, counts and corrections. Nothing is typed over. Stock is kept by item, location, lot and status (available or quarantine), and the database refuses any movement that would take a shelf below zero or leave reserved stock larger than what is there.

Start with **By item** when taking a new order.

- **Free now** is on hand less expired or retest-blocked stock and reservations. Quarantine is listed separately. Picking and packing keep units on hand and reserved until shipment. If a lot expires while reserved, a negative balance shows how much usable stock is missing.
- **Spare now** is the free quantity left after allowing for **Unreserved demand** from confirmed orders and released work. If demand exceeds free stock, nothing is spare.
- **Projected balance** adds expected purchases and production to free stock and subtracts unreserved demand. A positive balance can depend on work finishing later. Check the dates on the [order](orders.md), any safety stock target and the lot's eligibility before committing.

**By location** shows physical quantities by shelf and lot. A lot marked **Available** may already be reserved. To check a handover, reopen the order and compare what is left to pick, picked and packed with its reservation. Only shipping takes stock off the shelf.

## Opening stock

Record each location's opening count once, before other movements there: the date it was counted, who counted it, how it was valued (supplier invoices, last purchase price, standard cost or your own estimate) and the count sheet or photo. Each line is an item, its quantity, unit cost and lot if it has one. Later differences are counts, not new opening stock.

## Transfers and counts

**Transfer** moves free stock between locations with a reason. Reserved stock cannot be moved.

**Record count** compares a counted quantity with the records. If they differ, the count waits on **Today** for a manager to **Approve adjustment** or **Ask for a recount**; stock changes only when it is approved. The owner holds every authority and may approve their own count, so a one-person workshop can keep its stock right.

## Quality decisions

Stock received or returned into quarantine cannot be promised or picked. Under **Quality decisions**, **Release to stock** or **Reject (return or scrap)** each quantity with a reason.

## Lot dates, expiry and FEFO

When you receive, count or make a named lot you can record its manufacture, expiry and retest dates, the supplier's shelf life and storage conditions. Dates are UTC days, and a lot is usable through its expiry and retest dates. Give a customer a minimum shelf life on arrival under **Customers and suppliers**; picks for that customer take only lots with enough shelf life left on the promised ship day, earliest expiry first. **Lot dates and expiry** on Stock shows each dated lot, and Today lists lots expiring within 30 days and lots already expired or due for retest. Expired and retest-due stock stays on hand but cannot be reserved, picked, issued or transferred until an owner or manager records a documented disposition: extend it after a passed retest, or scrap it.

## Lot labels and job travelers

On **Stock**, select a lot under **Lot labels** and choose **Download Zebra label**. Send the ZPL file to a Zebra printer set up for 4 × 2 inch labels at 203 dpi. Scan its QR code when issuing, picking or transferring that lot.

On a released work order, choose **Download PDF traveler** under **Job traveler**. The Letter-size PDF shows the pinned operations and has space for paper sign-off. Open the work order for its pinned instructions and drawings.

Enter a reason for each reprint. Managers and owners can look up who requested each copy and why under **Audit trail**. Downloading or scanning a document leaves stock unchanged.

Printing and scanning these codes require access to every location in the lot or job's history.

## Correcting a mistake

**Correct a recorded movement** reverses a receipt, transfer, opening count, count adjustment or return by posting its exact opposite, pointing back to the original. The original stays in the record. If later work already uses that stock (it was shipped, issued or reserved), the reversal is refused: reverse the later work first, newest first.

Other lots on the same shelf cannot replace units already picked or packed from a particular lot. If a transfer needs correcting before dispatch, put the affected units back and record **Undo pick** on the order first. The reservation stays on that shelf. Check that enough stock will remain to cover it.
