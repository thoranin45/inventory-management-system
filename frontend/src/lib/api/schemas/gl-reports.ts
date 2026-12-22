import { z } from "zod";

import { decimalString, paginationMeta } from "./common";
import { ACCOUNT_TYPES } from "./gl";

/** GL3: the reports read from the ledger, and the two tax reports read from the documents. */

const accountSchema = z.object({
  id: z.number(),
  code: z.string(),
  name_th: z.string(),
  name_en: z.string().nullable(),
  account_type: z.enum(ACCOUNT_TYPES),
});
const rowSchema = accountSchema.extend({ level: z.number(), is_group: z.boolean() });

const basisSchema = z.object({
  posting_enabled: z.boolean(),
  opening_balances: z.boolean(),
  /** documents up to the end of the period that are not in the ledger */
  missing_documents: z.number(),
});
export type ReportBasis = z.infer<typeof basisSchema>;

const sixAmountsSchema = z.object({
  brought_debit: decimalString,
  brought_credit: decimalString,
  debit: decimalString,
  credit: decimalString,
  closing_debit: decimalString,
  closing_credit: decimalString,
});
export type TrialBalanceAmounts = z.infer<typeof sixAmountsSchema>;

export const trialBalanceSchema = z.object({
  date_from: z.string(),
  date_to: z.string(),
  rows: z.array(rowSchema.merge(sixAmountsSchema)),
  /** the profit of the years before this one; no entry books it, so it is a line of its own */
  earlier_profit: sixAmountsSchema.nullable(),
  totals: sixAmountsSchema,
  basis: basisSchema,
});
export type TrialBalance = z.infer<typeof trialBalanceSchema>;

const twoAmountsSchema = z.object({ period: decimalString, year: decimalString });
const profitSectionSchema = z.object({ rows: z.array(rowSchema.merge(twoAmountsSchema)), total: twoAmountsSchema });
export type ProfitSection = z.infer<typeof profitSectionSchema>;

export const profitAndLossSchema = z.object({
  date_from: z.string(),
  date_to: z.string(),
  year_start: z.string(),
  revenue: profitSectionSchema,
  expense: profitSectionSchema,
  /** null when sales or cost of sales has no group of its own in the chart */
  gross_profit: twoAmountsSchema.extend({ sales_code: z.string(), cost_code: z.string() }).nullable(),
  net_profit: twoAmountsSchema,
  basis: basisSchema,
});
export type ProfitAndLoss = z.infer<typeof profitAndLossSchema>;

const balanceSectionSchema = z.object({ rows: z.array(rowSchema.extend({ amount: decimalString })), total: decimalString });
export type BalanceSection = z.infer<typeof balanceSectionSchema>;

export const balanceSheetSchema = z.object({
  as_of: z.string(),
  year_start: z.string(),
  asset: balanceSectionSchema,
  liability: balanceSectionSchema,
  equity: balanceSectionSchema,
  earlier_profit: decimalString,
  current_profit: decimalString,
  liabilities_and_equity: decimalString,
  basis: basisSchema,
});
export type BalanceSheet = z.infer<typeof balanceSheetSchema>;

const ledgerRowSchema = z.object({
  entry_id: z.number(),
  line_no: z.number(),
  entry_number: z.string(),
  entry_date: z.string(),
  source_type: z.string(),
  source_id: z.number().nullable(),
  document_number: z.string().nullable(),
  description: z.string(),
  reverses_entry_number: z.string().nullable(),
  note: z.string().nullable(),
  party: z.string().nullable(),
  debit: decimalString,
  credit: decimalString,
  /** after this line, debit less credit */
  balance: decimalString,
});
export type LedgerRow = z.infer<typeof ledgerRowSchema>;

export const accountLedgerSchema = z.object({
  account: accountSchema,
  date_from: z.string(),
  date_to: z.string(),
  brought: decimalString,
  debit: decimalString,
  credit: decimalString,
  closing: decimalString,
  items: z.array(ledgerRowSchema),
  pagination: paginationMeta,
});
export type AccountLedger = z.infer<typeof accountLedgerSchema>;

/** VOID_LATER = the row that takes a document back in the month it was voided. */
const taxRowSchema = z.object({
  date: z.string(),
  id: z.number(),
  number: z.string(),
  party: z.string().nullable(),
  tax_id: z.string().nullable(),
  branch: z.string().nullable(),
  base: decimalString,
  status: z.enum(["ISSUED", "VOID", "VOID_LATER"]),
});
const vatRowSchema = taxRowSchema.extend({
  kind: z.enum(["INVOICE", "ADJUSTMENT_NOTE", "SUPPLIER_BILL"]),
  vat: decimalString,
  refers_to: z.string().nullish(),
  tax_invoice_number: z.string().nullish(),
  tax_invoice_date: z.string().nullish(),
});
export type VatRow = z.infer<typeof vatRowSchema>;

const vatSideSchema = z.object({
  rows: z.array(vatRowSchema),
  total: z.object({ base: decimalString, vat: decimalString }),
  /** what the VAT account shows, from these documents and from entries made by hand; null = not comparable */
  in_ledger: z.object({ documents: decimalString, other: decimalString }).nullable(),
});
export type VatSide = z.infer<typeof vatSideSchema>;

export const vatReportSchema = z.object({
  date_from: z.string(),
  date_to: z.string(),
  sales: vatSideSchema,
  purchases: vatSideSchema,
  not_claimable: z.object({ count: z.number(), vat: decimalString }),
  payable: decimalString,
});
export type VatReport = z.infer<typeof vatReportSchema>;

const whtRowSchema = taxRowSchema.extend({
  form: z.enum(["PND3", "PND53"]).nullable(),
  document: z.string().nullable(),
  wht: decimalString,
  certificate: z.string().nullable(),
});
export type WhtRow = z.infer<typeof whtRowSchema>;

const whtTotalSchema = z.object({ base: decimalString, wht: decimalString });

export const whtReportSchema = z.object({
  date_from: z.string(),
  date_to: z.string(),
  paid: z.object({
    rows: z.array(whtRowSchema),
    total: whtTotalSchema,
    forms: z.object({ PND3: whtTotalSchema, PND53: whtTotalSchema, UNKNOWN: whtTotalSchema }),
  }),
  received: z.object({ rows: z.array(whtRowSchema), total: whtTotalSchema }),
});
export type WhtReport = z.infer<typeof whtReportSchema>;
