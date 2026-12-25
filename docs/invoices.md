# Invoices: goods, delivery and services

Admin only. An invoice has two kinds of lines.

| Line | `item_type` | Where it comes from | Stock | Income account (rule) |
|---|---|---|---|---|
| Goods | `PRODUCT` | The shipped sales order, never typed in | Left at shipment | `SALES` |
| Delivery charge | `SHIPPING` | Typed in on the draft | None | `DELIVERY_INCOME` |
| Service | `SERVICE` | Typed in on the draft | None | `SERVICE_INCOME` |

Goods can only be billed from their order. That keeps stock, returns, cost of
sales and gross profit tied to what was shipped.

## Making one

- **From a sales order:** `POST /api/v1/invoices` with `{"sales_order_id": 63}` and
  nothing else. Asking again returns the order's existing invoice. Add delivery or
  service lines by editing the draft.
- **Without a sales order:** the same path with `{"customer_id": 3, "charges": [...]}`,
  plus optional `credit_days` (default: the customer's terms) and `notes`. Every
  request makes a new draft. The customer of a draft can't be changed; delete it and
  make another.

A charge is `item_type`, `description`, `unit_price` above 0, and optional `quantity`
(default 1) and `discount_amount`. At most 50 on an invoice.

## Editing a draft

`PUT /api/v1/invoices/{id}`:

- `charges` sent: replaces every delivery and service line, and `items` may then name
  product lines only. `[]` removes them all, which is refused if nothing else is left.
- `charges` not sent: those lines stay as they are, so older clients keep working.

Delivery and service lines are numbered after the product lines.

## What follows from it

- VAT, issuing, voiding, receipts, billing notes, adjustment notes, email, LINE and
  PromptPay work the same for every kind of line.
- A return receipt only ever covers product lines. To take back a delivery or service
  charge, write an adjustment note by hand.
- An invoice of a counter sale can have discounts on its product lines, and money given back at
  the counter (`refunds`), which counts as not paid. See [counter-sales.md](counter-sales.md).
- `sales_order_id` is `null` on an invoice without an order, also in the
  `invoice.issued` and `invoice.voided` webhooks.

## Known limits

- Quotations and sales orders hold goods only; a delivery charge is added on the
  invoice draft.
- No deposit or advance-payment invoices.
- VAT counts at the issue date for every line. For services, VAT can fall due when
  the money is received; the accountant should confirm how the business handles it.
- The withholding tax helper on a receipt uses the whole amount before VAT. When an
  invoice mixes goods and services, type the amount the customer withheld.

## Migration t01a00000001

Adds `invoice_items.item_type` (existing lines become `PRODUCT`), allows an empty
`product_id` and `invoices.sales_order_id`, and adds the two posting rules with
accounts 4102 and 4104 when posting rules are already set up and those accounts can
be used; otherwise an admin chooses them on the accounting setup page. The downgrade
stops if any delivery or service line, or an invoice without a sales order, exists.
