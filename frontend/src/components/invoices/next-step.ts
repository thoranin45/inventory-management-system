import { adjustmentActions, invoiceActions, type AdjustmentDetail, type InvoiceDetail } from "@/lib/api/schemas/invoices";
import { compareDecimals } from "@/lib/decimal";
import type { MessageKey } from "@/lib/i18n/translate";

/** Whether the customer still has to pay some of it. */
export const isOwed = (invoice: Pick<InvoiceDetail, "status" | "balance">) =>
  invoice.status === "ISSUED" && compareDecimals(invoice.balance, "0") > 0;

/** What this invoice allows: what was made from it can stand in the way of voiding it. */
export function allowedForInvoice(invoice: InvoiceDetail) {
  const issued = (rows: readonly { status: string }[] | undefined) => (rows ?? []).some((r) => r.status === "ISSUED");
  return invoiceActions(invoice.status, issued(invoice.adjustments), issued(invoice.payments), isOwed(invoice));
}

/** Why an issued invoice can't be voided now, if it can't. */
export function invoiceVoidBlock(invoice: InvoiceDetail): MessageKey | undefined {
  if (invoice.status !== "ISSUED") return undefined;
  if (invoice.refunds?.length) return "invoices.voidBlockedByRefund";
  if (invoice.payments?.some((p) => p.status === "ISSUED")) return "invoices.voidBlockedByReceipt";
  if (invoice.adjustments.some((a) => a.status === "ISSUED")) return "invoices.voidBlocked";
  return undefined;
}

export type DraftStep = "issue" | "edit";
export type InvoiceStep = DraftStep | "pay";

/** The one thing to do next with an invoice. The backend checks every step again. */
export function nextInvoiceStep(invoice: InvoiceDetail): { text: MessageKey; main?: InvoiceStep; other?: InvoiceStep } {
  if (invoice.status === "DRAFT") return { text: "docPage.nextIssueInvoice", main: "issue", other: "edit" };
  if (invoice.status === "VOID") return { text: "docPage.voidDone" };
  if (!isOwed(invoice)) return { text: "docPage.invoiceSettled" };
  return { text: invoice.is_overdue ? "docPage.nextCollectLate" : "docPage.nextCollect", main: "pay" };
}

/** The one thing to do next with an adjustment note. */
export function nextNoteStep(note: Pick<AdjustmentDetail, "status" | "refunded">): { text: MessageKey; main?: DraftStep; other?: DraftStep } {
  const allowed = adjustmentActions(note.status);
  if (allowed.issue) return { text: "docPage.nextIssueNote", main: "issue", other: "edit" };
  if (note.status === "VOID") return { text: "docPage.voidDone" };
  return { text: note.refunded ? "docPage.noteRefunded" : "docPage.noteApplied" };
}
