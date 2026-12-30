import { useStatusLabel } from "@/components/orders/status-label";
import type { DocKind, LinkedDocument } from "@/lib/api/schemas/document-trail";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import type { MessageKey, MessageVars } from "@/lib/i18n/translate";

export const KIND_LABEL: Record<DocKind, MessageKey> = {
  SALES_ORDER: "docPage.kind_SALES_ORDER",
  PURCHASE_ORDER: "docPage.kind_PURCHASE_ORDER",
  QUOTATION: "docPage.kind_QUOTATION",
  INVOICE: "docPage.kind_INVOICE",
  ADJUSTMENT_NOTE: "docPage.kind_ADJUSTMENT_NOTE",
  BILLING_NOTE: "docPage.kind_BILLING_NOTE",
  PAYMENT_RECEIPT: "docPage.kind_PAYMENT_RECEIPT",
  SUPPLIER_BILL: "docPage.kind_SUPPLIER_BILL",
  PAYMENT_VOUCHER: "docPage.kind_PAYMENT_VOUCHER",
  TRANSFER: "docPage.kind_TRANSFER",
  STOCK_ADJUSTMENT: "docPage.kind_STOCK_ADJUSTMENT",
  JOURNAL_ENTRY: "docPage.kind_JOURNAL_ENTRY",
};

type T = (key: MessageKey, vars?: MessageVars) => string;
export type Tone = "good" | "wait" | "bad" | "plain";

const STATUS: Record<string, [MessageKey, Tone]> = {
  DRAFT: ["status.DRAFT", "wait"],
  CONFIRMED: ["status.CONFIRMED", "wait"],
  PICKING: ["status.PICKING", "wait"],
  PACKING: ["status.PACKING", "wait"],
  READY_TO_SHIP: ["status.READY_TO_SHIP", "wait"],
  SHIPPED: ["status.SHIPPED", "good"],
  PARTIALLY_RECEIVED: ["status.PARTIALLY_RECEIVED", "wait"],
  RECEIVED: ["status.RECEIVED", "good"],
  COMPLETED: ["status.COMPLETED", "good"],
  CANCELLED: ["status.CANCELLED", "plain"],
  VOID: ["status.VOID", "plain"],
  REJECTED: ["docPage.quoteRejected", "plain"],
  EXPIRED: ["status.EXPIRED", "plain"],
  ACCEPTED: ["status.ACCEPTED", "good"],
  CONVERTED: ["status.ACCEPTED", "good"],
  APPROVED: ["status.APPROVED", "good"],
};

/** What a button to a document says under its number: money first, then its status. */
export function linkedState(t: T, link: LinkedDocument): { text: string; tone: Tone } {
  if (link.status === "ISSUED") {
    if (link.payment_status === "PAID") return { text: t("due.paidInFull"), tone: "good" };
    if (link.balance !== null) {
      const amount = formatMoney(link.balance);
      return link.is_overdue ? { text: t("docPage.overdue", { amount }), tone: "bad" } : { text: t("docPage.owing", { amount }), tone: "wait" };
    }
    return { text: formatMoney(link.amount), tone: "good" };
  }
  if (link.status === "POSTED") return { text: formatMoney(link.amount), tone: "plain" };
  const [key, tone] = STATUS[link.status] ?? [];
  return key ? { text: t(key), tone: tone! } : { text: link.status, tone: "plain" };
}

/** The name of a status, as this kind of document says it. */
export function useKindStatus(kind: DocKind) {
  const t = useT();
  const label = useStatusLabel();
  return (code: string) => (kind === "QUOTATION" && code === "REJECTED" ? t("docPage.quoteRejected") : label(code));
}

export const linkedNumber = (t: T, link: { id: number; number: string | null }) => link.number ?? t("docPage.draftRef", { id: link.id });
