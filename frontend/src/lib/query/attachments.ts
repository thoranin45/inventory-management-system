"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { bffUpload } from "@/lib/api/binary";
import { bffJson } from "@/lib/api/browser";
import { ApiError } from "@/lib/api/errors";
import {
  ATTACHMENT_MAX_MB,
  attachmentEnvelope,
  attachmentListEnvelope,
  attachmentRemovedEnvelope,
  slipReadEnvelope,
  type Attachment,
  type AttachmentDocument,
  type AttachmentList,
  type SlipRead,
} from "@/lib/api/schemas/attachments";
import { queryKeys } from "./keys";

const RETRY_ONCE_NOT_AUTH = (failureCount: number, error: unknown) => {
  const kind = (error as { kind?: string })?.kind;
  if (kind === "unauthorized" || kind === "forbidden" || kind === "not_found") return false;
  return failureCount < 1;
};

export function useAttachments(type: AttachmentDocument, id: number, status: string) {
  return useQuery<AttachmentList>({
    queryKey: queryKeys.attachments.list(type, id, status),
    queryFn: async ({ signal }) =>
      (await bffJson(`/api/bff/attachments?document_type=${type}&document_id=${id}`, attachmentListEnvelope, { signal })).data,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** The lists that show how many files a document has. */
const LIST_KEY: Record<AttachmentDocument, readonly string[]> = {
  SUPPLIER_BILL: [...queryKeys.bills.all, "list"],
  PAYMENT_VOUCHER: [...queryKeys.vouchers.all, "list"],
  PAYMENT_RECEIPT: [...queryKeys.receipts.all, "list"],
  STOCK_ADJUSTMENT: [...queryKeys.stockAdjustmentRequests.all, "list"],
  JOURNAL_ENTRY: [...queryKeys.gl.all, "journal"],
  SALES_ORDER: [...queryKeys.sales.all, "list"],
};

function filesChanged(qc: QueryClient, type: AttachmentDocument) {
  // every document: the same file elsewhere is named on both sides
  void qc.invalidateQueries({ queryKey: queryKeys.attachments.all });
  void qc.invalidateQueries({ queryKey: LIST_KEY[type] });
  void qc.invalidateQueries({ queryKey: queryKeys.documentTrails(type) }); // it says who attached and removed what
  void qc.invalidateQueries({ queryKey: queryKeys.audit.all });
}

export interface RefusedFile {
  name: string;
  error: unknown;
}

/** What the server would refuse anyway, before sending megabytes to it. */
function refusal(file: File): ApiError | null {
  if (file.size > ATTACHMENT_MAX_MB * 1024 * 1024) return new ApiError({ status: 413, message: "The file is larger than 10 MB" });
  if (file.type && !file.type.startsWith("image/") && !file.type.includes("pdf")) {
    return new ApiError({ status: 422, message: "The file must be a readable PDF, JPG, PNG or WebP" });
  }
  return null;
}

/**
 * Attaches files one after the other; one that is refused does not stop the
 * rest, so this resolves with what went wrong instead of failing.
 */
export function useAttachFiles() {
  const qc = useQueryClient();
  return useMutation<
    { added: Attachment[]; refused: RefusedFile[] },
    unknown,
    { type: AttachmentDocument; id: number; files: File[]; onFile?: (n: number) => void }
  >({
    mutationFn: async ({ type, id, files, onFile }) => {
      const added: Attachment[] = [];
      const refused: RefusedFile[] = [];
      for (const [index, file] of files.entries()) {
        onFile?.(index + 1);
        try {
          const early = refusal(file);
          if (early) throw early;
          const form = new FormData();
          form.append("document_type", type);
          form.append("document_id", String(id));
          form.append("file", file, file.name);
          added.push((await bffUpload("/api/bff/attachments", form, attachmentEnvelope)).data);
        } catch (error) {
          refused.push({ name: file.name, error });
        }
      }
      return { added, refused };
    },
    retry: false,
    onSuccess: ({ added }, { type }) => {
      if (added.length > 0) filesChanged(qc, type);
    },
  });
}

/**
 * What the QR of a slip says, before there is a document to attach it to. Keeps nothing (Admin only).
 * For a sales order, other orders with the same slip are named too.
 */
export async function readSlip(file: File, salesOrderId?: number): Promise<SlipRead> {
  const none = { slip: null, also_on: [] };
  // a PDF is never read, and a file that will be refused says so when it is attached
  if (!file.type.startsWith("image/") || refusal(file)) return none;
  const form = new FormData();
  form.append("file", file, file.name);
  return (await bffUpload(`/api/bff/attachments/slip${salesOrderId ? `?sales_order_id=${salesOrderId}` : ""}`, form, slipReadEnvelope)).data;
}

/** Admin only. */
export function useRemoveAttachment() {
  const qc = useQueryClient();
  return useMutation<unknown, unknown, Attachment>({
    mutationFn: async (file) => bffJson(`/api/bff/attachments/${file.id}`, attachmentRemovedEnvelope, { method: "DELETE" }),
    retry: false,
    onSuccess: (_data, file) => filesChanged(qc, file.document_type),
  });
}

export function attachmentUrl(id: number): string {
  return `/api/bff/attachments/${id}/file`;
}
