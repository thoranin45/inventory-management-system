# Bank statements (I6)

Import the bank's own export file, then say which receipt, payment voucher or
accounting entry each amount belongs to. Admin only: **Reports > Bank
transactions**.

Nothing here talks to a bank. There is no API key, no login and no money moved;
the only input is a file that an admin downloaded.

## Importing a file

1. Add the company's bank account once: a name, the last 3 or 4 digits if you
   like, and its account in the chart of accounts. Later changes are made under
   **Settings → Bank accounts** (`/settings/bank-accounts`).
2. Download the statement as **Excel (.xlsx) or CSV** from the bank and choose
   it. PDF and old `.xls` files are refused with a hint.
3. Check the sample. The columns are found by their names; *Change columns*
   corrects them, and the choice is remembered for that account.
4. Import. Rows that an earlier file already brought are left out, so files may
   overlap: importing the same week twice adds nothing.

What stops a wrong import:

- **Balance check.** When every row has a balance, each one must follow from the
  one before. Swapped columns break that on every row. A break needs a person's
  tick before importing.
- A dated row whose amount, date or direction can't be read stops the import.
  Nothing is guessed. Rows left out (opening balance, totals) are listed.
- An amount column without a sign takes its direction from the balance, else
  from the row's own words (DR/CR, deposit, withdrawal), else it is a problem.

A file can be removed again while none of its transactions is matched or marked.

## Matching

The amount decides, **to the satang**. Names, document numbers and dates only
order the suggestions and say why.

| Suggested | What the button does |
|---|---|
| A receipt, voucher or manual entry that exists already | Matches the two |
| Unpaid invoices or bills that add up to the amount | Opens the usual form with the day and amount of the bank; saving matches them |
| Nothing fits | Choose the customer or supplier, record other income or cost, move money between our accounts, or say that no document is needed and why |

- **Automatic matching** (after each import, or with the button) uses only
  documents that already exist, only when exactly one document and one
  transaction have that amount, and only up to one day apart. A numbered
  document is never created without a person.
- One transaction belongs to one document. A receipt may cover several invoices.
- Receipts and vouchers paid in cash are never matched.
- Voiding a receipt or voucher, or reversing an entry, opens its bank
  transaction again. Undoing a match leaves the document as it is.
- Matching posts nothing. Receipts, vouchers and entries post as they always do.

## What is kept

- The date, time, amount, balance and the text columns that were chosen. The
  text usually holds the payer's name: it is personal data, seen by admins only.
- **Not** the file, and not the account number (last 3 or 4 digits at most).
- Every import, removal, match and "no document needed" is in the audit log.

## Known limits

- A payment that differs by a bank fee, a rounding or an overpayment has no
  exact answer: a person records the document and the difference.
- One transfer that pays documents of two customers can't be split.
- Receipts and vouchers by transfer post to the one account of the
  `BANK_TRANSFER` posting rule, whichever bank account the money used. With two
  bank accounts, move the difference with a manual entry until there is a rule
  for each.
- A row counts as already imported when its day, direction, amount and balance
  are the same (its text instead, when there is no balance column). Rows alike
  within one file are counted, so two stay two; only a later file that starts
  between two such rows can miss one. Export whole days.
- Without a balance column, choosing other text columns for the same account
  makes old rows look new. The preview shows how many are new before saving.
- Tested with made-up files in several layouts, **not yet with a real K BIZ
  export**.
