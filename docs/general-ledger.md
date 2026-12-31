# General ledger (GL)

IMS keeps its own general ledger, built in steps (Owner decision, 19 December
2026). It starts general so that an accountant can fit it to the business
later without code changes.

| Step | What it adds | State |
|---|---|---|
| GL0 | Chart of accounts, fiscal years and periods, journal tables, posting service | this document |
| GL1 | Posting rules an admin can edit; entries posted from every document that changes the accounts; the journal page | this document |
| GL2 | Manual entries, opening balances, closing a period | this document |
| GL3 | Profit and loss, balance sheet, trial balance, account ledger, VAT and withholding tax reports, Excel | this document |
| Easy use | Money in and out in plain words, the owner summary, explanations of accounting words and the month-end steps, for people who don't know debit and credit | this document |

Automatic posting is **off** until an admin turns it on. While it is off,
documents work as before and the journal stays empty.

The account names, codes, tax accounts and suggested posting rules have
**not** been checked by an accountant.

## Setting it up

Page **Settings > Accounting setup** (`/accounting-setup`, Admin only).

1. **Chart of accounts:** start from the template (85 accounts for a small Thai
   trading company) or add accounts by hand. The template only fills an empty
   chart. An account can be a *group* (it holds other accounts) or an account
   money is posted to.
2. **Fiscal years:** add a year; it is cut into monthly periods. Years follow
   each other without a gap. The first year can be shorter than 12 months.
3. **Posting rules:** choose the account of each rule (one button fills in the
   template's accounts), choose the start date and turn posting on. Every rule
   needs an account and a fiscal year must cover the start date.
4. **Journal** (`/journal`, under Reports): if documents were made since the
   start date, the page offers to post them.
5. **Opening balances:** enter what each account held at the start of the start
   date (see below). Until then, receipts for older invoices make trade
   receivables negative, and likewise for payables and goods.

What can change later:

| Change | Allowed |
|---|---|
| Code, names, note, group it sits in (same type) | Always; written to the audit log |
| Type | Until it has journal entries or accounts inside it |
| Turn off | Always (a group: once everything inside it is off) |
| Delete an account | Until it has journal entries or accounts inside it |
| Delete a fiscal year | The first or last one, until something is posted in it |
| Turn off, delete or make a group of an account a posting rule uses | After that rule uses another account |
| Account of a posting rule | Always; entries already posted keep their accounts |
| Start date of automatic posting | Until the first document has been posted, and not while there are opening balances |
| Turn automatic posting off and on | Always; documents made in between are offered on the journal page |
| Opening balances | Until the period of the start date is closed |
| A posted entry | Never; one made by hand can be reversed once |
| A closed period | It can be reopened, with a reason |

## What each document posts

Amounts come from the saved document. Rule names are in `gl_rules.py`.

| Document | Dated | Debit | Credit |
|---|---|---|---|
| Invoice issued | Issue date | Trade receivables | Sales, service income, delivery income, output VAT |
| Adjustment note issued | Issue date | Sales returns and discounts, output VAT | Trade receivables |
| Refund at the counter | Day given back | Trade receivables | Cash or bank |
| Receipt | Date received | Cash, bank, cheque or other; tax withheld by customers | Trade receivables, per invoice |
| Goods received from a PO | Day received | Inventory at the PO price | Goods received, not billed yet |
| Supplier bill issued | Bill date | Goods received, not billed yet (at the PO price); other lines, each to its own expense category (see [payables](payables.md)); input VAT | Trade payables |
| Payment voucher | Date paid | Trade payables, per bill | Cash, bank, cheque or other; tax withheld from suppliers |
| Pay run ([payroll](payroll.md)) | Date paid | Owner's drawings for the owner's part; wages and the shop's social security for employees | Cash, bank, cheque or other; social security and tax owed; advances and other deductions |
| Order shipped | Day shipped | Cost of sales at the cost frozen on the order | Inventory |
| Sales return | Day returned | Inventory | Cost of sales, at the same frozen cost |
| Stock adjustment approved | Day approved | Inventory or stock adjustments | Stock adjustments or inventory |
| Stock in by hand | Day received | Inventory | Goods received without a PO |
| Stock out by hand | Day issued | Goods issued by hand | Inventory |
| Opening stock import | Day imported | Inventory | Opening stock (one entry for the file) |

- **Void:** a second entry with the sides swapped, dated the day of the void.
- **Before the start date:** the document is not posted (it belongs in the
  opening balances). If it is voided after the start date, the void alone is
  posted (`INVOICE_VOID` and so on).
- **Delivery and service lines** on an invoice go to their own income accounts
  (template 4104 and 4102). The amount before VAT is split by line kind; a satang
  left over by rounding goes to the largest. Adjustment notes for any line go to
  sales returns and discounts.
- **Supplier bill:** a price other than the PO's, and discounts, go to purchase
  price differences. Products on a bill without a PO go to goods received
  without a PO, which also takes the credit when they are stocked in by hand.
- **VAT on a supplier bill** is input VAT only while the company profile says
  VAT-registered; otherwise it goes to VAT that can't be claimed.
- Quotations, orders, billing notes and transfers between our own warehouses
  post nothing.

A document never fails because the ledger isn't ready. If its entry can't be
posted (a rule without an account, an account that is off, no fiscal year, a
closed period), the document is saved and waits on the journal page with the
reason. Its amounts are fixed at that moment; posting it again only looks up
the accounts again.

## Entries made by hand

**New entry** on the journal page, for what no document covers: rent, salaries,
depreciation, bank fees, corrections.

- 2 to 1,000 lines; each is a debit or a credit, and both sides are equal. The
  date is in an open period and not before the opening balances.
- It is posted at once; there is no saved draft.
- To correct one, reverse it (date and reason) and enter it again; **Copy to a
  new entry** starts from its lines.
- The entry of a document can't be reversed here: void the document instead.
- The page sends one `Idempotency-Key` per opened form, so a double click or a
  retry after a lost answer gives the same entry.
- Photos and PDFs can be kept with it (`docs/attachments.md`).
- It can be matched with money on a bank statement (`docs/bank-statements.md`).

## Money in and out

**Reports → Money in and out** (`/money`, admin only) is for people who don't
know debit and credit. They choose what the money was for ("Pay rent"), type the
amount and choose the cash or bank account. The page shows in one sentence what
will be saved, and the two lines behind it for anyone who wants to see them.

| Choice | Debit | Credit |
|---|---|---|
| Money out | what it was for | cash or bank account |
| Money in | cash or bank account | where it came from |
| Move money | the account it went to | the account it came from |

It posts an ordinary manual entry, so everything above applies: it needs an open
period, it can't be edited, and it is undone by reversing it.

The choices are a list under **Settings → Accounting setup → Money in and out**.
Each one is a name and an account, so an accountant can point "Pay rent" at
another account or add a line without a code change.

- The template chart brings 34 suggested entries. **Add suggested entries** adds
  those that are missing to a chart made before, where the account codes match.
- The cash and bank accounts are marked in the chart (**Cash or bank account**).
  Only an asset account that is not a group can be marked.
- An account on the list can't be deleted, turned off, made a group or marked as
  cash or bank until the entry is changed.
- Receivables, payables, goods received and inventory can't be on the list:
  documents keep them.
- Bills with VAT or withholding tax belong in a supplier bill. The tax reports
  count documents, so they miss tax paid through this page.

Wages, social security and payroll tax count as costs **when they are paid**:
enter the wages actually paid, and the whole amount sent to social security and
the Revenue Department. The total cost is right, but it can fall a month later
than with payroll entries, and what is still owed at month end is not shown.

## Owner summary

**Reports → Owner summary** (`/owner-summary`, admin only) answers four
questions on one page. It has no figures of its own: each card reads a report
that already exists and links to it.

| Question | Answer | Read from |
|---|---|---|
| How much profit this month? | Income less costs from the 1st up to today, beside all of last month and the fiscal year so far | profit and loss |
| How much money is left? | Today's balance of every account marked **Cash or bank account**, and their sum | balance sheet |
| Who owes us? | Unpaid invoices, how much is overdue, and the five largest customers | AR aging |
| Whom do we owe? | Unpaid supplier bills, how much is overdue, and the five largest suppliers | AP aging |

- The notice at the top is the same as on the reports: posting is off, documents
  are missing, or there are no opening balances. When nothing has been posted the
  first two cards say so instead of showing zero.
- The first two come from the ledger, the last two from the documents. Amounts
  owed from before the system was in use are in the opening balances only, so
  they are not in the last two.
- Taxes, wages and loans still to be paid are not in "whom do we owe". They are
  in the balance sheet.

## Explanations of accounting words

A question mark next to a word opens one or two plain sentences and an example.
It is on the reports, the lines of an entry and the form for entries made by
hand. The texts are in the `terms` section of the two dictionaries
(`frontend/src/lib/i18n/dictionaries/`); no accountant has checked them yet. To
add a word, add it to `TERMS` in `components/gl/help.tsx` and to both
dictionaries.

## Opening balances

One entry dated the start date of posting (tab **Opening balances** in the
accounting setup). Posting itself can still be off.

**Work out from documents** fills in what the system knows, exactly the
documents that automatic posting leaves out:

| Line | From |
|---|---|
| Trade receivables, per customer | Invoices, adjustment notes and receipts dated before the start date and still in force on it |
| Trade payables, per supplier | Supplier bills and payment vouchers, the same way |
| Goods received, not billed yet, per supplier | Goods received from a PO before the start date, less what was billed |
| Inventory | The value of the stock now, less what was posted to inventory since the start date |

The user adds the rest: cash, bank, tax, assets, loans, capital, and income and
expenses so far when the ledger starts in the middle of a year. **Add the
difference as a line** puts what is left on the account of the opening stock
rule.

- The inventory line is exact once posting is on and every document since the
  start date is posted; the page says so when it isn't. Goods without a known
  cost are left out.
- Saving again reverses the old entry and posts the new one together. A save
  based on balances someone else has changed in the meantime is refused.
- Nothing can be dated before the opening balances while they exist.

## Closing periods

**Reports → Month-end close** (`/month-end`, admin only) takes one month at a
time, the oldest open one first. **Close periods** on the *Fiscal years* tab
opens the same page; reopening is on that tab. Nothing can be posted in a closed
period, so figures already reported or filed stay the same.

| Step | Checked by | Stops the closing |
|---|---|---|
| 1. Every document is in the ledger | the system | yes; only a warning when posting is off |
| 2. Opening balances are entered | the system | no |
| 3. The cost of goods sold is known | the system | no |
| 4. Money in and out is recorded | a person | no |
| 5. The money matches (shows each cash and bank balance at the end of the month) | a person | no |
| 6. Profit and loss makes sense | a person | no |
| 7. Taxes match the papers | a person | no |
| 8. The accountant has seen it | a person | no |

The ticks of steps 4 to 8 are a reminder: they are kept in the browser, not in
the database, and are gone once the month is closed.

- Closing a period closes every open one before it; reopening one reopens every
  closed one after it. The closed periods are always the oldest ones.
- A period can't close before it has ended, while a document in it waits, or
  while one was never recorded.
- The page warns, without stopping, about goods without a cost, posting that is
  off and missing opening balances.
- Voiding a document of a closed period works as before: the reversal is dated
  the day of the void.
- A document recorded late, with a date in a closed period, waits on the journal
  page. Reopen the period, or choose **Post in an open period** and a later
  date; the document keeps its own date.
- The audit log keeps who closed or reopened what, when, and the reason.
- A year needs no closing entry. The reports bring the profit of earlier years
  forward (see [Reports](#reports)).

## Reports

**Reports → Accounting reports** (`/accounting-reports`, admin only) has six
tabs and one Excel button. Nothing is stored: every figure is worked out from
the posted entries or the documents when the page opens.

| Tab | Shows | Counted from |
|---|---|---|
| Profit and loss | Income, expenses, gross and net profit; the period and the year so far | ledger |
| Balance sheet | Assets, liabilities and equity on the last day of the period | ledger |
| Trial balance | Every account: brought forward, debit and credit in the period, balance | ledger |
| Account ledger | One account line by line with the balance after each | ledger |
| VAT | Sales and purchase VAT, document by document, and what is payable | documents |
| Withholding tax | Tax withheld from suppliers (PND 3 / PND 53) and tax customers withheld from us | documents |

The period:

- Both dates or neither. Without dates it is this month up to today.
- At most one year. The ledger reports also need it to lie inside one fiscal
  year; the two tax reports may cross years.

The ledger reports:

- **Opening balances** are always brought forward, even in the month they are
  dated in. In profit and loss they count in the year so far, not in the
  period.
- **Earlier years' profit** is one computed line in the trial balance and the
  balance sheet, because no year-end entry is posted. Income and expense
  accounts start each fiscal year from zero.
- **A reversal** counts on its own date, so a corrected month keeps the figures
  it had.
- **Gross profit** is the group that holds the sales account less the group that
  holds the cost of sales account, following the posting rules. It is left out
  when either account is not inside such a group.
- A notice says when automatic posting is off, when there are no opening
  balances, and how many documents up to the end of the period are not in the
  ledger.

The VAT report:

- **Sales** count when the company was VAT registered on the invoice itself
  (the copy of the seller kept with the invoice). Adjustment notes count below
  zero.
- **Purchases** count when the bill was posted with VAT to claim back; a bill
  that was never posted follows today's company profile. VAT that cannot be
  claimed is only given as a count and a sum.
- **A void** in the month of the document leaves it in the list with zero. A
  void in a later month leaves that month as it was and takes the amount off in
  the month of the void.
- For whole months the ledger covers, the page says when the VAT accounts moved
  by another amount than the documents.

The withholding tax report guesses the form from the tax ID: PND 53 when it
starts with 0 (a company), PND 3 otherwise, and no form without a tax ID. Vouchers
and receipts voided in the month they were made are left out.

**Export Excel** writes everything for the period in one file: cover, trial
balance, profit and loss, balance sheet, general ledger (every account), sales
VAT, purchase VAT and withholding tax. It is refused above 50,000 ledger lines;
choose a shorter period then.

## Known limits


- **Unknown cost:** goods without a cost are left out of the entry and listed
  under *Cost unknown*. If they are later shipped at a cost, inventory in the
  ledger ends up too low by that amount.
- **Moving average cost:** a return comes back at its frozen cost, while the
  product's average has moved on, so the inventory account can drift slightly
  from quantity × average cost.
- **Manual stock and adjustments posted afterwards** use the cost of the day
  they are posted (`cost_note = ESTIMATED`); the cost of their own day is not
  kept.
- **Price differences** go to profit and loss, not into the cost of the goods.
  Billing one PO line in several parts can leave a rounding difference of a few
  satang on goods received, not billed yet.
- **Timing:** sales post when the invoice is issued and cost of sales when the
  order ships, so they can fall in different periods.
- **Opening balances from documents** count what was in force on the morning of
  the start date. A document entered later with an earlier date is in neither
  the ledger nor the saved balances: work them out again.

- **Tax reports** are working papers, not the forms to file. The month of a
  void, adjustment notes that lower output VAT, and PND 3 or PND 53 from the tax
  ID are assumptions for the accountant to confirm.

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
| GET | `/journal-entries` | Posted entries, paged; `date_from`, `date_to`, `account_id`, `source_type`, `search` |
| GET | `/journal-entries/{id}` | One entry with its lines |
| POST | `/journal-entries` | Post an entry made by hand; needs an `Idempotency-Key` header |
| POST | `/journal-entries/{id}/reverse` | Reverse one made by hand; `{"entry_date", "reason"}` |
| GET, POST | `/quick-entries` | The list of Money in and out; add `{"direction", "name_th", "name_en", "account_id"}` |
| PUT, DELETE | `/quick-entries/{id}` | Replace, delete |
| POST | `/quick-entries/suggested` | Add the suggested entries that are missing |
| GET, PUT | `/opening-balances` | Read; replace as a whole with `{"replaces_entry_id", "lines"}` |
| DELETE | `/opening-balances/{entry_id}` | Reverse them |
| GET | `/opening-balances/suggestion` | What the documents left at the start date |
| GET | `/periods/{id}/close-check` | Which periods would close, and what stops it |
| POST | `/periods/{id}/close` | Close it and every open one before it |
| POST | `/periods/{id}/reopen` | Reopen it and every closed one after it; `{"reason"}` |
| GET | `/posting-setup` | The switch, the start date and every rule with its account |
| PUT | `/posting-setup/settings` | `{"enabled", "start_date"}` |
| PUT | `/posting-setup/rules/{role}` | `{"account_id"}` |
| POST | `/posting-setup/default-rules` | Give rules without an account the template's account |
| GET | `/postings` | Documents that wait (`show=waiting`) or miss a cost (`show=cost_missing`) |
| GET | `/postings/status` | How many documents wait or were never recorded |
| POST | `/postings/{id}/move` | Post a document whose period is closed on a later date; `{"entry_date"}` |
| POST | `/postings/run` | Post up to 100 of them; repeat with the returned `started_at` until `remaining` is 0 |
| GET | `/documents/{source_type}/{id}` | The entries of one document |
| GET | `/reports/trial-balance` | `date_from`, `date_to` |
| GET | `/reports/profit-and-loss` | `date_from`, `date_to` |
| GET | `/reports/balance-sheet` | `as_of` |
| GET | `/reports/ledger` | One account, paged; `account_id`, `date_from`, `date_to` |
| GET | `/reports/vat` | `date_from`, `date_to` |
| GET | `/reports/withholding-tax` | `date_from`, `date_to` |
| GET | `/reports/export` | All of them as `.xlsx`; `date_from`, `date_to`, `lang` (`en` or `th`) |

## How documents are posted (GL1)

- `gl_document_lines.py` turns a saved document into amounts per rule, and
  knows how to find the documents that should be posted. To post a new kind of
  document, add it to `SOURCES` there and call `document_recorded` (and
  `document_voided`) from its service.
- `gl_document_posting.py` keeps one `gl_postings` row per document, written in
  the document's own transaction, and posts it through `post_entry`. The calls
  are the last step of each service, because the JV counter stays locked until
  the commit.
- `/postings/run` uses one transaction per document and locks the document
  first, so it can run while people work and never posts a document twice.

## Posting service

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

`n01a00000001` (GL0, after `m01a00000001`) only adds tables. It creates no
accounts. The downgrade refuses once an account or an entry exists; restore the
backup taken before the upgrade instead.

`o01a00000001` (GL1) adds the posting rules, the switch and one row per posted
document. It posts nothing. The downgrade refuses once a document has a row.

GL2 and GL3 have no migration.

`p01a00000001` (Money in and out) adds `gl_accounts.is_money`, false for every
account, and the empty table `gl_quick_entries`. The downgrade drops both; no
entry depends on them.
