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
] as const;
export type AttachmentDocument = (typeof ATTACHMENT_DOCUMENTS)[number];

export const ATTACHMENT_MAX_MB = 10;
export const ATTACHMENT_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";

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
  /** other documents of the same kind that hold the same file */
  also_on: z.array(z.object({ id: z.number(), number: z.string().nullable() })),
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
export const attachmentRemovedEnvelope = apiEnvelope(z.object({ id: z.number(), deleted: z.boolean() }));

/** The number of files in a list row; absent in an answer from before files existed. */
export const attachmentCount = z.number().optional();
