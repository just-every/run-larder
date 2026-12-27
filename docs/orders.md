# Take an order

Save a quote, confirm it, reserve its stock, and pick, pack and ship it, all from the order's own page.

## 1. Save a quote

On **Orders**, choose **New quote**. Enter the customer, the promise date, their reference if they gave one, and a line for each item with its quantity. Leave the unit price blank to use the item's list price. **Save quote** opens the new order, numbered `SO-0001`, `SO-0002` and so on.

A quote holds no stock. Nothing is short until the order is confirmed.

### Import Shopify or Amazon merchant-fulfilled orders

On **Orders**, open **Import channel orders**, choose the channel and an
existing customer, and upload a local JSON file. Prepare it from your order
records using the Larder format below. Use one customer per file and match
each line to an existing catalog SKU.

```json
{
  "currency": "USD",
  "orders": [{
    "sourceId": "1001",
    "reference": "#SHOP-1001",
    "promiseDate": "2027-01-15",
    "fulfillment": "merchant",
    "lines": [{ "sku": "CABINET-FOOT", "quantity": "4", "unitPrice": "12.00" }]
  }]
}
```

Use the source system's stable order ID, a real promised date and decimal
strings for base-unit quantities and USD prices. The import accepts up to 25
orders per file. Keep the original provider export for fields outside this
format, such as shipping addresses, discounts and taxes. The importer reports
unsupported fields and rejects the entire file so you can review what to map.
Use the same file again to look up orders already imported. If the terms
changed, open the existing order and prepare an amendment. Newly imported
orders retain their original channel terms in the business archive.

New orders reserve available stock immediately. When the company's margin
policy requires approval, the imported order stays a quote until confirmed.
Use **Sales channel** to see Shopify, Amazon merchant-fulfilled or wholesale
orders in the same list. Each row shows the customer or channel reference,
promise date, material and production readiness, and remaining quantities by
SKU. Tracking entered at dispatch is stored in Larder.

## 2. Confirm and reserve

On the order, **Confirm order and reserve stock** confirms it and reserves whatever free stock covers it. Reserving only ever takes stock that is free: two orders can never claim the same boards, even when two people press the button at the same moment.

Open the order and select a line. **Short** counts units still to ship that have no reservation. **Selected line availability** shows the line's progress, then totals for that item across the workshop.

| Line | What it counts |
| --- | --- |
| On hand | Everything in stock for this item that is not in quarantine |
| Reserved for this order | Held for this order already |
| Reserved for others | Held for other confirmed orders and released work |
| In quarantine | Received but waiting for a quality decision (shown only when there is some) |
| Free now | On hand less reserved, expired and retest-blocked stock |
| Unreserved demand | Outstanding confirmed orders and released work still needing this item after reservations |
| Spare for new orders now | Free stock left after covering that demand, down to zero |
| Expected from purchase | Still to arrive on approved purchase orders |
| Expected from work orders | Remaining output from released work, with the expected completion or the date needed and the BOM revision |
| Projected balance | Free now plus expected supply less unreserved demand. A negative figure is a shortage. |

For example, eight units on hand, all reserved, leave zero free. Three more are owed. Five expected from a job would leave two spare **after** completion. Check the job's date, material readiness and eligible lots before offering a date. **In stock** under Materials can mean the components are ready while the finished goods still need making. **View materials** shows how much stock covers at the current rank. Rank does not move reservations.

When stock arrives or another order releases it, reopen the waiting order and choose **Reserve stock** again. If demand still exceeds supply, **Draft work order** (or **Draft purchase order** for a bought item) uses the item's overall shortage. See [Make and buy](make-and-buy.md).

## 3. Pick, pack and ship

**Continue to pick & pack** jumps to **Pick, pack and ship** on this order. The pick form starts with the units still to pick from each shelf. Picked and packed units are already included in **Reserved**. If six are reserved and three packed, the next pick starts at three.

1. **Pick** the quantities you are taking from each shelf. Reduce a quantity to pick part of it or clear it to leave that reservation for later.
2. **Mark packed** with the number of packages and the weight.
3. At dispatch, record **Ship** with the carrier and optional tracking number. Only the units in that parcel leave stock and its reservation.

The order shows **Part shipped** until every line has gone, then **Shipped**. Each shipment is a line for your accountant's invoice in the next [handoff batch](handoff.md).

For two or more orders with reservations in named site bins, **Orders → Wave picking** starts with the same unpicked quantities. Review the list, then confirm the sort to each order. A changed record requires a fresh review. Pack and ship each order's parcels separately.

## 4. Record invoices

In **Invoices** on the order, select **Invoice some…** and enter the quantities
to invoice in the units shown. The form shows what is available from posted
shipments. **Invoice all** records the remaining shipped quantities and any
outstanding corrections. For a reversed shipment, it records a credit for the
quantity and amount already invoiced. Recorded documents appear under **Local
invoice history**.

On **Sales orders**, check each order to include and select **Invoice all** to
record one invoice for each selected order. Use **Invoice status** to filter
the list and **SO sort** to sort by invoice status. **Partially invoiced** means
some of the order has been invoiced and the rest is still outstanding. These
invoices are local records.

## 5. Changes and returns

To reduce an order or cancel its remainder, use **Customer-approved order revisions** on the order.

1. Check **Pick, pack and ship** first. For a parcel that will no longer go out, **Undo pick** with a reason. This keeps the stock reserved for the order. A reduction cannot remove units still picked, packed or shipped.
2. Enter the agreed total including units already shipped. The delivery rows cover only the remaining units. To cancel everything outstanding on a line, enter the shipped quantity (zero if none) and clear its delivery rows.
3. Record the approval and reason, then **Preview order revision**. Check the commitments. Use **Apply customer-approved revision** to release any excess reservation. If records changed, prepare a fresh preview. Released work stays open for separate review.

Reopen the other order and check its reservation before picking. A release frees stock without assigning it to the next order.

Use **Changes and returns** for goods already recorded as shipped.

- **Receive a return** brings goods back, either straight to stock or into quarantine for inspection, with the reason.
- **Reverse shipment** is for a shipment recorded by mistake, when the parcel never left. Stock and the reservation come back and the original record stays. If goods from that shipment were already returned, reverse the return first.
