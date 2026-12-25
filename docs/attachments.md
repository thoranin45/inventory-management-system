# Attached files (GL4, steps 1 and 2)

Photos and PDFs kept with a document as its evidence: the supplier's bill, a
transfer slip, a photo of damaged goods, a count sheet.

| Document | Who sees and adds files | Until |
|---|---|---|
| Supplier bill | Admin | it is void (a draft takes files too) |
| Payment voucher, receipt | Admin | it is void |
| Sales order: the slip of a customer who paid before shipping | Admin | always |
| Stock adjustment request | Admin and whoever asked for it | it is decided or cancelled |
| Journal entry made by hand, opening balances | Admin | always |

The entry of a document takes no files of its own: attach them to the document.

## Using it

- **On the page of an order or a receipt**, or in the drawer of a document that has no page, under
  *Attached files*: drop files, choose them, or take a photo (phones and tablets). A file
  opens like the document's own PDF, and one document is shown at a time.
- **Money in and out** has the same field in its form. The entry is saved first;
  when a file is refused, the page says so and the entry stands.
- **A stock adjustment request** offers *Attach a photo or file* right after it
  is sent, while the goods are at hand.
- Lists show a paperclip with the number of files.

## Rules

- PDF, JPG, PNG or WebP, up to 10 MB each and 10 files per document. What a file
  is comes from its bytes, never from its name.
- A PDF is kept exactly as sent. A photo is stored as a JPEG with its longest
  side at most 2,200 px, upright, and **without its metadata**, so the place
  where it was taken is not kept. The list shows the size before and after.
- Files stay with a document that becomes void. Only an admin removes one, and
  there is no way to bring it back except a backup.
- Deleting a **draft** supplier bill deletes its files with it. The page says so
  before, and the audit log keeps how many there were.
- `ATTACH_FILE` and `REMOVE_FILE` are written to the audit log of the document,
  with the file's name, size and the start of its SHA-256.
- **Same file twice.** When another supplier bill holds the very same file, both
  say so with a link: usually one bill was entered twice. Vouchers, receipts and
  journal entries are compared the same way, each with its own kind and without
  the void or reversed ones. It is a warning and never blocks, because one slip
  can pay for two things. Two photos of the same paper are different files, so
  this does not catch them. Stock adjustment requests are not compared: another
  person's requests are private.

## Transfer slips

Thai bank slips carry a small QR with the sending bank and the bank's reference
of the transfer. It is read from **photos** on receipts, payment vouchers,
hand-made entries and sales orders (`app/services/slip_qr.py`).

- The receipt and voucher forms take the slip before saving: the reference is
  filled in unless one was typed, and the slip is attached to the new document.
- **Same slip twice.** Two photos of one slip are different files but the same
  transfer. Receipts, vouchers and hand-made entries warn each other when they
  hold the same slip, or when the same reference was typed on one of them. Void
  and reversed documents don't count. A slip on a sales order is compared with
  the other orders too; the order's own receipts are not a second use of it. It is a warning and never blocks. Supplier
  bills are left out: a bill and its voucher may well hold the same slip.
- **A slip is not proof that money arrived.** The QR holds no amount, name or
  date, and its checksum finds a misread code, not a forged one. The bank
  statement is the proof: `docs/bank-statements.md`.
- Nothing is sent to a bank or to a slip checking service.

Not read: PDFs, a slip whose QR is cut off or very small, and files attached
before this step. When a photo shows two slips, only one of them counts.

The format (EMVCo tags `00`, `51`, `91`; TrueMoney's own variant) follows two
open-source readers and their published example, not a Bank of Thailand document.
**Not tried on real slips from every bank yet.**

## Where the files are

In the database (`document_attachments.content`), like the company logo, so the
nightly database backup covers them and nothing else has to be copied. The price
is size: files are already compressed, so every dump grows by about their size
plus 5% (measured with `pg_dump -Fc`), and each dump holds all of them again.

    -- how much the files take now
    SELECT count(*), pg_size_pretty(sum(byte_size)::bigint) FROM document_attachments;

As a rough guide, 100 photos of 500 KB a month add about 53 MB to every dump each
month. If dumps ever become too large to copy off the machine, move the content
to object storage; only `attachment_service.py` reads and writes it.

## API

| Method | Path | |
|---|---|---|
| GET | `/api/v1/attachments?document_type=&document_id=` | files, `can_add`, `can_remove`, `max_files` |
| POST | `/api/v1/attachments` | form fields `document_type`, `document_id`, `file` |
| GET | `/api/v1/attachments/{id}/file` | the file, inline |
| DELETE | `/api/v1/attachments/{id}` | Admin |

`document_type` is `SUPPLIER_BILL`, `PAYMENT_VOUCHER`, `PAYMENT_RECEIPT`,
`STOCK_ADJUSTMENT` or `JOURNAL_ENTRY`. The lists of these documents carry
`attachment_count`.

A request body passes nginx (20 MB) and the web server (12 MB,
`proxyClientMaxBodySize` in `frontend/next.config.ts`) before the API checks the
10 MB. Raise all of them together: Next.js cuts a body that is too long instead of
refusing it.

## Migration

`q01a00000001`: one new table, no change to existing ones. The downgrade refuses
while files exist.
