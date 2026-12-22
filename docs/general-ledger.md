# General ledger (GL)

IMS keeps its own general ledger, built in steps (Owner decision, 19 December
2026). It starts general so that an accountant can fit it to the business
later without code changes.

| Step | What it adds | State |
|---|---|---|
| GL0 | Chart of accounts, fiscal years and periods, journal tables, posting service | this document |
| GL1 | Posting rules an admin can edit; entries posted from invoices, receipts, supplier bills, vouchers, goods received, cost of goods sold and stock adjustments | planned |
| GL2 | Manual entries, opening balances, closing a period | planned |
| GL3 | Ledger, trial balance, profit and loss, balance sheet, VAT and withholding tax reports | planned |

Until GL1 is in, nothing posts to the ledger: the finance documents work as
before and the journal stays empty.

The account names, codes and tax accounts in the template have **not** been
checked by an accountant.

## Setting it up

Page **Settings > Accounting setup** (`/accounting-setup`, Admin only).

1. **Chart of accounts:** start from the template (81 accounts for a small Thai
   trading company) or add accounts by hand. The template only fills an empty
   chart. An account can be a *group* (it holds other accounts) or an account
   money is posted to.
2. **Fiscal years:** add a year; it is cut into monthly periods. Years follow
   each other without a gap. The first year can be shorter than 12 months.

What can change later:

| Change | Allowed |
|---|---|
| Code, names, note, group it sits in (same type) | Always; written to the audit log |
| Type | Until it has journal entries or accounts inside it |
| Turn off | Always (a group: once everything inside it is off) |
| Delete an account | Until it has journal entries or accounts inside it |
| Delete a fiscal year | The first or last one, until something is posted in it |

## API

All under `/api/v1/gl`, Admin only, including reads.

| Method | Path | Purpose |
|---|---|---|
| GET | `/accounts` | The whole chart in tree order |
| POST | `/accounts` | Add an account |
| POST | `/accounts/template` | Fill an empty chart; body `{"template": "thai_sme"}` |
| PUT, DELETE | `/accounts/{id}` | Replace, delete |
| GET, POST | `/fiscal-years` | List with periods; add `{"start_date", "months", "name"}` |
| DELETE | `/fiscal-years/{id}` | Delete an unused year |
| GET | `/journal-entries` | Posted entries, paged; `date_from`, `date_to`, `account_id`, `search` |
| GET | `/journal-entries/{id}` | One entry with its lines |

## Posting (for GL1 and GL2)

`app/services/gl_posting_service.py` is the only code that writes the journal.

- `post_entry(...)` and `reverse_entry(...)` run in the caller's transaction and
  do not commit, so a document and its entry are saved together or not at all.
- Each entry gets the next `JV-YYYY-NNNN` number without gaps. The number
  counter stays locked until the commit, so post last in the transaction.
- `source_type` + `source_id` name the business event; the same event can't be
  posted twice.
- A posted entry is never edited. It is reversed by a second entry.

The database enforces the two rules that must never break, whatever writes to
it (triggers in migration `n01a00000001`):

- A posted entry and its lines can't be updated or deleted.
- At commit, debits equal credits and the total, and the date is inside an open
  period.

## Migration

`n01a00000001` (after `m01a00000001`) only adds tables. It creates no accounts.
The downgrade refuses once an account or an entry exists; restore the backup
taken before the upgrade instead.
