import type { LinkedDocument } from "@/lib/api/schemas/document-trail";
import {
  COMPLETE_STARTABLE_STATUS,
  ONE_STEP_SHIP_STATUSES,
  RETURNABLE_STATUSES,
  SHIP_STARTABLE_STATUS,
} from "@/lib/api/schemas/sales";
import { isAdmin, type Role } from "@/lib/auth/permissions";
import type { MessageKey } from "@/lib/i18n/translate";

export type SalesStep =
  | "confirm"
  | "shipNow"
  | "pick"
  | "pack"
  | "ship"
  | "createInvoice"
  | "openInvoice"
  | "receivePayment"
  | "complete";

export interface NextStep<S> {
  /** what to do now, in one sentence */
  text: MessageKey;
  /** the invoice the sentence is about */
  invoice?: LinkedDocument;
  main?: S;
  other?: S;
}

const has = (statuses: readonly string[], status: string) => statuses.includes(status);

/** The invoice that counts: a void one is as good as none, and one still owed comes first. */
export function currentInvoice(links: readonly LinkedDocument[]): LinkedDocument | undefined {
  const live = links.filter((l) => l.kind === "INVOICE" && l.status !== "VOID");
  return live.find((l) => l.status === "DRAFT") ?? live.find((l) => owed(l)) ?? live.at(-1);
}
const owed = (invoice: LinkedDocument) => invoice.status === "ISSUED" && invoice.payment_status !== "PAID" && invoice.balance !== null;

/** The one thing to do next with a sales order, for this person. The backend checks every step again. */
export function nextSalesStep(status: string, links: readonly LinkedDocument[], role: Role, channel?: string): NextStep<SalesStep> {
  const admin = isAdmin(role);
  const shipNow = admin && has(ONE_STEP_SHIP_STATUSES, status) ? "shipNow" : undefined;
  switch (status) {
    case "DRAFT":
      return admin ? { text: "docPage.nextConfirm", main: "confirm", other: shipNow } : { text: "docPage.waitConfirm" };
    case "CONFIRMED":
      return { text: "docPage.nextPick", main: "pick", other: shipNow };
    case "PICKING":
      return { text: "docPage.nextPicking", main: "pick" };
    case "PACKING":
      return { text: "docPage.nextPack", main: "pack" };
    case SHIP_STARTABLE_STATUS:
      return { text: "docPage.nextShip", main: "ship" };
    case "CANCELLED":
      return { text: "docPage.cancelledDone" };
  }
  // shipped: what is left is the money, which is an Admin's work
  if (!admin) return { text: "docPage.shippedDone" };
  const complete = status === COMPLETE_STARTABLE_STATUS ? ("complete" as const) : undefined;
  const invoice = currentInvoice(links);
  if (!invoice) return { text: "docPage.nextInvoice", main: "createInvoice", other: complete };
  if (invoice.status === "DRAFT") return { text: "docPage.nextIssue", invoice, main: "openInvoice", other: complete };
  if (owed(invoice)) {
    return { text: invoice.is_overdue ? "docPage.nextPaymentLate" : "docPage.nextPayment", invoice, main: "receivePayment", other: complete };
  }
  if (!complete) return { text: "docPage.allDone" };
  // a sale at the counter ends when it is paid: closing it as well is not a task
  if (channel === "STORE") return { text: "docPage.storeDone", other: complete };
  return { text: "docPage.nextComplete", main: complete };
}

export const canReturn = (status: string) => has(RETURNABLE_STATUSES, status);
export const canCancelSale = (status: string) => has(["DRAFT", "CONFIRMED", "PICKING", "PACKING", SHIP_STARTABLE_STATUS], status);
