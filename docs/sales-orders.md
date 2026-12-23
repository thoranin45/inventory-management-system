# Sales orders

The status path is in [api-conventions.md](api-conventions.md), picking and packing in
[picking-packing.md](picking-packing.md), bigger units on a line in
[units-brands.md](units-brands.md).

## Stock left to sell

`GET /api/v1/sales-orders/availability?product_ids=5,6` answers how much of each product
can still go on an order: on hand less reserved, at `MAIN/DEFAULT`, without expired lots.
It is the same stock that confirming takes from, in the product's own unit. The order form
shows it per line and counts all lines of one product together.

It is a guide only. A draft reserves nothing, so the count can change until the order is
confirmed. Confirming checks again under the product locks, and a refusal names every
product that is short:

```
409 Not enough stock: WAT-600 Drinking water (needs 27, has 25 bottle); …
```

## Changing a draft

`PUT /api/v1/sales-orders/{id}` (admin) takes the same body as creating one and replaces the
customer, the lines, the ship-to and the details. Only a `DRAFT` can be rewritten: nothing is
reserved for it yet. The history keeps the number of lines and the total before and after
(`UPDATE_SALES_ORDER`).

## Order again

"Order again" (สั่งซ้ำ) opens the new-order form with the lines of an old order, whatever its
status, and saves an ordinary new order. The old prices stay; where today's list price is
different the form offers it. The customer's PO number and the promised date are not copied.
An address that was only the customer's own is taken fresh from the customer.

## Details

| Field | Who | When | Where it is seen |
| --- | --- | --- | --- |
| `customer_reference` (customer's PO number, 100) | admin | until cancelled | order, packing slip, invoice PDF |
| `promised_date` | admin | until cancelled | order, list, packing slip until shipped |
| `notes` (1000) | admin | until cancelled | order, picking and packing. **Never printed** |
| `carrier`, `tracking_number` (100 each) | admin, warehouse | from confirmed on, also after shipping | order, packing slip, `sales_order.shipped` webhook |

- `PUT /api/v1/sales-orders/{id}/details` sets the first three, `PUT …/{id}/delivery` the
  last two. A field left out is emptied.
- An invoice shows the order's PO number while it is a draft and keeps its own copy once it
  is issued.
- The history shows the old and new value (`UPDATE_ORDER_DETAILS`, `UPDATE_DELIVERY`), except
  for notes, where it only says that they changed.
- The list search also finds an order by its PO number and its tracking number.

The migration is `y01a00000001`; it only adds columns. Its downgrade stops if any of them
holds something.
