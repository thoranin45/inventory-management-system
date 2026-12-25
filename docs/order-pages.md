# The page of an order

A sales order (`/sales/{id}`) and a purchase order (`/purchase-orders/{id}`) each have a page of
their own: where the order is, what to do next, the documents made from it, and who did what.
A row of either list opens it.

## What is on it

- **Trail.** The list and the documents opened on the way, at most the last three; older ones
  fold into "…". Going back to one cuts the trail there. It is kept per browser tab
  (`lib/doc-trail.ts`) and holds only the kind, id and number of each document. These two
  pages have no breadcrumb in the top bar.
- **Status line.** Five steps for a sales order, four for a purchase order, each with who and
  when. Picking, packing and ready are one step ("packing the goods") here; the statuses in the
  database are unchanged.
- **Next step.** One main button and a sentence (`components/*/next-step.ts`). Everything else
  is under "More". The role decides what is offered, and the API checks it again.
- **Linked documents.** Quotation, invoice, notes, receipt, bill, voucher and files, shown once
  they exist, with number and state. A finance document opens in a panel over the page.
- **History.** Newest four, the rest folded, with notes for the team.

## Endpoints

| | Who | |
| --- | --- | --- |
| `GET /api/v1/documents/{SALES_ORDER\|PURCHASE_ORDER}/{id}/trail` | admin, warehouse | history and linked documents |
| `POST /api/v1/documents/{…}/{id}/notes` | admin, warehouse | adds a note, 1 to 500 characters |

- **Nothing new is stored.** The history is the audit log of that order, so orders from before
  this page have theirs too. At most 200 rows are returned.
- A note is an audit row (`ADD_NOTE`), so it can't be changed or removed.
- Single scans are left out: they stay on the audit page.
- The finance documents, their steps and the attached files are for an admin only.
- A sales order tells the warehouse when something is wrong with it through `attention_reason`;
  a purchase order carries `supplier_name`, because the warehouse can't list suppliers.
