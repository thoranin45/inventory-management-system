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

The unit is a word beside a quantity: in the product list, on the product and on
every printed document. It is also the unit the stock is counted in.

## Packs and cartons

A product can also be bought and sold in bigger units, such as 1 pack = 6 bottles
and 1 carton = 12 bottles (`product_unit_conversions`). An admin lists them on the
product page; `PUT /products/{id}/units` replaces the whole list and writes one
line in the history.

- Each has how many base units one of it holds (up to three decimals, not 1), and
  optionally its own selling price and its own bar code. Without a price it is
  offered at the product's price times what it holds.
- A bar code is on one thing only: a product or one unit of a product.
- The product needs its own unit first. That unit can't be changed while packs
  or cartons count it, and a unit used in either way can't be deleted.

**Every quantity stays in the base unit**, in the database, in every request and
in every response: 2 cartons of 12 are `quantity` 24. A line of a quotation, sales
order, invoice, credit note, purchase order or supplier bill adds what it was
written in:

| Field | Example | Meaning |
|---|---|---|
| `unit_id` | 4 | the bigger unit, empty for the base unit |
| `unit_name`, `base_unit_name` | carton, bottle | the words of that day, for print |
| `unit_factor` | 12.000 | base units in one of it |
| `unit_price` | 100.00 | the price of one of it: one carton |

- The amount of a line is `quantity x unit_price / unit_factor`, rounded half up to
  two decimals once, at the end. With factor 1 that is quantity times price.
- The numbers are copied to the line. When a carton holds 24 later on, old
  documents keep their 12. A draft or a form that was opened before the change is
  refused with 409 "The units of ... have changed. Choose the unit again".
- Documents made from another document copy its units: quotation, order, invoice,
  credit note; purchase order, supplier bill.
- Cost, stock, reservations, picking and the ledger only see base units.
- A product can be on two lines of a quotation, sales order or invoice when the
  lines are in different units (migration `x01a00000001`): 2 cartons at 100 and 3
  bottles at 10. Two lines in the same unit are refused. On a purchase order a
  product is still on one line.
  - Picking counts a scan on the line in the scanned unit first, then on the other.
    With more than one lot the person chooses, as before.
  - Goods come back per product, in base units. The credit note offers whole
    cartons on the carton line and the rest on the bottle line; both lines together
    can't be credited for more than came back.

One scan of a carton's bar code while picking, packing, taking in or taking out
counts what the carton holds. **Or count in** beside a quantity turns a typed
number of cartons into base units.

Documents from before this change have no unit words and print as they always did.
The product file sets up to two bigger units per product ([data-import.md](data-import.md));
opening stock is always counted in the base unit.
