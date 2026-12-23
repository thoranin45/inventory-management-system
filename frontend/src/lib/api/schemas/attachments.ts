import { z } from "zod";

import { apiEnvelope } from "./common";

/**
 * GL4: files kept with a document (a supplier's bill, a slip, a photo of
 * damaged goods). Mirrors app/services/attachment_service.py.
 */

export const ATTACHMENT_DOCUMENTS = [
  "SUPPLIER_BILL",
  "PAYMENT_VOUCHER",
  "PAYMENT_RECEIPT",
  "STOCK_ADJUSTMENT",
  "JOURNAL_ENTRY",
  "SALES_ORDER",
] as const;
export type AttachmentDocument = (typeof ATTACHMENT_DOCUMENTS)[number];

export const ATTACHMENT_MAX_MB = 10;
export const ATTACHMENT_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";

/** From the QR of a bank transfer slip: which bank sent it, and that bank's reference. Not proof that money arrived. */
const slipSchema = z.object({ bank: z.string(), reference: z.string() });
/** The senders with a name in the dictionaries (banks.b…). Any other code is shown as it is. */
export const SLIP_BANKS = [
  "002", "004", "006", "011", "014", "020", "022", "024", "025", "030",
  "033", "034", "066", "067", "069", "070", "071", "073", "TMN",
] as const;
export type Slip = z.infer<typeof slipSchema>;
const otherDocuments = z.array(z.object({ document_type: z.enum(ATTACHMENT_DOCUMENTS), id: z.number(), number: z.string().nullable() }));
export type OtherDocument = z.infer<typeof otherDocuments>[number];

export const attachmentSchema = z.object({
  id: z.number(),
  document_type: z.enum(ATTACHMENT_DOCUMENTS),
  document_id: z.number(),
  file_name: z.string(),
  content_type: z.string(),
  byte_size: z.number(),
  /** what was sent; a photo is stored smaller */
  original_size: z.number(),
  created_at: z.string(),
  created_by: z.string(),
  /** read from a photo on a receipt, a voucher, a sales order or an entry made by hand */
  slip: slipSchema.nullable(),
  /** other documents that hold the same file, or record the same transfer */
  also_on: otherDocuments,
});
export type Attachment = z.infer<typeof attachmentSchema>;

export const attachmentListSchema = z.object({
  items: z.array(attachmentSchema),
  can_add: z.boolean(),
  can_remove: z.boolean(),
  max_files: z.number(),
});
export type AttachmentList = z.infer<typeof attachmentListSchema>;

export const attachmentListEnvelope = apiEnvelope(attachmentListSchema);
export const attachmentEnvelope = apiEnvelope(attachmentSchema);
export const slipReadEnvelope = apiEnvelope(z.object({ slip: slipSchema.nullable(), also_on: otherDocuments }));
export type SlipRead = z.infer<typeof slipReadEnvelope>["data"];
export const attachmentRemovedEnvelope = apiEnvelope(z.object({ id: z.number(), deleted: z.boolean() }));

/** The number of files in a list row; absent in an answer from before files existed. */
export const attachmentCount = z.number().optional();
