import { z } from "zod";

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
  address: z.string().nullable(),
  bank_name: z.string().nullable(),
  bank_account_no: z.string().nullable(),
  user_id: z.number().nullable(),
  username: z.string().nullable(),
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
  address: string | null;
  bank_name: string | null;
  bank_account_no: string | null;
  user_id: number | null;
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
  pay_date: z.string().nullable(),
  method: z.string().nullable(),
  created_at: z.string().nullable(),
});
export type PayRunRow = z.infer<typeof payRunRowSchema>;
export const payRunListEnvelope = apiEnvelope(paginated(payRunRowSchema));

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
  gross: decimalString,
  net: decimalString,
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
  drawings_total: decimalString,
  wages_total: decimalString,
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
      problem: z.enum(["STAFF_NOT_READY", "NOT_WORKING", "NO_RATE", "IN_ANOTHER_RUN"]).nullable(),
      run_number: z.string().nullable(),
    }),
  ),
});
export type Candidates = z.infer<typeof candidatesSchema>;
export const candidatesEnvelope = apiEnvelope(candidatesSchema);

export interface PayRunPayment {
  pay_date: string;
  method: (typeof PAYMENT_METHODS)[number];
  reference: string | null;
}
