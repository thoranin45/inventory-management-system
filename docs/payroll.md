# Employees and pay runs

The owner of a sole proprietor's shop and its employees are in one register and are paid in the
same way: one pay run a month, one slip each. What differs is what the pay *is*.

| | Owner | Employee |
|---|---|---|
| In the books | Owner's drawings (3004, equity) | Salaries and wages (5201, a cost) |
| Social security, tax withheld | None | Not worked out yet, so employees **can't be paid yet** |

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
- A monthly rate pays the whole month. For part of one: `rate x days / 30`. A daily rate:
  `rate x days`. Rounded half up to 0.01.
- Paid while automatic posting is off: the entry is made when posting is turned on, like every
  other document.

## Migration zk1a00000001

New tables `employees`, `employee_pay_rates`, `pay_runs`, `pay_run_items` and the column
`users.can_see_pay` (false for everybody). In a chart made from the template it also adds account
3004, points the two "owner" everyday entries of the money page at it (they went to 1112, other
receivables, and so never lowered the owner's equity) and fills in the two new posting rules.
Entries already posted are not changed. The downgrade refuses once anyone is in the register.

## Known limits

- Employees can be registered but not paid.
- A pay run can't be matched with a bank transaction yet: mark the transaction as needing no
  document and give the run's number as the reason.
