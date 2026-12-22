# Units and brands

Two lists under Products & stock, `/units` and `/brands`. Everyone signed in reads
them, an admin changes them (`GET/POST /units`, `PUT/DELETE /units/{id}`, the same
for `/brands`).

- Both are only a name of up to 100 characters, unique whatever the case.
- A product can have one unit (`base_unit_id`) and one brand (`brand_id`), both
  optional. They are chosen on the product form or given in the product Excel
  file, which creates the ones that are missing.
- One that any product uses can't be deleted, deactivated products included.
  Renaming changes the word everywhere at once.
- Every change is in the audit log.

A unit is a word beside a quantity: in the product list, on the product, on the
packing slip. It changes no quantity and no rule. Every quantity still has three
decimals, and there is no conversion between units (`product_unit_conversions` is
not used). Quotations, invoices and purchase orders do not show it yet.
