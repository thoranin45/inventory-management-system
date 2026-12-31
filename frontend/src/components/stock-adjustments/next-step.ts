import type { AdjustmentRequestDetail } from "@/lib/api/schemas/stock-adjustment-requests";
import type { MessageKey } from "@/lib/i18n/translate";

export type RequestStep = "approve" | "reject";

/**
 * The one thing to do next with a request to adjust stock, for this person. An
 * admin doesn't approve a request of their own, and one whose stock has changed since
 * it was sent (`stale`) can't be approved at all. The backend checks it all again.
 */
export function nextRequestStep(
  status: AdjustmentRequestDetail["status"],
  who: { admin: boolean; own: boolean; stale?: boolean },
): { text: MessageKey; main?: RequestStep; other?: RequestStep } {
  switch (status) {
    case "PENDING":
      if (who.stale) return who.admin ? { text: "docPage.staleApprove", other: "reject" } : { text: "docPage.staleWait" };
      if (!who.admin) return { text: "docPage.waitApproval" };
      return who.own ? { text: "adjust.selfApprovalHint", other: "reject" } : { text: "docPage.nextApprove", main: "approve", other: "reject" };
    case "APPROVED":
      return { text: "docPage.approvedDone" };
    case "REJECTED":
      return { text: "docPage.refusedDone" };
    case "CANCELLED":
      return { text: "docPage.requestCancelled" };
  }
}
