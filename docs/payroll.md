# Employees and pay runs

The owner of a sole proprietor's shop and its employees are in one register and are paid in the
same way: one pay run a month, one slip each. What differs is what the pay *is*.

| | Owner | Employee |
|---|---|---|
| In the books | Owner's drawings (3004, equity) | Salaries and wages (5201, a cost) |
| Social security, tax withheld | None | Worked out for every pay (below) |

Why the owner is not an employee of their own shop: what a taxpayer pays themselves is not a
deductible cost (Revenue Code s. 65 ter (3) and (13), applied to individuals by Royal Decree 11
s. 8), and the Social Security Act s. 5 defines an employee as someone who works *for* an
employer. No ruling was found that says so in one sentence; the accountant should confirm it.
The owner's slip says that it is not proof of income from employment.

## Who may see it

`users.can_see_pay`, for admins only, read on every request. It gives everything under
`/api/v1/payroll`.

- After the migration nobody has it. The first admin who asks takes it
  (`POST /payroll/access/claim`); **the owner should be the first to open the page**.
- After that only someone who has it can give or take it (Users page). An admin without it
  can't change, turn off or reset the password of one who has it.
- The audit log says what was done and to whom, never an amount or an ID number, because every
  admin reads it. The journal shows the total of a run to every admin, without names.

## Register

- A rate counts from a month on (`employee_pay_rates`), by the month or by the day. A raise is
  a new rate, so earlier slips keep theirs. A rate can be corrected until a confirmed or paid
  run used it, and removed until any run did.
- Someone who was in a pay run can't be deleted; their last day of work is filled in.
- One owner. Owner or employee can't change while a confirmed or paid run has the person.

## Pay run (PAY-YYYY-NNNN)

`DRAFT -> CONFIRMED -> PAID`, and `VOID` from any of them once it has a number.

- A draft follows the register: every change there works its lines out again.
- Confirming gives the number and copies names, positions, bank accounts and the shop's details,
  so later changes don't reach the slips. Before it is paid it can go back to draft.
- Paying records the day and method and posts the entry. **The system sends no money.** Confirm
  and pay send the total the page showed; if it has changed, the server answers 409.
- One person is paid once for a month. A second run of the month can hold only those the first
  left out; voiding a run frees them.
- Every draft has a day it is planned to be paid. It decides the tax year of what is withheld, so
  a run can't be paid in another year than planned; take it back and change the day.
- A monthly rate pays the whole month. For part of one: `rate x days / 30`. A daily rate:
  `rate x days`. Rounded half up to 0.01.
- Paid while automatic posting is off: the entry is made when posting is turned on, like every
  other document.

## What is withheld from employees

`app/services/payroll_rules.py` is the arithmetic alone; `tests/test_payroll_rules.py` holds the
worked examples of the Revenue Department it was checked against. The page shows the working of
every employee's tax ("How").

**Social security (section 33).** The wage of the month, at least and at most the bases of the rate
set, times the rate; from 50 satang up it is a whole baht, below it is dropped. The shop adds the
same amount. Overtime and bonus are not wages for this; a regular allowance is. Someone the law
leaves out is marked "not insured".

**Income tax** (Revenue Department order Por. 96/2543):

1. Regular income of this pay x the pays of the tax year, less expenses, allowances and social
   security, gives the tax of the year. Divided by the pays, satang below 0.01 dropped.
2. Overtime and bonus are added on top; the whole difference in the year's tax is withheld at once.
3. The last pay of the year (planned in December), or of the last month of someone who leaves, goes
   by what was really paid in the year and withholds what is missing. It never gives money back:
   the employee claims that on their own return.

Allowances are what the employee told the shop on form L.Y.01. The personal one is always counted.

**Extras of a pay:** overtime (hours x hourly pay x 1, 1.5, 2 or 3; hourly pay = monthly / 30 / 8 or
daily / 8), regular allowance, bonus, advance taken back, other deduction. Nobody can end below 0.
The system does not check the limits of labour law on deductions (s. 76, 77).

### Rates, and who checked them

`payroll_rule_sets` holds the rates, each set from a month on (`/payroll/rates`). **A run with
employees can't be confirmed until someone's name is recorded as having checked both sets it
uses.** Correcting a set takes the check away. Confirmed runs keep their amounts; drafts are worked
out again. A run with only the owner needs no check.

The migration brings: social security 5% each on 1,650 to 17,500 baht from January 2026, 20,000 from
2029 and 23,000 from 2032; and the tax rates and allowances for 2026. The social security figures
were read in a news report, **not in the Royal Gazette**; the source is shown beside each set.

## Forms for the tax and social security offices

`/payroll/filings` (`payroll_filing_service.py`) works the forms out from the pay runs that were paid.
**The system sends nothing in**: someone does, and then records the day and the reference here. The
owner is in none of them.

| Form | What it counts | Due | File |
|---|---|---|---|
| PND 1 | Paid in the month, by the day of payment | 7th of the next month | Text, Revenue Department format V2 |
| SSO 1-10 | Wages of the month worked, insured people only, without overtime and bonus | 15th of the month after it was withheld | Excel for the employers' site |
| PND 1 Kor | Everyone paid in the year | End of February | Text, as PND 1 |
| 50 bis | One certificate a person a year, two copies in one PDF, to print and sign | 15 February, or a month after leaving | PDF |

- A due day of a form on a Saturday or Sunday moves to Monday. Public holidays are not known, and the
  longer time for sending in online is not counted.
- The bell shows how many are due within 7 days, late or changed, only to someone who may see pay.
- What was sent in is kept with its totals. When a run is voided or paid afterwards the form says
  "changed since", and it can be recorded again. A month or year can be recorded only once it is over.
- A file is refused (409) while something it needs is missing: the shop's tax ID, an ID card number, or
  for PND 1 Kor the district, province and postal code. The page names what and links to where.
- Before the year is over (or the person has left) the certificate carries the "draft" mark.

**Where the formats come from**

- PND 1 and PND 1 Kor: *Format PND1 V2* of 10 June 2025, <https://www.rd.go.th/63724.html>. Two fields
  are our reading, because the document doesn't settle them for this case: `USER_ID` holds the shop's
  tax ID, and the tax rate is `0.00` because the tax is progressive. `/` is not allowed in the file, so
  "99/1" is written "99-1". The free line of an address ("more details") has no field and is left out.
  Check the first file with the department's own program before it is sent in.
- SSO 1-10: the columns are those in a municipality's published manual for the e-Service; the office's
  own document could not be opened. Check the first file on the site before it is sent in.
- 50 bis: the text of the form in the Director-General's Notification on Income Tax (no. 100),
  <https://rd.go.th/2914.html>. The number is the Buddhist year and the employee's code.

## In the books

One entry when the run is paid, with totals only and no names:

| | Debit | Credit |
|---|---|---|
| Owner's pay | Owner's drawings 3004 | |
| Employees' earnings | Salaries and wages 5201 | |
| The shop's social security | 5202 | |
| Social security, both shares | | 2114 |
| Tax withheld | | Tax withheld from employees 2116 |
| Advances taken back | | 1112 |
| Other deductions | | 2103 |
| Paid out | | Cash, bank, cheque or other |

Sending the money to the offices is an everyday entry of the money page ("PND 1", "social
security"); it clears 2116 and 2114. Employees are paid with a pay run, **not** with the everyday
entry for salaries: both together would count the cost twice.

## Migration zk1a00000001

New tables `employees`, `employee_pay_rates`, `pay_runs`, `pay_run_items` and the column
`users.can_see_pay` (false for everybody). In a chart made from the template it also adds account
3004, points the two "owner" everyday entries of the money page at it (they went to 1112, other
receivables, and so never lowered the owner's equity) and fills in the two new posting rules.
Entries already posted are not changed. The downgrade refuses once anyone is in the register.

## Migration zl1a00000001

New table `payroll_rule_sets` with the rates above, and columns for what is withheld. In a chart made
from the template it adds account 2116, fills in the new posting rules and points the everyday
entries for PND 1 and social security at what is owed (they went to costs). Entries already posted
are not changed. The downgrade refuses once an employee was in a pay run.

## Migration zm1a00000001

New table `payroll_filings` and the column `employees.address_parts`; an address already written
becomes the "more details" line of its parts. The downgrade refuses once a form was recorded as sent in.

## Known limits

- One branch: SSO 1-10 is for the head office (`000000`), and the number of the shop's social security
  account is not kept. No supplementary PND 1 file: its number is always `00`.
- Whether a month in which no tax was withheld needs a PND 1 is for the accountant to say.

- Tax is right only if the whole tax year is in the system. For someone paid elsewhere, or outside
  the system, earlier in the year, it counts too little income: start with January's pay.
- No provident fund, leave, time clock or bank file. No refund of tax withheld too much.
- A pay run can't be matched with a bank transaction yet: mark the transaction as needing no
  document and give the run's number as the reason.
