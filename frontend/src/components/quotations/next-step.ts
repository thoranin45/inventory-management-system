import type { MessageKey } from "@/lib/i18n/translate";
import { quotationActions, type QuotationDetail } from "@/lib/api/schemas/quotations";

export type QuotationStep = "issue" | "edit" | "accept" | "reject" | "revise" | "convert" | "openOrder" | "openRevision";

export interface QuotationNext {
  text: MessageKey;
  main?: QuotationStep;
  other?: QuotationStep;
}

/** The one thing to do next with a quotation. The backend checks every step again. */
export function nextQuotationStep(q: Pick<QuotationDetail, "status" | "is_expired" | "revised_by_id">): QuotationNext {
  const allowed = quotationActions(q.status, q.is_expired);
  if (allowed.issue) return { text: "docPage.nextIssueQuote", main: "issue", other: "edit" };
  if (allowed.accept) return { text: "docPage.nextAnswer", main: "accept", other: "reject" };
  if (allowed.convert) return { text: "docPage.nextConvert", main: "convert" };
  if (q.status === "CONVERTED") return { text: "docPage.quoteConverted", main: "openOrder" };
  if (q.revised_by_id) return { text: "docPage.quoteReplaced", main: "openRevision" };
  if (allowed.revise) return { text: q.is_expired ? "docPage.quoteExpired" : "docPage.quoteDeclined", main: "revise" };
  return { text: "docPage.voidDone" };
}
