# The page of a document

Twelve documents have a page of their own: where it is, what to do next, the documents it belongs
with, and who did what. A row of its list opens it.

| | Page | Who |
| --- | --- | --- |
| Sales order, purchase order | `/sales/{id}`, `/purchase-orders/{id}` | admin, warehouse |
| Quotation, invoice, adjustment note | `/quotations/{id}`, `/invoices/{id}`, `/adjustment-notes/{id}` | admin |
| Billing note, receipt | `/billing-notes/{id}`, `/payment-receipts/{id}` | admin |
| Supplier bill, payment voucher | `/supplier-bills/{id}`, `/payment-vouchers/{id}` | admin |
| Transfer | `/transfers/{id}` | admin, warehouse |
| Stock adjustment request | `/stock-adjustments/{id}` | admin, and who sent it |
| Journal entry | `/journal/{id}` | admin |

Links from before the pages (`/invoices?open=5`) lead to them.

## One sheet

Every document has the same parts in the same order (`components/document-page/`), so what is
learnt on one is found on all of them:

1. The sheet (`DocumentPage`, `SheetPage`): kind, number, state and party at the left, the total
   at the right; the steps; what to do next, with every button in one row; the days and terms
   (`Facts`); the lines and their totals; the other sections, two beside each other (`Sections`);
   and at the foot what is seldom needed, one line each until it is pressed (`Folded`): cost and
   profit, the journal entries.
2. Beside it, or under it in a narrow window: the linked documents and the history.

The parts are divided by lines, not framed one by one, and one that is empty is left out with its
line. Nothing is said twice: an amount or a state that is at the top is not repeated below.
Quantities leave out decimals that are zero ("20", "1.125"); the exact value is in the title of
the cell, and nothing about how it is stored or counted is different.

## The box in the middle

What is not a document opens in a box in the middle of the screen, over the page it was opened
from, dimmed: a new order or bill, a product, a customer, a shift, a bank transaction, a payment
notice, and the paper itself after "View document". Nothing slides in at the side. On a phone the
box is the whole screen.

- `Drawer` in `components/ui/drawer.tsx` is the box; the name is from when it slid in at the
  right. It has three widths (`size`): large for lines of goods or two columns, medium for a few
  rows, small for one or two fields.
- `DrawerFooter` keeps the buttons of a form in sight at its lower edge.
- What is inside goes by the width of the box, not of the window: `.wc-form` puts fields in pairs
  and what it comes to at the lower right (`.wc-form-total`), `.wc-detail` its sections in two
  columns, both from 640 px. Tailwind's `@min-[…]:` works in it too.
- It hangs from the top and grows downwards, softly, when details arrive or a line is added
  (`lib/hooks/use-soft-height.ts`). What was in it stays while it fades away, and the reader is
  put back where they were.
- The lines of a form are `GoodsLine` (`components/orders/goods-line.tsx`): goods at the left,
  amounts at the right.

## What is on it

- **Trail.** The list and the documents opened on the way, at most the last three; older ones
  fold into "…". Going back to one cuts the trail there. It is kept per browser tab
  (`lib/doc-trail.ts`) and holds only the kind, id and number of each document. These
  pages have no breadcrumb in the top bar.
- **Status line.** The steps of the document. Who and when is in the history; on the line it is
  the hint of a step, and read out by a screen reader. A narrow window shows only the step it is
  at, and "step 2 of 5". Picking, packing and ready
  are one step ("packing the goods") here; the statuses in the database are unchanged. "Paid" on
  an invoice or a bill and "collected" on a billing note are no statuses either: they follow from
  the receipts and vouchers. A receipt, a voucher or a journal entry is made in one go,
  so it has no steps.
- **Next step.** One main button and a sentence (`components/*/next-step.ts`). Everything else
  is under "More"; what can't be done now stays there and says why. The role decides what is
  offered, and the API checks it again.
- **Linked documents.** What it was made from and what was made from it, shown once they exist,
  with number and state.
- **History.** Newest four, the rest folded. "Write a note" opens the box for a note to the team.
- The page waits for the history and the links before it shows anything, so nothing is pushed
  down when they come.

An invoice draft is edited on its page.

**Taking a payment and paying a supplier** are the same box in the middle of the screen
(`components/payments/payment-box.tsx`). From an invoice, a billing note, a bill or a purchase
order it starts from what is owed, stays on that page and offers the receipt or the voucher; from
the list the customer or supplier is chosen first, and it ends on the new document. Tax withheld,
their other documents and notes are folded away until they are needed.

A supplier's bill came on their own paper, so it has no "View document" and is never sent. A
transfer, a stock adjustment and a journal entry stay in the house: no paper either.

**Stock adjustments.** Approving keeps one key per request in the browser tab, so pressing again
after a lost answer, even after a reload, never changes the stock twice. The question names the
goods and the change that is about to be made.

**Journal entries.** The system's own entries are put right on their document, one made by hand
with a reversal (under "More"), and the opening balances on their own page. The source, the days
and the page of the journal are in its address, so coming back from an entry finds the list as it
was.

## Endpoints

| | Who | |
| --- | --- | --- |
| `GET /api/v1/documents/{type}/{id}/trail` | admin; warehouse for the two orders, transfers and their own requests | history and linked documents |
| `POST /api/v1/documents/{type}/{id}/notes` | the same | adds a note, 1 to 500 characters |

`type` is `SALES_ORDER`, `PURCHASE_ORDER`, `QUOTATION`, `INVOICE`, `ADJUSTMENT_NOTE`,
`BILLING_NOTE`, `PAYMENT_RECEIPT`, `SUPPLIER_BILL`, `PAYMENT_VOUCHER`, `TRANSFER`,
`STOCK_ADJUSTMENT` or `JOURNAL_ENTRY`.

- **Nothing new is stored.** The history is the audit log of that document, so documents from
  before this page have theirs too. At most 200 rows are returned.
- It has the document's own steps and those of what was made from it. What it was made from is one
  press away and keeps its own.
- A note is an audit row (`ADD_NOTE`), so it can't be changed or removed.
- Single scans are left out: they stay on the audit page.
- On an order the finance documents, their steps and the attached files are for an admin only.
- A sales order tells the warehouse when something is wrong with it through `attention_reason`;
  a purchase order carries `supplier_name`, because the warehouse can't list suppliers.
