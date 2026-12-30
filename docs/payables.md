# Payables: supplier bills, payment vouchers, AP aging (F4b)

Admin only. The business is not VAT-registered, so supplier VAT is part of what we owe
(`vat_amount` on the bill is entered from the supplier's paper, not computed).

## Supplier bill (BL-YYYY-NNNN)

`DRAFT -> ISSUED -> VOID` (a draft can be deleted).

- One supplier. Optionally one purchase order: its lines take *received* quantity, and a
  PO line is never billed beyond `received - already on non-void bills` (drafts count,
  so two drafts can't take the same goods). `GET /supplier-bills/po-lines?purchase_order_id=`
  prefills the form. Free lines (freight, services) need a product or a description.
  A line without a product can say what it is a cost of; see *Expense category* below.
- `grand_total = sum(line totals) - discount_amount + vat_amount`; each line is
  `quantity x unit_price` rounded half up to 0.01.
- The supplier's invoice number is unique per supplier among non-void bills.
- Issue: number, `bill_date` = supplier's invoice date (else today),
  `due_date = bill_date + credit_days` (bill value, else the supplier's credit term,
  else 30), supplier snapshot. Limits are re-checked under the PO row lock.
- Balance = `grand_total - ISSUED voucher allocations (cash + WHT)`; status UNPAID /
  PARTIAL / PAID; overdue when unpaid past `due_date`. A bill with an issued voucher
  can't be voided.

### Expense category (v01a00000001)

A line that is not goods (rent, electricity, a repair) can name an account of the
chart in `expense_account_id`; the ledger then debits that account. Without one it
goes to the account of the *other lines on supplier bills* posting rule (5215 in the
template), as every such line did before.

- `GET /supplier-bills/expense-accounts?supplier_id=` lists the choices: expense and
  asset accounts that are on, are not a group, hold no money and are not used by
  another posting rule (inventory, VAT, receivables are booked by their documents).
- A new line starts with the category the supplier's latest bill used.
- Lines of a purchase order or a product never have one (database check).
- An account a bill names can be turned off but not deleted. A draft must then name
  another one before it is issued. A bill already issued keeps its account.

## Payment voucher (PV-YYYY-NNNN)

Mirrors F3 receipts: issued when recorded, one supplier, several of its ISSUED bills,
each at most its balance; optional withheld tax and certificate number per bill;
`client_request_id` makes a retry return the same voucher; void with a reason puts the
amounts back. PDF: `GET /payment-vouchers/{id}/pdf`. The 50 ทวิ withholding-tax
certificate is not generated (needs the accountant's check first).

## AP aging

`GET /supplier-bills/ap-aging?as_of=` (+ `/export` xlsx): balance of every issued bill
with money left, by days past due (not yet due, 1-30, 31-60, 61-90, over 90).

Locks: PO, then supplier, then bill (bills); supplier, then bills in id order
(vouchers); bills, then voucher (void voucher).

Migration `f05a00000001`: nullable `suppliers.tax_id / branch_code / credit_term_days`
and four new tables. Downgrade refuses once any bill or voucher exists.

## Screens (Admin only)

- `/supplier-bills`: tabs All / Unpaid / Overdue / Paid / Draft / Void. "New bill" picks a
  supplier, then optionally a received PO (its lines left to bill are filled in), plus free
  lines, the supplier's invoice number and date, credit days, discount and VAT.
  The page of a bill issues, edits, deletes (draft), voids (no issued voucher) and pays.
- `/payment-vouchers`: "Pay bills" lists the supplier's unpaid issued bills; the voucher is
  issued on save. The page of a voucher opens the PDF and voids.
- A voucher can also start from money out on a bank statement: `docs/bank-statements.md`.
- Both pages keep photos and PDFs of the bill or slip: `docs/attachments.md`.
- `/ap-aging`: by supplier, with an Excel export.
- Suppliers gain optional tax ID, branch and credit term (days).

## Working out withholding tax on the screen (X3)

The receipt and voucher forms have buttons for the everyday rates: 1% transport,
2% advertising, 3% services, 5% rent. The tax is the rate times the amount
**before VAT**, rounded half up, and the money goes down by the same amount, so
the line still settles the same total. A part payment, or an invoice with a
credit note, counts its share of the amount before VAT. Any other tax can be
typed as before; the server only checks that the two together fit the balance.
IMS does not know which rate a payment needs, or that a small payment needs none.
The person who pays decides.
