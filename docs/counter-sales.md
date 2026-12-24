# Counter sales

The **Counter sale** page (ขายหน้าร้าน, `/counter`) sells to a customer who stands at the
counter: scan, take the money, hand over the receipt. Code: `app/services/counter_sale_service.py`,
`frontend/src/components/counter/`.

## What one sale does

`POST /api/v1/counter-sales` makes ordinary documents, all in **one transaction**:

1. a sales order (channel `STORE`), shipped in one step from `MAIN/DEFAULT`, FIFO / FEFO as usual;
2. an issued invoice;
3. a payment receipt for the full amount, cash or transfer;
4. the ledger entries of both, when the ledger is switched on.

If any part fails, nothing is sold. Voiding and returns work as for any other order.

| Field | Notes |
| --- | --- |
| `client_request_id` | The bill's own id. Sending the same bill again answers with the first sale (`200`, `repeated: true`), it never sells twice |
| `customer_id` | Left out: the standing customer "ลูกค้าทั่วไป" (`customers.is_walk_in`), made at the first sale |
| `items[]` | `product_id`, `quantity` in the **base unit**, and for a pack `unit_id` + `unit_factor` |
| `expected_total` | What the till shows. A different total on the server is a `409`: a price changed |
| `payment_method` | `CASH` or `TRANSFER` |
| `cash_received` | Always and only with `CASH`, at least the total |

The till never sends a price. The server takes the product's price as it is now.

## Prices include VAT here

At the counter a product priced 55 costs the customer 55, and the VAT is taken out of it
(3.60 at 7%). On a sales order typed in the office the same price follows the company profile,
which is before VAT unless it says otherwise. `sales_orders.prices_include_vat` keeps which
one an order used, so an invoice made again from it comes to the same amount.

## The cashier role

`CASHIER` can sign in, change the own password and use `/api/v1/counter-sales`. Everything else
answers `403`, and every page leads back to the counter. A cashier sees selling prices and what
is left in stock, never costs, documents, reports or the sales of others. An admin can sell at
the counter as well. A warehouse user can't. `test_a_cashier_reaches_the_counter_and_nothing_else`
walks through all routes, so a new one is closed to cashiers until it is named there.

## At the till

- **The page keeps still.** From 1024 by 580 px it is exactly as large as the window and only the
  list of goods scrolls. Nothing moves when goods, the QR code or a message come and go. Sizes
  follow the window (`html:has(.wc-counter)` in `wide-screen.css`). Smaller windows scroll as a page.
- **Scanner:** the scan field takes the cursor back after every action, and a scan that lands in
  a number field is taken out of it and looked up. A code nobody knows is said, never guessed.
- **`F9`** takes the money and starts the next customer.
- **Parked bills**, the open bill and the sale just made (with the change to give) stay in this
  browser tab for the person signed in. A reload or coming back keeps them, closing the tab doesn't.
- **Leaving by accident:** with goods on the bill, or the last sale still on the screen, the browser's
  Back and the links on the page ask first, and closing or reloading the tab makes the browser ask.
  While a sale is being sent Back does nothing. It is a warning, not a lock
  (`lib/hooks/use-leave-guard.ts`), so everything is stored as well. Clearing a bill asks too.
- **No answer from the server:** the bill is locked and offers only "send again", with the same
  id, or parking. So an answer lost on the way can't sell twice. A page that is loaded again while
  a sale is on its way comes back like that.
- **Last bills** (`GET /counter-sales/recent`): the last 20 sales from the server, to see or print a
  receipt again. A cashier gets their own, an admin everybody's.
- **Product buttons:** six on a page, at most 24. An admin chooses them and their order for every
  till (`PUT /counter-sales/quick`, table `counter_quick_products`). With none chosen they are the
  products in the most orders of the last 90 days. A product that is no longer sold loses its button.
- **Stock:** a line over what is left is marked, and the server refuses the sale.
- **Receipt:** the 80 mm receipt goes to the browser's print window, see
  [receipt-slip.md](receipt-slip.md). It is not an abbreviated tax invoice.

Not there yet: counting the drawer at closing, discounts, refunds at the counter, a cash drawer
signal, one bill paid partly in cash and partly by transfer, a price by quantity and an
abbreviated tax invoice.

The migrations are `zc1a00000001` (the table `counter_sales` and two columns; its downgrade stops
while a counter sale is kept) and `zd1a00000001` (the product buttons).
