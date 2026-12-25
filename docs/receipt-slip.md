# 80 mm receipts (I4)

A payment receipt can be printed on an 80 mm thermal roll as well as on A4:
**Receipts > open a receipt > Print 80 mm receipt**, or the "80 mm receipt" tab
of the document preview. API: `GET /api/v1/payment-receipts/{id}/pdf?paper=80mm`
(Admin only, like the A4 receipt). Code: `app/services/receipt_slip_pdf.py`.

- It is the same receipt, number and amounts. Nothing is stored about printing.
- It is in Thai only and carries what a customer needs at the counter: seller, number,
  date, customer, how it was paid, goods, VAT and the money received. Product codes, the
  bank reference, the customer's tax ID, withholding certificates and the English words
  are on the A4 receipt.
- Whole quantities print without decimals ("7 ขวด"); parts keep theirs ("1.125 กก.").
- A sum that says the same as the total is left out.
- A receipt for **one** invoice lists the goods. A receipt for several invoices
  lists the invoices, like the A4 one.
- A discount is shown on its line ("ลด 15.00"), and one on the whole bill above the total.
- A [refund at the counter](counter-sales.md#giving-money-back) prints a slip of its own
  (ใบคืนสินค้าและคืนเงิน), which the customer signs.
- It always says "not a tax invoice", also for a VAT company. It is **not** an
  abbreviated tax invoice (ใบกำกับภาษีอย่างย่อ); that needs the accountant first.
- The page is as tall as its content, so the printer cuts once after it.
- A voided receipt says so in a box, and the test system prints a "ทดสอบ"
  box in place of the A4 watermark, which a thermal head would print as dots.

## Setting up the printer (once per computer)

IMS prints through the browser, so any 80 mm printer with a Windows driver works.
There is no direct connection to the printer and no cash drawer signal.

1. Install the printer's own driver, not "Generic / Text Only": Thai needs graphics.
2. In the driver choose the 80 mm roll paper (some name it 72 mm, the printed width)
   and "cut after each page", if the printer has a cutter.
3. In the browser's print dialog choose that printer, scale **100% / actual size**
   and no margins. The browser remembers it.

Phones and tablets: most can't print from the browser to a thermal printer.
Download the PDF and print it from the printer maker's app.

**Not tried on a real thermal printer yet.**
