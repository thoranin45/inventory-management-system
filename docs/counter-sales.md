# Counter sales

The **Counter sale** page (ขายหน้าร้าน, `/counter`) sells to a customer who stands at the
counter: scan, take the money, hand over the receipt. Code: `app/services/counter_sale_service.py`,
`counter_shift_service.py`, `counter_refund_service.py`, `counter_approval.py` and
`frontend/src/components/counter/`.

## What one sale does

`POST /api/v1/counter-sales` makes ordinary documents, all in **one transaction**:

1. a sales order (channel `STORE`), shipped in one step from `MAIN/DEFAULT`, FIFO / FEFO as usual;
2. an issued invoice;
3. a payment receipt for the full amount, cash or transfer;
4. the ledger entries of both, when the ledger is switched on.

If any part fails, nothing is sold. Voiding and returns work as for any other order, and goods
can also come back [at the counter](#giving-money-back).

| Field | Notes |
| --- | --- |
| `client_request_id` | The bill's own id. Sending the same bill again answers with the first sale (`200`, `repeated: true`), it never sells twice |
| `customer_id` | Left out: the standing customer "ลูกค้าทั่วไป" (`customers.is_walk_in`), made at the first sale |
| `items[]` | `product_id`, `quantity` in the **base unit**, for a pack `unit_id` + `unit_factor`, and `discount_amount` in baht |
| `bill_discount` | Baht off the whole bill, after the discounts of the lines |
| `approval` | An admin's yes to a discount above the cashier's limit, see [below](#discounts) |
| `expected_total` | What the till shows. A different total on the server is a `409`: a price changed |
| `payment_method` | `CASH` or `TRANSFER` |
| `cash_received` | Always and only with `CASH`, at least the total |

The till never sends a price. The server takes the product's price as it is now. Without an open
[shift](#shifts-and-the-drawer) the answer is a `409`.

## Prices include VAT here

At the counter a product priced 55 costs the customer 55, and the VAT is taken out of it
(3.60 at 7%). On a sales order typed in the office the same price follows the company profile,
which is before VAT unless it says otherwise. `sales_orders.prices_include_vat` keeps which
one an order used, so an invoice made again from it comes to the same amount.

## The cashier role

`CASHIER` can sign in, change the own password, sell and give money back
(`/api/v1/counter-sales`) and use the own shift (`/api/v1/counter-shifts`). Everything else
answers `403`, and every page leads back to the counter. A cashier sees selling prices and what
is left in stock, never costs, documents or reports, and of the sales of others only the one
whose receipt number is typed to take its goods back. An admin can sell at the counter as well. A
warehouse user can't. `test_a_cashier_reaches_the_counter_and_nothing_else`
walks through all routes, so a new one is closed to cashiers until it is named there.

## Shifts and the drawer

Nobody sells, gives money back or moves cash without an open shift of their own, admins included.
A person has one open shift at a time, on whichever till.

| Step | Route | Notes |
| --- | --- | --- |
| Open | `POST /counter-shifts` | `opening_cash`: the change in the drawer. The page asks for it before anything can be sold |
| Cash that is no sale | `POST /counter-shifts/mine/cash` | `IN` or `OUT`, amount and reason: change from the safe, ice paid from the drawer |
| Close | `POST /counter-shifts/{id}/close` | `counted_cash`, typed or added up from notes and coins. An admin can close the shift of somebody who left |

What should be in the drawer is the opening cash, plus cash sales, less cash given back, plus or
minus the cash moves. Transfers are added up next to it and never count.

- **The count is blind.** The person at the till is told what should be there, and what is short
  or over, only after closing.
- **A closed shift keeps its figures.** Voiding a receipt later doesn't change a count signed off
  before. Closing twice answers with the first count (`repeated: true`).
- **Every sale is in one shift.** A sale holds its shift row until it commits and closing waits for
  it, so no sale is lost between the two.
- **Short or over is not posted to the ledger.** Enter it on the Cash in and out page if the books
  should follow the drawer.
- A bill that may have been sold (no answer came) has to be sent again before closing. Bills that
  are only put aside stay on the screen for the next shift.

Admins see all shifts on **Counter shifts** (กะหน้าร้าน, `/counter-shifts`): who, when, sales, what
should have been there, what was counted, the cash moves and each refund with who approved it.

## Discounts

Baht or percent, on one line or on the whole bill. The till works a percentage out in baht, and
the server gets only baht. The bill discount is spread over the lines in proportion to their
amounts, so VAT, the invoice, a return and the ledger all see the price really paid. A line may
be free, a whole bill may not.

A cashier can take off a percentage of the bill alone: `PUT /counter-sales/settings`, set under
**Settings → Cashier discount limit** (`/settings/discount-limit`), **0 until an admin sets it**. Above it an admin types their own name and
password on the cashier's screen:

- `POST /counter-sales/approvals` answers with a signed note for this bill, this cashier and at
  most this amount, good for 10 minutes. It can't be used to sign in, and the password is not kept
  in the browser.
- Wrong passwords are counted per cashier and per admin, as on the sign-in page.
- With a QR code the approval comes first: no code is shown for a total nobody has agreed to.

An admin at the till needs nobody. The audit log keeps every discount with who approved it.

## Giving money back

**Refund** (คืนของ) finds a sale by the number on its receipt, the last figures are enough for one
of this year. The goods that come back are chosen by line, with a reason, and cash or transfer.
`POST /counter-sales/{id}/refunds` then does in **one transaction** what takes three pages in the
office:

1. the goods go back to the lots they were sold from (a sales return);
2. the invoice gets an adjustment note;
3. the money leaves the drawer of the open shift, whoever sold the goods;
4. the ledger gets the entries of all three.

A line comes back at what was paid for it, so its discounts are taken off, and the last of a line
takes what is left of it. The customer signs an 80 mm slip. A cashier needs an admin's approval for
every refund. `client_request_id` works as for a sale: sent twice, the money is given back once.

What to know:

- Goods go straight back on sale. Take damaged ones out with a stock adjustment.
- A refund can't be undone, and the receipt, invoice and adjustment note of a sale with a refund
  can't be voided any more.
- Money sent back by transfer is made by hand in the bank's app, and is not matched with the
  bank statement.
- A carton that comes back piece by piece can leave a satang with the shop: 3 pieces for 10.00
  are 3.33 each.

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
  receipt again or take its goods back. A cashier gets their own, an admin everybody's.
- **Product buttons:** six on a page, at most 24. An admin chooses them and their order for every
  till (`PUT /counter-sales/quick`, table `counter_quick_products`). With none chosen they are the
  products in the most orders of the last 90 days. A product that is no longer sold loses its button.
- **Stock:** a line over what is left is marked, and the server refuses the sale.
- **Receipt:** the 80 mm receipt goes to the browser's print window, see
  [receipt-slip.md](receipt-slip.md). It is not an abbreviated tax invoice.

Not there yet: a cash drawer signal, one bill paid partly in cash and partly by transfer, a price
by quantity and an abbreviated tax invoice.

The migrations are `zc1a00000001` (the table `counter_sales` and two columns; its downgrade stops
while a counter sale is kept), `zd1a00000001` (the product buttons) and `ze1a00000001` (shifts, cash
moves, refunds and the discount limit; its downgrade stops while one of them is kept). After
`ze1a00000001` everybody at a till opens a shift before the next sale.
