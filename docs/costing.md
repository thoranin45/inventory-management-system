# Cost of goods sold and gross profit (F4a)

Owner decisions: the business is not VAT-registered, so the PO price (with any
supplier VAT) is the full unit cost. Finance screens are Admin only.

## Where a unit cost comes from

| Stock | Cost | Set when |
|---|---|---|
| Batch-tracked lot received on a PO | `product_batches.unit_cost` = PO line price | PO receipt (a lot is received exactly once) |
| Product without batches | `products.average_cost`, moving weighted average of PO prices | every PO receipt, under the product row lock |
| Anything else (lot made by hand, stock-in, adjustment) | `products.standard_cost` when above 0 | at shipment |
| None of the above | UNKNOWN | reported as missing, never as 0 |

Moving average: `(on hand before x old average + received x price) / (on hand before + received)`,
4 decimal places, half up. If there was no stock on hand, or no average yet (and no
standard cost), the new average is the PO price.

## Freezing the cost

When a sales order ships, every allocation stores `unit_cost` and `cost_source`
(`PO`, `AVERAGE`, `STANDARD`, `UNKNOWN`). Later price changes never change past
profit. A check constraint keeps the pair consistent.

## Gross profit (invoice basis)

- Invoices: `ISSUED`, `issue_date` in the range, with all their `ISSUED` adjustment notes.
- Revenue of a line: line total minus its adjustments, without VAT
  (`vat_base / net` of the document; 1 when not VAT-registered).
- COGS of a line: frozen cost of the quantity shipped for that order line and not
  returned. Returns take quantity from the allocations in id order, exactly like the
  sales-return service restores stock.
- A returned item without an adjustment note keeps its revenue (the customer still
  owes it) but loses its cost.
- Quantity without a known cost is reported per row (`cost_missing_quantity`).
- Delivery and service lines count as revenue with no cost: what you pay the carrier or
  a contractor is an expense, not cost of goods. They add no quantity and are never
  "missing cost". Grouped by product they form two rows with the keys `SHIPPING` and
  `SERVICE` and no `label`.

API (Admin): `GET /api/v1/invoices/gross-profit?date_from&date_to&group_by=month|customer|product|invoice`
and `/gross-profit/export` (xlsx, `lang=en|th`). The invoice detail also carries
`cost_summary` and per-line `cost_total` / `cost_missing_quantity`.

## Migration f04a00000001

Additive (three nullable columns + two checks). The upgrade back-fills lot costs and
non-batch averages from existing PO receipts, then freezes the cost of every
allocation of an already shipped order. The downgrade drops the columns (frozen
snapshots are lost; upgrading again re-runs the back-fill).

Not covered yet: landed cost (freight), cost layers inside one lot, inventory
valuation by date.
