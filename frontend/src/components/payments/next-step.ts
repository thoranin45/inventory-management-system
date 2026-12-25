import type { BillingDetail } from "@/lib/api/schemas/payments";
import { businessToday } from "@/lib/business-date";
import { compareDecimals, sumDecimals } from "@/lib/decimal";
import type { MessageKey } from "@/lib/i18n/translate";

export type BillingStep = "issue" | "edit" | "pay";

export interface BillingNext {
  text: MessageKey;
  main?: BillingStep;
  other?: BillingStep;
  /** the invoices still to be paid, and what they come to */
  open: number[];
  owed: string;
  /** every invoice that counts is paid */
  collected: boolean;
}

/**
 * The one thing to do next with a billing note. It has no balance of its own:
 * what is still to be collected is what its invoices still have to be paid.
 */
export function nextBillingStep(note: BillingDetail): BillingNext {
  const live = note.items.filter((i) => i.invoice_status === "ISSUED");
  const unpaid = live.filter((i) => compareDecimals(i.current_balance ?? "0", "0") > 0);
  const state = { open: unpaid.map((i) => i.invoice_id), owed: sumDecimals(unpaid.map((i) => i.current_balance ?? "0"), 2), collected: false };
  if (note.status === "DRAFT") return { ...state, text: "docPage.nextIssueBilling", main: "issue", other: "edit" };
  if (note.status === "VOID") return { ...state, text: "docPage.voidDone" };
  if (unpaid.length > 0) {
    const late = !!note.payment_due_date && note.payment_due_date < businessToday();
    return { ...state, text: late ? "docPage.nextBillingLate" : "docPage.nextBilling", main: "pay" };
  }
  if (live.length === 0) return { ...state, text: "docPage.billingNothing" };
  return { ...state, text: "docPage.billingCollected", collected: true };
}
