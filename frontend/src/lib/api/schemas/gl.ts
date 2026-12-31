import { z } from "zod";

import { attachmentCount } from "./attachments";
import { apiEnvelope, decimalString, paginated } from "./common";

/** GL0-GL2: /api/v1/gl (Admin only). Mirrors the app/services/gl_*.py services. */

export const ACCOUNT_TYPES = ["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const glAccountSchema = z.object({
  id: z.number(),
  code: z.string(),
  name_th: z.string(),
  name_en: z.string().nullable(),
  account_type: z.enum(ACCOUNT_TYPES),
  parent_id: z.number().nullable(),
  /** 0 = not inside any group */
  level: z.number(),
  is_group: z.boolean(),
  is_active: z.boolean(),
  /** cash or a bank account */
  is_money: z.boolean(),
  description: z.string().nullable(),
  has_entries: z.boolean(),
});
export type GlAccount = z.infer<typeof glAccountSchema>;

export interface GlAccountInput {
  code: string;
  name_th: string;
  name_en: string | null;
  account_type: AccountType;
  parent_id: number | null;
  is_group: boolean;
  is_money: boolean;
  description: string | null;
}
export type GlAccountUpdate = GlAccountInput & { is_active: boolean };

/** Form values; messages are i18n keys. The code pattern is the server's (gl_schema.py). */
export const glAccountFormSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, "gl.errCodeRequired")
    .regex(/^[0-9]{1,12}(-[0-9]{1,6})?$/, "gl.errCodeFormat"),
  name_th: z.string().trim().min(1, "gl.errNameRequired").max(200, "gl.errTooLong"),
  name_en: z.string().trim().max(200, "gl.errTooLong"),
  description: z.string().trim().max(1000, "gl.errTooLong"),
});

export const accountingPeriodSchema = z.object({
  id: z.number(),
  period_no: z.number(),
  start_date: z.string(),
  end_date: z.string(),
  status: z.enum(["OPEN", "CLOSED"]),
});

export const fiscalYearSchema = z.object({
  id: z.number(),
  name: z.string(),
  start_date: z.string(),
  end_date: z.string(),
  has_entries: z.boolean(),
  periods: z.array(accountingPeriodSchema),
});
export type FiscalYear = z.infer<typeof fiscalYearSchema>;

export interface FiscalYearInput {
  start_date: string;
  months: number;
  name: string | null;
}

export const glAccountsEnvelope = apiEnvelope(z.array(glAccountSchema));
export const glAccountEnvelope = apiEnvelope(glAccountSchema);
export const fiscalYearsEnvelope = apiEnvelope(z.array(fiscalYearSchema));
export const fiscalYearEnvelope = apiEnvelope(fiscalYearSchema);
export const glDeletedEnvelope = apiEnvelope(z.object({ id: z.number(), deleted: z.boolean() }));

/* ---------------------------------------------------------------- everyday entries: "pay rent" and its account */

export const quickEntrySchema = z.object({
  id: z.number(),
  direction: z.enum(["PAY", "RECEIVE"]),
  name_th: z.string(),
  name_en: z.string().nullable(),
  account_id: z.number(),
  account_code: z.string(),
  account_name_th: z.string(),
  account_name_en: z.string().nullable(),
  account_type: z.enum(ACCOUNT_TYPES),
});
export type QuickEntry = z.infer<typeof quickEntrySchema>;
export type QuickEntryInput = Pick<QuickEntry, "direction" | "name_th" | "name_en" | "account_id">;
export const quickEntriesEnvelope = apiEnvelope(z.array(quickEntrySchema));

/* ---------------------------------------------------------------- GL1: posting documents */

/** What an entry's lines stand for; an admin chooses the account of each. In page order (gl_rules.py). */
export const POSTING_ROLES = [
  "TRADE_RECEIVABLE",
  "SALES",
  "SERVICE_INCOME",
  "DELIVERY_INCOME",
  "SALES_REDUCTION",
  "OUTPUT_VAT",
  "TRADE_PAYABLE",
  "GOODS_NOT_INVOICED",
  "PRICE_DIFFERENCE",
  "BILL_EXPENSE",
  "INPUT_VAT",
  "INPUT_VAT_NOT_CLAIMABLE",
  "INVENTORY",
  "COST_OF_SALES",
  "STOCK_ADJUSTMENT",
  "STOCK_ISSUED",
  "STOCK_WITHOUT_PO",
  "OPENING_STOCK",
  "CASH",
  "BANK_TRANSFER",
  "CHEQUE_RECEIVED",
  "CHEQUE_PAID",
  "OTHER_MONEY",
  "WHT_RECEIVABLE",
  "WHT_PAYABLE",
  "OWNER_DRAWINGS",
  "WAGES",
  "WAGES_SSO_COST",
  "SSO_PAYABLE",
  "WAGES_TAX_PAYABLE",
  "STAFF_ADVANCE",
  "WAGES_DEDUCTED",
] as const;
export type PostingRole = (typeof POSTING_ROLES)[number];

export const ROLE_GROUPS = ["SALES", "PURCHASES", "STOCK", "MONEY", "PAYROLL"] as const;

export const postingSetupSchema = z.object({
  enabled: z.boolean(),
  start_date: z.string().nullable(),
  /** why the start date can't change now, or null when it can */
  start_date_lock: z.enum(["DOCUMENTS", "OPENING_BALANCES"]).nullable(),
  rules: z.array(
    z.object({
      role: z.enum(POSTING_ROLES),
      group: z.enum(ROLE_GROUPS),
      account_types: z.array(z.enum(ACCOUNT_TYPES)),
      account_id: z.number().nullable(),
    }),
  ),
});
export type PostingSetup = z.infer<typeof postingSetupSchema>;

/** The documents that post entries (gl_schema.py). A void of an older document adds "_VOID". */
export const SOURCE_TYPES = [
  "INVOICE",
  "ADJUSTMENT_NOTE",
  "PAYMENT_RECEIPT",
  "COUNTER_REFUND",
  "SUPPLIER_BILL",
  "PAYMENT_VOUCHER",
  "GOODS_RECEIPT",
  "SHIPMENT",
  "SALES_RETURN",
  "STOCK_ADJUSTMENT",
  "STOCK_IN",
  "STOCK_OUT",
  "OPENING_STOCK",
  "PAY_RUN",
] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

/** Everything a journal entry can come from: documents, and entries made by hand. */
export const JOURNAL_SOURCES = [...SOURCE_TYPES, "MANUAL", "OPENING_BALANCE"] as const;
export type JournalSource = (typeof JOURNAL_SOURCES)[number];

export const postingSchema = z.object({
  id: z.number(),
  source_type: z.string(),
  source_id: z.number(),
  document_number: z.string().nullable(),
  description: z.string(),
  entry_date: z.string(),
  total: decimalString,
  status: z.enum(["WAITING", "POSTED", "EMPTY", "CANCELLED", "REVERSE_WAITING", "REVERSED"]),
  problem: z.enum(["RULE_MISSING", "ACCOUNT_OFF", "NO_FISCAL_YEAR", "PERIOD_CLOSED", "REFUSED"]).nullable(),
  problem_detail: z.string().nullable(),
  cost_note: z.enum(["MISSING", "ESTIMATED"]).nullable(),
  journal_entry_id: z.number().nullable(),
  entry_number: z.string().nullable(),
  reversal_entry_id: z.number().nullable(),
  reversal_entry_number: z.string().nullable(),
});
export type GlPosting = z.infer<typeof postingSchema>;

export const postingStatusSchema = z.object({
  enabled: z.boolean(),
  start_date: z.string().nullable(),
  waiting: z.number(),
  not_recorded: z.number(),
  cost_missing: z.number(),
});
export type PostingStatus = z.infer<typeof postingStatusSchema>;

export const postingRunSchema = z.object({ started_at: z.string(), processed: z.number(), remaining: z.number() });
export type PostingRun = z.infer<typeof postingRunSchema>;

export const documentPostingsSchema = z.object({
  state: z.enum(["RECORDED", "OFF", "NOT_DUE", "BEFORE_START", "NOT_RECORDED"]),
  postings: z.array(postingSchema),
});
export type DocumentPostings = z.infer<typeof documentPostingsSchema>;

export const journalEntrySchema = z.object({
  id: z.number(),
  entry_number: z.string(),
  entry_date: z.string(),
  source_type: z.string(),
  source_id: z.number().nullable(),
  document_number: z.string().nullable(),
  description: z.string(),
  total: decimalString,
  reverses_entry_number: z.string().nullable(),
  reversed_by_entry_number: z.string().nullable(),
  posted_at: z.string(),
  attachment_count: attachmentCount,
});
export type JournalEntryRow = z.infer<typeof journalEntrySchema>;

export const journalEntryDetailSchema = journalEntrySchema.extend({
  lines: z.array(
    z.object({
      line_no: z.number(),
      account_id: z.number(),
      account_code: z.string(),
      account_name_th: z.string(),
      account_name_en: z.string().nullable(),
      debit: decimalString,
      credit: decimalString,
      description: z.string().nullable(),
      customer_id: z.number().nullable(),
      customer_name: z.string().nullable(),
      supplier_id: z.number().nullable(),
      supplier_name: z.string().nullable(),
    }),
  ),
});
export type JournalEntryDetail = z.infer<typeof journalEntryDetailSchema>;

export const postingSetupEnvelope = apiEnvelope(postingSetupSchema);
export const postingListEnvelope = apiEnvelope(paginated(postingSchema));
export const postingStatusEnvelope = apiEnvelope(postingStatusSchema);
export const postingRunEnvelope = apiEnvelope(postingRunSchema);
export const documentPostingsEnvelope = apiEnvelope(documentPostingsSchema);
export const journalListEnvelope = apiEnvelope(paginated(journalEntrySchema));
export const journalEntryEnvelope = apiEnvelope(journalEntryDetailSchema);

/* ---------------------------------------------------------------- GL2: manual entries, opening balances, closing */

export interface JournalLineInput {
  account_id: number;
  debit: string;
  credit: string;
  description: string | null;
  customer_id: number | null;
  supplier_id: number | null;
}

export interface ManualEntryInput {
  /** The bank transaction this entry is for; saving matches the two. */
  bank_transaction_id?: number;
  entry_date: string;
  description: string;
  lines: JournalLineInput[];
}

export const openingBalancesSchema = z.object({
  start_date: z.string().nullable(),
  entry: journalEntryDetailSchema.nullable(),
});
export type OpeningBalances = z.infer<typeof openingBalancesSchema>;

export const openingSuggestionSchema = z.object({
  start_date: z.string(),
  /** false = the start date is still ahead, so new documents still change these balances */
  started: z.boolean(),
  inventory_exact: z.boolean(),
  unknown_cost_quantity: decimalString,
  lines: z.array(
    z.object({
      role: z.enum(POSTING_ROLES),
      account_id: z.number(),
      debit: decimalString,
      credit: decimalString,
      customer_id: z.number().nullable(),
      customer_name: z.string().nullable(),
      supplier_id: z.number().nullable(),
      supplier_name: z.string().nullable(),
    }),
  ),
});
export type OpeningSuggestion = z.infer<typeof openingSuggestionSchema>;

const closedMonthSchema = z.object({ id: z.number(), start_date: z.string(), end_date: z.string() });

export const closeCheckSchema = z.object({
  /** the periods that would close, oldest first */
  periods: z.array(closedMonthSchema),
  problems: z.array(z.object({ code: z.enum(["NOT_ENDED", "WAITING", "NOT_RECORDED"]), count: z.number() })),
  warnings: z.array(z.object({ code: z.enum(["COST_MISSING", "POSTING_OFF", "NO_OPENING_BALANCES"]), count: z.number() })),
});
export type CloseCheck = z.infer<typeof closeCheckSchema>;

export const openingBalancesEnvelope = apiEnvelope(openingBalancesSchema);
export const openingSuggestionEnvelope = apiEnvelope(openingSuggestionSchema);
export const closeCheckEnvelope = apiEnvelope(closeCheckSchema);
export const changedPeriodsEnvelope = apiEnvelope(z.object({ periods: z.array(closedMonthSchema) }));
export const postingEnvelope = apiEnvelope(postingSchema);
