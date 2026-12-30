import { z } from "zod";

import { apiEnvelope, decimalString } from "./common";

/**
 * GET /documents/{type}/{id}/trail: what happened to a document, newest first, and
 * the documents it was made from or that were made from it. Mirrors
 * app/services/document_trail_service.py.
 */

/** The documents: each has a page of its own, with its history and those it belongs with. */
export const DOC_KINDS = [
  "SALES_ORDER",
  "PURCHASE_ORDER",
  "QUOTATION",
  "INVOICE",
  "ADJUSTMENT_NOTE",
  "BILLING_NOTE",
  "PAYMENT_RECEIPT",
  "SUPPLIER_BILL",
  "PAYMENT_VOUCHER",
  "TRANSFER",
  "STOCK_ADJUSTMENT",
  "JOURNAL_ENTRY",
] as const;
export type DocKind = (typeof DOC_KINDS)[number];

const linkedDocumentSchema = z.object({
  kind: z.enum(DOC_KINDS),
  id: z.number(),
  /** null: a draft */
  number: z.string().nullable(),
  status: z.string(),
  amount: decimalString,
  /** invoices and bills only */
  balance: decimalString.nullable(),
  payment_status: z.string().nullable(),
  is_overdue: z.boolean(),
  due_date: z.string().nullable(),
});
export type LinkedDocument = z.infer<typeof linkedDocumentSchema>;

const historyEventSchema = z.object({
  id: z.number(),
  at: z.string(),
  username: z.string(),
  action: z.string(),
  /** null: the document itself */
  document: z.object({ kind: z.enum(DOC_KINDS), id: z.number(), number: z.string().nullable() }).nullable(),
  /** set when the document moved to another status */
  from_status: z.string().nullable(),
  to_status: z.string().nullable(),
  detail: z.string(),
  receipt_number: z.string().nullable(),
  /** what came in with this receipt, or came back with this return */
  goods: z.array(z.object({ product_name: z.string(), unit_name: z.string().nullable(), quantity: decimalString })),
});
export type HistoryEvent = z.infer<typeof historyEventSchema>;

export const documentTrailSchema = z.object({ links: z.array(linkedDocumentSchema), history: z.array(historyEventSchema) });
export type DocumentTrail = z.infer<typeof documentTrailSchema>;
export const documentTrailEnvelope = apiEnvelope(documentTrailSchema);
export const noteAddedEnvelope = apiEnvelope(z.null());

export const NOTE_MAX = 500;
