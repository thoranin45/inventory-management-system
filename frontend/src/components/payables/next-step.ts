import { billActions, type BillDetail } from "@/lib/api/schemas/payables";
import { compareDecimals, isZero } from "@/lib/decimal";
import type { MessageKey } from "@/lib/i18n/translate";

export type BillStep = "issue" | "edit" | "pay";
type Bill = Pick<BillDetail, "status" | "balance" | "paid_total" | "is_overdue">;

/** Whether the supplier still has to be paid some of it. */
export const isUnpaid = (bill: Bill) => bill.status === "ISSUED" && compareDecimals(bill.balance, "0") > 0;

export const allowedForBill = (bill: Bill) => billActions(bill.status, !isZero(bill.paid_total), isUnpaid(bill));

/** Why an issued bill can't be voided now, if it can't. */
export const billVoidBlock = (bill: Bill): MessageKey | undefined =>
  bill.status === "ISSUED" && !isZero(bill.paid_total) ? "payables.voidBlocked" : undefined;

/** The one thing to do next with a supplier's bill. The backend checks every step again. */
export function nextBillStep(bill: Bill): { text: MessageKey; main?: BillStep; other?: BillStep } {
  if (bill.status === "DRAFT") return { text: "docPage.nextIssueThisBill", main: "issue", other: "edit" };
  if (bill.status === "VOID") return { text: "docPage.voidDone" };
  if (!isUnpaid(bill)) return { text: "docPage.invoiceSettled" };
  return { text: bill.is_overdue ? "docPage.nextPayLate" : "docPage.nextPay", main: "pay" };
}
