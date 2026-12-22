import { z } from "zod";

import { apiEnvelope, decimalString, paginated } from "./common";

/**
 * I6: bank accounts, statement files and what each bank transaction is for.
 * Mirrors app/services/bank_service.py (/bank/*, Admin only).
 */

export const bankAccountSchema = z.object({
  id: z.number(),
  name: z.string(),
  number_tail: z.string().nullable(),
  gl_account_id: z.number().nullable(),
  gl_account_code: z.string().nullable(),
  gl_account_name_th: z.string().nullable(),
  gl_account_name_en: z.string().nullable(),
  is_active: z.boolean(),
  has_layout: z.boolean(),
  open_count: z.number(),
  transaction_count: z.number(),
  last_day: z.string().nullable(),
});
export type BankAccount = z.infer<typeof bankAccountSchema>;
export const bankAccountEnvelope = apiEnvelope(bankAccountSchema);
export const bankAccountsEnvelope = apiEnvelope(z.array(bankAccountSchema));
export type BankAccountInput = Pick<BankAccount, "name" | "number_tail" | "gl_account_id" | "is_active">;

/* ---------------- statement files ---------------- */

/** One column each. The description is any number of columns. */
export const LAYOUT_COLUMNS = ["date", "time", "money_in", "money_out", "amount", "side", "balance"] as const;
export type LayoutColumn = (typeof LAYOUT_COLUMNS)[number];

const column = z.number().nullable();
export const layoutSchema = z.object({
  header_row: z.number(),
  date: z.number(),
  time: column,
  money_in: column,
  money_out: column,
  amount: column,
  side: column,
  balance: column,
  description: z.array(z.number()),
});
export type StatementLayout = z.infer<typeof layoutSchema>;

export const FILE_PROBLEMS = [
  "no_rows", "too_large", "too_many_rows", "not_readable", "is_pdf", "old_excel", "bad_layout",
] as const;
export const ROW_PROBLEMS = ["bad_amount", "bad_date", "no_direction"] as const;

const direction = z.enum(["IN", "OUT"]);
export const statementPreviewSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  row_count: z.number(),
  /** The first rows of the file as text, to choose the row of column names from. */
  head: z.array(z.array(z.string())),
  layout: layoutSchema.nullable(),
  layout_source: z.enum(["CHOSEN", "REMEMBERED", "GUESSED"]).nullable(),
  columns: z.array(z.object({ index: z.number(), label: z.string() })),
  result: z
    .object({
      rows_new: z.number(),
      rows_known: z.number(),
      count_in: z.number(),
      total_in: decimalString,
      count_out: z.number(),
      total_out: decimalString,
      first_date: z.string().nullable(),
      last_date: z.string().nullable(),
      sample: z.array(
        z.object({
          row: z.number(),
          day: z.string(),
          clock: z.string().nullable(),
          direction,
          amount: decimalString,
          balance: decimalString.nullable(),
          description: z.string(),
        }),
      ),
      problem_count: z.number(),
      problems: z.array(z.object({ row: z.number(), code: z.string(), text: z.string() })),
      skipped_count: z.number(),
      skipped: z.array(z.object({ row: z.number(), text: z.string() })),
      balance_check: z
        .object({ checked: z.number(), breaks: z.number(), rows: z.array(z.number()), newest_first: z.boolean() })
        .nullable(),
    })
    .nullable(),
});
export type StatementPreview = z.infer<typeof statementPreviewSchema>;
export type StatementResult = NonNullable<StatementPreview["result"]>;
export const statementPreviewEnvelope = apiEnvelope(statementPreviewSchema);

export const statementImportedEnvelope = apiEnvelope(
  z.object({ statement_id: z.number().nullable(), rows_new: z.number(), rows_known: z.number(), matched: z.number() }),
);
export type StatementImported = z.infer<typeof statementImportedEnvelope>["data"];

export const bankStatementSchema = z.object({
  id: z.number(),
  file_name: z.string(),
  rows_new: z.number(),
  rows_known: z.number(),
  first_date: z.string(),
  last_date: z.string(),
  created_at: z.string(),
  created_by: z.string(),
  resolved_count: z.number(),
});
export type BankStatement = z.infer<typeof bankStatementSchema>;
export const bankStatementsEnvelope = apiEnvelope(z.array(bankStatementSchema));
export const statementRemovedEnvelope = apiEnvelope(z.object({ id: z.number(), removed: z.number() }));
export const autoMatchEnvelope = apiEnvelope(z.object({ matched: z.number() }));

/* ---------------- transactions ---------------- */

export const TRANSACTION_TABS = ["OPEN", "MATCHED", "IGNORED", "all"] as const;
export type TransactionStatus = "OPEN" | "MATCHED" | "IGNORED";

export const suggestionSchema = z.object({
  /** RECEIPT, VOUCHER and ENTRY exist already; INVOICES and BILLS are unpaid documents to record a payment for. */
  kind: z.enum(["RECEIPT", "VOUCHER", "ENTRY", "INVOICES", "BILLS"]),
  id: z.number().optional(),
  number: z.string().nullable(),
  party_id: z.number().nullable(),
  party_name: z.string().nullable(),
  amount: decimalString,
  date: z.string().nullable(),
  reasons: z.array(z.enum(["NUMBER", "NAME", "SAME_DAY"])),
  documents: z.array(
    z.object({
      id: z.number(),
      number: z.string().nullable(),
      other_number: z.string().nullish(),
      date: z.string().nullable(),
      due_date: z.string().nullable(),
      balance: decimalString,
    }),
  ),
});
export type Suggestion = z.infer<typeof suggestionSchema>;
export type MatchKind = "RECEIPT" | "VOUCHER" | "ENTRY";

export const bankTransactionSchema = z.object({
  id: z.number(),
  bank_account_id: z.number(),
  bank_account_name: z.string(),
  day: z.string(),
  clock: z.string().nullable(),
  direction,
  amount: decimalString,
  balance: decimalString.nullable(),
  description: z.string(),
  status: z.enum(["OPEN", "MATCHED", "IGNORED"]),
  matched: z.object({ kind: z.enum(["RECEIPT", "VOUCHER", "ENTRY"]), id: z.number(), number: z.string() }).nullable(),
  matched_automatically: z.boolean(),
  ignore_reason: z.string().nullable(),
  resolved_at: z.string().nullable(),
  resolved_by: z.string().nullable(),
  suggestions: z.array(suggestionSchema),
  suggestion_count: z.number(),
});
export type BankTransaction = z.infer<typeof bankTransactionSchema>;
export const bankTransactionEnvelope = apiEnvelope(bankTransactionSchema);
export const bankTransactionsEnvelope = apiEnvelope(
  paginated(bankTransactionSchema).extend({
    counts: z.object({ OPEN: z.number(), MATCHED: z.number(), IGNORED: z.number() }),
  }),
);
export type BankTransactionPage = z.infer<typeof bankTransactionsEnvelope>["data"];

/** What a receipt, voucher or entry form needs to record the money of one bank transaction. */
export interface BankMoney {
  transactionId: number;
  day: string;
  amount: string;
  description: string;
}
export const bankMoney = (transaction: BankTransaction): BankMoney => ({
  transactionId: transaction.id,
  day: transaction.day,
  amount: transaction.amount,
  description: transaction.description,
});
