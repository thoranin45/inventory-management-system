# Excel import (go-live)

Admin only. Bring the first real data in from spreadsheets: products, customers,
suppliers and opening stock. Page: `/imports` (Master data group). No migration.

## Endpoints

`{kind}` is one of `products`, `customers`, `suppliers`, `opening_stock`.

| Method | Path | Returns |
| --- | --- | --- |
| GET | `/api/v1/imports/{kind}/template?lang=th\|en` | `.xlsx` template: data sheet (row 1 = headers, required ones marked `*` and yellow) and an instructions sheet with an example per column |
| POST | `/api/v1/imports/{kind}/preview` (multipart `file`) | Every row checked; nothing is saved |
| POST | `/api/v1/imports/{kind}/commit` (multipart `file`, header `Idempotency-Key` required) | All rows saved in one transaction, or none |

Preview body: `kind`, `columns` (key, TH/EN label, type, required, `part_of`), `file_problem`,
`total_rows`, `ok_rows`, `error_rows`, `rows` (every row with a problem up to 500, plus
the first 100 good rows, each with Excel's row number), `rows_truncated`, `summary`,
`can_import`.

Every problem is `{code, column, params, message}`. The page translates the code;
`message` is the English fallback. Codes are listed in `app/services/import_sheets.py`.

Commit answers:

- 200 with `import_ref` (`IMP-YYYYMMDD-XXXXXX`), `created`, `summary`, `replayed`.
- Same key and same file again: 200 with the stored result and `replayed: true`.
- Same key, another file: 409.
- Any row with a problem (also a row that went bad since the preview): 409, nothing saved.
- A file that can't be read: 422, nothing saved.

## Reading the file

- `.xlsx` only, at most 5 MB (`MAX_UPLOAD_BYTES`), 50 MB unzipped, 3,000 data rows.
- The first worksheet is read. Headers match the column key, the Thai label or the
  English label (case, spaces and `*` ignored); extra columns are ignored; a missing
  required column or a column given twice stops the whole file.
- Blank rows are skipped; row numbers in problems are Excel's.
- Numbers may carry commas, `฿` or Thai digits. Money: 2 decimals and more than 0.
  Quantity: 3 decimals and more than 0. Unit cost: 4 decimals, 0 or more.
  Too many decimals is refused, never rounded.
- Dates: real Excel dates or text `31/12/2569`, `31/12/2026`, `2026-12-31`
  (`.` or `-` also work). A year of 2400 or more is Buddhist era (minus 543).
- Yes/No: `ใช่`/`ไม่ใช่`, Yes/No, Y/N, 1/0, TRUE/FALSE; blank is No.
- Customer type: `นิติบุคคล` or `บุคคลธรรมดา` (also บริษัท/บุคคล, Company/Individual);
  blank, or a file without the column, is a company. An individual with a branch code is
  refused. The preview counts both kinds.
- Tax ID: 13 digits with a valid checksum (dashes and spaces dropped). Branch code:
  5 digits; a number like `0` becomes `00000`.

## Addresses

A customer has two addresses, a supplier one. Each can be given in one of two ways per row:

- **One text** in `address` (or `billing_address`). It is kept whole as the street line,
  never split by guessing. Files made before the separate columns still import unchanged.
- **Separate columns** beside it, one per box of the address form on screen: house no.,
  moo, floor, room, building / village, soi / lane, road, more details, subdistrict,
  district, province and postal code. The billing ones carry `(ออกบิล)` / `(billing)`.
  They are saved the way the form saves them, and the printed address is put together
  from them (`app/core/thai_address.py`).

Both in one row is refused (`address_twice`): the printed address would repeat itself.
A file whose address column holds only the number and street, with area columns beside it,
works when that column is renamed to "รายละเอียดที่อยู่เพิ่มเติม" / "More address details".

- Postal code: 5 digits. Names of areas are free text, as on the form.
- A house number that Excel turned into a date (12/3) is refused (`became_date`). The
  template's cells are Text, so it only happens in files made elsewhere.
- The preview shows each address put together as documents will print it, and a separate
  column only when a cell in it has a problem.

## Rules

- **Create only.** A SKU or barcode already in the system (case ignored) is refused,
  and so is a customer or supplier whose name matches one already there (trimmed,
  spaces collapsed, case ignored). The same value twice in one file is refused on the
  second row ("same as row N").
- **Products**: the same create rules as the Products form (price, tracking: expiry
  needs lots). A missing category, unit or brand is created once per file. New products
  start with no stock.
- **Packs and cartons** (`unit1`, `unit2` and their `_factor`, `_price`, `_barcode`): up to
  two per product. A row that names one needs the counting unit in `unit` and how many of
  it one holds (up to 3 decimals, not exactly 1, below 1,000,000). A blank price means the
  selling price times what it holds. A bar code must be new across products, packs and
  cartons. More than two units are added on the product page.
- **Customers / suppliers**: the same rules as their forms (email, tax ID, branch,
  credit term 0 to 365 days).
- **Opening stock** is for products with no stock history at all: no ledger movement,
  stock transaction, lot or non-zero balance. After that, use Stock in or an
  adjustment.
  - Lot-tracked products need a lot number; expiry-tracked ones both dates; other
    lot-tracked ones both dates or neither; expiry after manufacturing.
  - Products without lots must leave lot and dates blank. One row per product and
    storage place; one row per lot.
  - Warehouse and location codes go together; blank means MAIN / DEFAULT. Transit
    storage is refused.
  - Lots are created in file order, so FIFO issues them in file order (list older
    lots first). FEFO still goes by expiry date.
  - Unit cost is optional: it becomes the lot's cost, or the product's average cost
    for products without lots (weighted over the rows), and feeds gross profit.

## What is written

One transaction per file, under a transaction-scoped advisory lock (one import at a
time); opening stock also takes the usual inventory locks before the rows are checked
again.

- Products: `CREATE_PRODUCT` audit per product, `CREATE_CATEGORY`, `CREATE_UNIT` and `CREATE_BRAND` per new
  one.
- Opening stock, per row, the same records as Stock in / Batch in: a stock balance,
  a lot (lot-tracked), a stock transaction (`IN` / `IN_BATCH`, remark
  `Opening balance IMP-…`), a ledger movement (`STOCK_IN` / `BATCH_IN`, reference
  `IMP-…`) and an `OPENING_STOCK` audit entry; then product and lot totals are derived
  from the balances.
- Every import: one `DATA_IMPORT` audit entry (reference, kind, row count, file hash)
  and a `stock_operation_receipts` row (`operation_type = DATA_IMPORT`) that makes a
  retry with the same key replay the result.
