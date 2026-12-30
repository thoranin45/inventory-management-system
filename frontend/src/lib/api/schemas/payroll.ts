import { z } from "zod";

import type { AddressPartsValue } from "@/lib/thai-address";
import { apiEnvelope, decimalString, paginated } from "./common";
import type { PAYMENT_METHODS } from "./payments";

/**
 * The employee register and pay runs (/payroll, app/services/{employee,pay_run}_service.py).
 * Needs an admin who may see pay. The server works out every amount.
 */

export const payAccessSchema = z.object({
  can_see_pay: z.boolean(),
  /** nobody has the right yet, so this admin may take it */
  can_claim: z.boolean(),
  holders: z.array(z.string()),
});
export type PayAccess = z.infer<typeof payAccessSchema>;
export const payAccessEnvelope = apiEnvelope(payAccessSchema);

export const PAY_BASES = ["MONTHLY", "DAILY"] as const;
export type PayBasis = (typeof PAY_BASES)[number];
export const EMPLOYEE_KINDS = ["OWNER", "EMPLOYEE"] as const;
export type EmployeeKind = (typeof EMPLOYEE_KINDS)[number];

const rateSchema = z.object({
  id: z.number(),
  effective_from: z.string(),
  pay_basis: z.enum(PAY_BASES),
  amount: decimalString,
});

export const employeeRowSchema = z.object({
  id: z.number(),
  employee_code: z.string(),
  kind: z.enum(EMPLOYEE_KINDS),
  full_name: z.string(),
  nickname: z.string().nullable(),
  position: z.string().nullable(),
  start_date: z.string(),
  end_date: z.string().nullable(),
  is_active: z.boolean(),
  current_rate: rateSchema.nullable(),
});
export type EmployeeRow = z.infer<typeof employeeRowSchema>;
export const employeeListEnvelope = apiEnvelope(z.object({ items: z.array(employeeRowSchema) }));

export const employeeDetailSchema = employeeRowSchema.extend({
  title: z.string().nullable(),
  first_name: z.string(),
  last_name: z.string(),
  national_id: z.string().nullable(),
  phone: z.string().nullable(),
  /** as printed; the parts are what is typed */
  address: z.string().nullable(),
  address_parts: z.record(z.string(), z.string().nullable()).nullable(),
  bank_name: z.string().nullable(),
  bank_account_no: z.string().nullable(),
  user_id: z.number().nullable(),
  username: z.string().nullable(),
  /** employees only: insured under section 33 */
  sso_insured: z.boolean(),
  /** what they told the shop for tax; only what is claimed is here */
  tax_allowances: z.object({
    spouse: z.number(),
    children: z.number(),
    children_double: z.number(),
    parents: z.number(),
    disabled: z.number(),
    other_amount: decimalString,
  }).partial(),
  notes: z.string().nullable(),
  /** newest first */
  rates: z.array(rateSchema.extend({ can_remove: z.boolean(), can_correct: z.boolean() })),
  can_delete: z.boolean(),
  kind_locked: z.boolean(),
  payments: z.array(
    z.object({
      pay_run_id: z.number(),
      item_id: z.number(),
      run_number: z.string().nullable(),
      period_month: z.string(),
      pay_date: z.string().nullable(),
      gross: decimalString,
      net: decimalString,
    }),
  ),
});
export type EmployeeDetail = z.infer<typeof employeeDetailSchema>;
export type TaxAllowances = EmployeeDetail["tax_allowances"];
export type EmployeeRate = EmployeeDetail["rates"][number];
export const employeeDetailEnvelope = apiEnvelope(employeeDetailSchema);

/** What the form sends; the first rate goes only with a new person. */
export interface EmployeePayload {
  kind: EmployeeKind;
  title: string | null;
  first_name: string;
  last_name: string;
  nickname: string | null;
  national_id: string | null;
  position: string | null;
  start_date: string;
  end_date: string | null;
  phone: string | null;
  address_parts: Partial<AddressPartsValue> | null;
  bank_name: string | null;
  bank_account_no: string | null;
  user_id: number | null;
  sso_insured: boolean;
  tax_allowances: TaxAllowances;
  notes: string | null;
  pay_basis?: PayBasis;
  amount?: string;
}
export interface PayRatePayload {
  effective_from: string;
  pay_basis: PayBasis;
  amount: string;
}

export const PAY_RUN_STATUSES = ["DRAFT", "CONFIRMED", "PAID", "VOID"] as const;
export type PayRunStatus = (typeof PAY_RUN_STATUSES)[number];
export const PAY_RUN_FILTER_TABS = ["all", ...PAY_RUN_STATUSES] as const;

export const payRunRowSchema = z.object({
  id: z.number(),
  run_number: z.string().nullable(),
  status: z.enum(PAY_RUN_STATUSES),
  period_month: z.string(),
  headcount: z.number(),
  gross_total: decimalString,
  net_total: decimalString,
  /** decides the tax year of what is withheld */
  planned_pay_date: z.string(),
  pay_date: z.string().nullable(),
  method: z.string().nullable(),
  created_at: z.string().nullable(),
});
export type PayRunRow = z.infer<typeof payRunRowSchema>;
export const payRunListEnvelope = apiEnvelope(paginated(payRunRowSchema));

/** Overtime is worked out by the server from its hours; the others carry their amount. */
export const EXTRA_KINDS = ["OVERTIME", "ALLOWANCE", "BONUS", "ADVANCE", "DEDUCTION"] as const;
export type ExtraKind = (typeof EXTRA_KINDS)[number];
export const OVERTIME_TIMES = ["1", "1.5", "2", "3"] as const;
const extraSchema = z.object({
  kind: z.enum(EXTRA_KINDS),
  label: z.string().nullable(),
  hours: z.string().nullable(),
  multiplier: z.string().nullable(),
  amount: decimalString,
});
export type PayExtra = z.infer<typeof extraSchema>;

/** How the tax of an employee came about. */
const workingSchema = z.object({
  tax_year: z.number(),
  pays: z.number(),
  /** the last pay of the year, or of someone who leaves: settled on what was really paid */
  settle: z.boolean(),
  regular: decimalString,
  special: decimalString,
  allowances: decimalString,
  sso_year: decimalString,
  tax_regular: decimalString,
  year: z.object({ income: decimalString, expenses: decimalString, less: decimalString, net: decimalString, tax: decimalString }),
  before: z.object({ income: decimalString, special: decimalString, sso: decimalString, tax: decimalString, tax_special: decimalString }),
  sso_from: z.string(),
  sso_rate: z.string(),
  tax_from: z.string(),
});
export type TaxWorking = z.infer<typeof workingSchema>;

export const payRunItemSchema = z.object({
  id: z.number(),
  line_no: z.number(),
  employee_id: z.number(),
  employee_code: z.string(),
  full_name: z.string(),
  position: z.string().nullable(),
  bank_name: z.string().nullable(),
  bank_account_no: z.string().nullable(),
  kind: z.enum(EMPLOYEE_KINDS),
  pay_basis: z.enum(PAY_BASES),
  rate: decimalString,
  /** daily rate: days worked; monthly rate: days out of 30, null for the whole month */
  days: decimalString.nullable(),
  base_pay: decimalString,
  extras: z.array(extraSchema),
  gross: decimalString,
  sso_wage: decimalString,
  sso_employee: decimalString,
  sso_employer: decimalString,
  tax: decimalString,
  /** the part of it on overtime and bonus */
  tax_special: decimalString,
  other_deductions: decimalString,
  net: decimalString,
  working: workingSchema.nullable(),
});
export type PayRunItem = z.infer<typeof payRunItemSchema>;

export const payRunDetailSchema = payRunRowSchema.extend({
  reference: z.string().nullable(),
  notes: z.string().nullable(),
  void_reason: z.string().nullable(),
  created_by: z.string().nullish(),
  confirmed_at: z.string().nullable(),
  confirmed_by: z.string().nullish(),
  paid_at: z.string().nullable(),
  paid_by: z.string().nullish(),
  voided_at: z.string().nullable(),
  voided_by: z.string().nullish(),
  /** its entry in the books; null while the ledger does not know the run */
  ledger: z.object({ status: z.string(), journal_entry_id: z.number().nullable(), entry_number: z.string().nullable() }).nullable(),
  /** a draft with employees, and rates nobody has checked: it can't be confirmed */
  rates_unchecked: z.boolean(),
  sso_employee_total: decimalString,
  tax_total: decimalString,
  other_total: decimalString,
  /** what it does to the books; until it is paid, as if by bank transfer */
  entry_lines: z.array(z.object({ role: z.string(), debit: decimalString, credit: decimalString })),
  entry_total: decimalString,
  items: z.array(payRunItemSchema),
});
export type PayRunDetail = z.infer<typeof payRunDetailSchema>;
export const payRunDetailEnvelope = apiEnvelope(payRunDetailSchema);

export const candidatesSchema = z.object({
  period_month: z.string(),
  items: z.array(
    z.object({
      employee_id: z.number(),
      employee_code: z.string(),
      full_name: z.string(),
      kind: z.enum(EMPLOYEE_KINDS),
      position: z.string().nullable(),
      pay_basis: z.enum(PAY_BASES).nullable(),
      amount: decimalString.nullable(),
      problem: z.enum(["NOT_WORKING", "NO_RATE", "IN_ANOTHER_RUN"]).nullable(),
      run_number: z.string().nullable(),
    }),
  ),
});
export type Candidates = z.infer<typeof candidatesSchema>;
export const candidatesEnvelope = apiEnvelope(candidatesSchema);

/** One person of a draft, as it is saved. */
export interface PayRunLine {
  employee_id: number;
  days: string | null;
  extras: { kind: ExtraKind; label: string | null; hours?: string; multiplier?: string; amount?: string }[];
}
export interface PayRunChange {
  items: PayRunLine[];
  planned_pay_date: string;
  notes: string | null;
}

/** Social security and tax rates, each from a month on. */
const ssoRules = z.object({ rate: z.string(), min_base: decimalString, max_base: decimalString });
const taxRules = z.object({
  expense_percent: z.string(),
  expense_max: decimalString,
  personal: decimalString,
  spouse: decimalString,
  child: decimalString,
  child_double: decimalString,
  parent: decimalString,
  disabled: decimalString,
  brackets: z.array(z.object({ over: decimalString, percent: z.string() })),
});
export type SsoRules = z.infer<typeof ssoRules>;
export type TaxRules = z.infer<typeof taxRules>;
const ruleSet = z.object({
  id: z.number(),
  effective_from: z.string(),
  source: z.string().nullable(),
  checked_by_name: z.string().nullable(),
  checked_at: z.string().nullable(),
});
export const ruleSetSchema = z.discriminatedUnion("kind", [
  ruleSet.extend({ kind: z.literal("SSO"), data: ssoRules }),
  ruleSet.extend({ kind: z.literal("TAX"), data: taxRules }),
]);
export type RuleSet = z.infer<typeof ruleSetSchema>;
export const ruleSetsEnvelope = apiEnvelope(z.object({ items: z.array(ruleSetSchema) }));
export type RuleSetPayload = { effective_from: string; source: string | null } & ({ kind: "SSO"; sso: SsoRules } | { kind: "TAX"; tax: TaxRules });

export interface PayRunPayment {
  pay_date: string;
  method: (typeof PAYMENT_METHODS)[number];
  reference: string | null;
}

/** Forms for the tax and social security offices, and the yearly certificates (payroll_filing_service.py). */
export const filingSchema = z.object({
  form: z.enum(["PND1", "SSO", "PND1A", "CERT"]),
  /** first day of the month, or of the year */
  period: z.string(),
  employee_id: z.number().nullable(),
  due_on: z.string().nullable(),
  /** nothing more is expected in the month or year */
  over: z.boolean(),
  state: z.enum(["RUNNING", "READY", "LATE", "SENT", "CHANGED"]),
  headcount: z.number(),
  income_total: decimalString,
  amount_total: decimalString,
  problems: z.array(z.object({ code: z.enum(["SHOP_TAX_ID", "SHOP_ADDRESS", "NATIONAL_ID", "ADDRESS"]), employee_id: z.number().nullable(), name: z.string().nullable() })),
  /** what was sent in, with the totals of that day */
  filing: z.object({ id: z.number(), submitted_on: z.string(), reference: z.string().nullable(), income_total: decimalString, amount_total: decimalString }).nullable(),
  lines: z.array(
    z.object({
      employee_id: z.number(), employee_code: z.string(), full_name: z.string(), paid_on: z.string(), income: decimalString, tax: decimalString, sso_employee: decimalString,
      sso_employer: decimalString,
    }),
  ),
});
export type Filing = z.infer<typeof filingSchema>;
export type FilingState = Filing["state"];
export const filingsSchema = z.object({ year: z.number(), today: z.string(), items: z.array(filingSchema) });
export type Filings = z.infer<typeof filingsSchema>;
export const filingsEnvelope = apiEnvelope(filingsSchema);
export interface FilingPayload {
  form: Filing["form"];
  period: string;
  employee_id: number | null;
  submitted_on: string;
  reference: string | null;
  expected_total: string;
}
