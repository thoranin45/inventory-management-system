# Accounting pack (F5)

Admin only. One Excel workbook per period that the owner sends to the accountant.
Page: `/accounting-pack` (Reports group). No migration; read-only.

## Endpoints

| Method | Path | Returns |
| --- | --- | --- |
| GET | `/api/v1/accounting-pack?date_from=&date_to=` | Summary (counts, issued totals, WHT both sides, gross profit, inventory value) |
| GET | `/api/v1/accounting-pack/export?date_from=&date_to=&lang=en\|th` | `.xlsx` attachment |

Period rules (422 otherwise):

- Neither date given: the previous calendar month of the business date.
- Both dates or none; `date_from <= date_to`; at most 366 days inclusive.

File name: `accounting_pack_YYYY-MM.xlsx` for a whole calendar month, else
`accounting_pack_YYYYMMDD_YYYYMMDD.xlsx`.

## What goes in

A document is in the period by its business date: invoice and adjustment note
`issue_date`, receipt `received_date`, supplier bill `bill_date`, voucher `paid_date`.

- Drafts never appear.
- Voided documents are listed with status `VOID` and the void reason (the accountant
  needs the gap-free number list) but **never count** in any total.
- Totals at the bottom of each sheet count issued rows only.
- Money is written as numbers with `#,##0.00`, quantities with 3 decimals, dates as
  real dates, so the accountant can sum and filter.

## Sheets

| # | EN | TH | Content |
| --- | --- | --- | --- |
| 1 | Summary | สรุป | Period, document counts and totals, WHT, gross profit, inventory value |
| 2 | Sales invoices | ใบแจ้งหนี้ | Customer, tax ID, branch, subtotal, discount, VAT, total, status |
| 3 | Adjustment notes | ใบลดหนี้ | Linked invoice, reason, VAT, amount |
| 4 | Receipts | ใบเสร็จรับเงิน | Cash received, WHT by customer, amount settled, certificates, invoices |
| 5 | Supplier bills | บิลผู้จำหน่าย | Supplier, tax ID, supplier's invoice no./date, PO, totals |
| 6 | Payment vouchers | ใบสำคัญจ่าย | Cash paid, WHT withheld, settled, certificates, bills |
| 7 | WHT | หัก ณ ที่จ่าย | Two tables: tax **we withheld** from suppliers (for filing ภ.ง.ด.3/53) and tax **customers withheld from us**. One row per issued allocation with WHT. Base = amount settled (cash + WHT) **before VAT**, split in the paid document's VAT proportion; the VAT part is shown next to it |
| 8 | Gross profit | กำไรขั้นต้น | Per issued invoice, same numbers as `/gross-profit` grouped by invoice |
| 9 | Inventory value (now) | มูลค่าสต็อก (ปัจจุบัน) | On hand × unit cost per product (see [costing](costing.md)) |

## Known limits

- Inventory value is **at export time**, not at the end of the period. The sheet name
  says "(now)". A historical valuation needs a stock snapshot, which V1 doesn't keep.
- Stock with no known cost is listed as "quantity without cost" and is **not** valued.
- The 50 ทวิ certificate and the ภ.ง.ด. forms themselves are not generated; the WHT
  sheet holds the data the accountant fills them from.
- The business is not VAT-registered, so there is no input/output VAT report.
