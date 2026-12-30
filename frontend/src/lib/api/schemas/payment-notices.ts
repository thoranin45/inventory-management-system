import { z } from "zod";

import type { Tone } from "@/lib/status";
import { ATTACHMENT_DOCUMENTS } from "./attachments";
import { apiEnvelope, decimalString, paginated } from "./common";

/** Payments customers told the shop of, with a slip (Admin only). Mirrors app/services/payment_notice_service.py. */

export const NOTICE_STATUSES = ["WAITING", "DONE", "REFUSED"] as const;
export type NoticeStatus = (typeof NOTICE_STATUSES)[number];
export const NOTICE_TONE: Record<NoticeStatus, Tone> = { WAITING: "warning", DONE: "success", REFUSED: "neutral" };

const numbered = z.object({ id: z.number(), number: z.string() });
export const noticeSchema = z.object({
  id: z.number(),
  status: z.enum(NOTICE_STATUSES),
  /** as the customer gave them */
  amount: decimalString,
  paid_on: z.string(),
  created_at: z.string(),
  refuse_reason: z.string().nullable(),
  handled_at: z.string().nullable(),
  handled_by: z.string().nullable(),
  customer_id: z.number().nullable(),
  customer_name: z.string().nullable(),
  /** for an order (by its link), or for bills */
  sales_order: numbered.nullable(),
  invoices: z.array(numbered),
  receipt: numbered.nullable(),
  slip: z.object({ bank: z.string(), reference: z.string() }).nullable(),
  /** money of this very amount in the bank around that day, without a document yet */
  money_in_count: z.number(),
});
export type PaymentNotice = z.infer<typeof noticeSchema>;

const moneyInSchema = z.object({
  id: z.number(),
  bank_account_name: z.string(),
  day: z.string(),
  clock: z.string().nullable(),
  amount: decimalString,
  description: z.string(),
});
export type MoneyIn = z.infer<typeof moneyInSchema>;

export const noticeDetailSchema = noticeSchema.extend({
  file_name: z.string(),
  content_type: z.string(),
  /** PAID_MARK: the order has no invoice yet, so there is nothing to make a receipt for */
  makes: z.enum(["RECEIPT", "PAID_MARK"]),
  left: decimalString,
  order_cancelled: z.boolean(),
  bills: z.array(numbered.extend({ status: z.string(), due_date: z.string().nullable(), balance: decimalString.nullable() })),
  money_in: z.array(moneyInSchema),
  /** receipts of these bills that answer no notice yet */
  receipts: z.array(numbered.extend({ amount: decimalString, received_date: z.string() })),
  also_on: z.array(z.object({ document_type: z.enum(ATTACHMENT_DOCUMENTS), id: z.number(), number: z.string().nullable() })),
  /** whether the customer gets the answer in their chat (LATE: more than 24 hours after they last wrote in Messenger) */
  recipient: z.enum(["LINKED", "BLOCKED", "NONE", "LATE"]),
  recipient_channel: z.enum(["LINE", "FACEBOOK"]).nullish(),
});
export type PaymentNoticeDetail = z.infer<typeof noticeDetailSchema>;

export const noticePageEnvelope = apiEnvelope(paginated(noticeSchema));
export const noticeDetailEnvelope = apiEnvelope(noticeDetailSchema);
