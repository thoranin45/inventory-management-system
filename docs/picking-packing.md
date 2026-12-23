# Picking and packing

Counts are made by scanning, or by typing how many. Completing a step only moves
the order on; it never fills in quantities. Scans, typed counts and undos never
move stock.

## Typing a quantity

"Enter quantity" on a line (ใส่จำนวน) counts several units at once, for one lot. It
uses the same endpoints as a scan with `allocation_id` and `quantity` and no
`barcode`, and follows the same rules: never more than what is left, only the
worker who has the order, one effect per key. No barcode was checked, so the
history says `COUNT_PICK` / `COUNT_PACK` instead of `SCAN_PICK` / `SCAN_PACK`.

A product without a barcode can only be counted this way.

## One effect per scan

`scan-pick`, `scan-pack`, `undo-pick` and `undo-pack` accept an
`Idempotency-Key` header (1 to 128 characters of `A-Z a-z 0-9 . _ : -`). The web
app always sends one: a new key for each physical scan, the same key each time
that scan is sent again.

| The key was used before on this order | Answer |
| --- | --- |
| No | Judged and counted as usual. The result is recorded with the count, in one transaction. |
| Yes, same user and same request | 200 with the recorded result. Nothing is counted, even if the order has moved on since. |
| Yes, by another user or for another request | 409 `Idempotency-Key already used with a different payload` |

- A refused scan is not recorded, because it changed nothing. The same key is
  judged again.
- Without the header a scan counts every time it is sent, as before.
- Records are in `fulfillment_attempt_receipts`, one row per scan that counted.
  Nothing deletes them.

When a scan gets no answer (connection lost, 15 seconds without a reply, a 5xx),
the page sends it again after 1 second and after 3 seconds more. If there is
still no answer it says that the result is unknown, stops sending anything for
that order and offers **Try again**, which sends the same scan with the same key.
Reloading the page also works: it shows the server's counts, but the page no
longer knows about the scan, so check the line before scanning it again.

Known limit: a scan that was refused when it was sent again could still count if
its first copy, delayed on the network, reaches the server afterwards and has
become valid in the meantime.

## One worker per order

- The first scan or undo that counts makes its user the holder of the order for
  that step. Starting to pick does not, so one person can start orders that
  others pick.
- While an order is held, anyone else who scans, undoes or completes it gets 409
  `FULFILLMENT_HELD_BY_OTHER` and nothing changes. An admin is no exception.
- Completing the step frees the order, so another person can pack what the first
  one picked. Cancelling frees it too.
- `POST /sales-orders/{id}/fulfillment/release` (the holder, or an admin) frees
  it for whoever scans next. `POST /sales-orders/{id}/fulfillment/takeover`
  (admin) makes the admin the holder. Counts stay as they are. Both are in the
  audit log (`RELEASE_FULFILLMENT`, `TAKE_OVER_FULFILLMENT`) with the previous
  holder's name; both can be repeated without a second effect.
- There is no time limit. If someone goes home with an order open, an admin
  frees it or takes it over.
- The order detail and the order list have `fulfillment_holder`: `user_id`,
  `username` and `since`, or null.
- An order that was already being picked when this was installed has no holder
  until someone scans.

The holder is the signed-in user, not the device. If several people sign in with
one shared account, the system sees one person and can't keep them apart: give
each worker an account of their own.

## Migration u01a00000001

Only the check on the holder columns of `sales_orders` changes: a holder no
longer needs a claim token. No data changes on upgrade. On downgrade, orders held
without a token are freed; counts and records of scans stay.

## Left from an earlier design

An earlier, heavier design with claim tokens and counted handovers was built but
never switched on. Its code was removed in December 2026; the last version with
it is `v1.1.0-rc.17`. The table `fulfillment_reconciliations` and the column
`sales_orders.fulfillment_claim_token_hash` stay in the database, unused, so
that no history is lost.

## Shipping a small order in one step

`POST /sales-orders/{id}/ship-in-one-step` (admin) confirms a draft if needed,
takes every line as picked and packed, and ships it, in one transaction. If stock
is short or a lot has expired, nothing changes and the order stays as it was.

It starts only from `DRAFT` or `CONFIRMED`: an order that someone is picking is
finished the usual way. Nothing is scanned, so the history has a line
`SKIP_PICK_AND_PACK` between the confirmation and the shipment. A second request
gets 409, so stock never leaves twice.

## Papers for the box

Both are PDFs made when asked for, never stored. Warehouse and admin can print
them for any order that is not cancelled (409 if it is). The order page and the
packing screen have a button for each.

| Paper | Path | Size |
| --- | --- | --- |
| Packing slip | `GET /sales-orders/{id}/packing-slip/pdf` | A4, as many pages as the lines need |
| Shipping label | `GET /sales-orders/{id}/shipping-label/pdf` | One page of 100 x 150 mm |

- The slip lists SKU, name, lots and quantity, with a box to tick per line and
  no prices. The goods can be opened by someone who should not see them.
- The label has the sender (company profile), the recipient, phone and note, and
  the order number as a Code 128 bar code. A long address prints smaller; it
  never runs onto a second label.
- The recipient is the order's own delivery address, else the customer's.
- With `PDF_TEST_WATERMARK` on (UAT), both say TEST.

Choose the paper size of the label printer in the browser's print dialog, scale
100%.
