import type { NextStep } from "@/components/sales/next-step";
import type { LinkedDocument } from "@/lib/api/schemas/document-trail";
import { isAdmin, type Role } from "@/lib/auth/permissions";

export type PurchaseStep = "confirm" | "receive" | "recordBill" | "openBill" | "pay";

/** The one thing to do next with a purchase order, for this person. The backend checks every step again. */
export function nextPurchaseStep(status: string, links: readonly LinkedDocument[], role: Role): NextStep<PurchaseStep> {
  const admin = isAdmin(role);
  if (status === "DRAFT") return admin ? { text: "docPage.nextConfirmPo", main: "confirm" } : { text: "docPage.waitConfirm" };
  if (status === "CONFIRMED") return { text: "docPage.nextReceive", main: "receive" };
  if (status === "CANCELLED") return { text: "docPage.cancelledDone" };

  // goods are here, some or all: the bill and its payment are an Admin's work
  const bills = admin ? links.filter((l) => l.kind === "SUPPLIER_BILL" && l.status !== "VOID") : [];
  const draft = bills.find((b) => b.status === "DRAFT");
  const unpaid = bills.find((b) => b.status === "ISSUED" && b.payment_status !== "PAID" && b.balance !== null);
  const money: NextStep<PurchaseStep> | null = !admin
    ? null
    : draft
      ? { text: "docPage.nextIssueBill", invoice: draft, main: "openBill" }
      : unpaid
        ? { text: unpaid.is_overdue ? "docPage.nextPayBillLate" : "docPage.nextPayBill", invoice: unpaid, main: "pay" }
        : bills.length === 0
          ? { text: "docPage.nextBill", main: "recordBill" }
          : null;
  if (status === "PARTIALLY_RECEIVED") return { text: "docPage.nextReceiveRest", main: "receive", other: money?.main };
  return money ?? { text: admin ? "docPage.allDone" : "docPage.receivedDone" };
}

export const canCancelPurchase = (status: string) => status === "DRAFT" || status === "CONFIRMED";
