import { describe, expect, it } from "vitest";

import { nextPurchaseStep, canCancelPurchase } from "@/components/purchase-orders/next-step";
import type { LinkedDocument, LinkedKind } from "@/lib/api/schemas/document-trail";
import { canCancelSale, canReturn, currentInvoice, nextSalesStep } from "./next-step";

const doc = (kind: LinkedKind, id: number, over: Partial<LinkedDocument> = {}): LinkedDocument => ({
  kind, id, number: `N-${id}`, status: "ISSUED", amount: "100.00", balance: "100.00", payment_status: "UNPAID", is_overdue: false, due_date: "2027-01-17", ...over,
});
const DRAFT = { status: "DRAFT", number: null, balance: null, payment_status: null };
const PAID = { payment_status: "PAID", balance: "0.00" };
const VOID = { status: "VOID", balance: null };

const sale = (status: string, role: "ADMIN" | "WAREHOUSE", ...links: LinkedDocument[]) => {
  const { text, main, other, invoice } = nextSalesStep(status, links, role);
  return [text.replace("docPage.", ""), main, other, invoice?.id].filter((x) => x !== undefined);
};
const buy = (status: string, role: "ADMIN" | "WAREHOUSE", ...links: LinkedDocument[]) => {
  const { text, main, other, invoice } = nextPurchaseStep(status, links, role);
  return [text.replace("docPage.", ""), main, other, invoice?.id].filter((x) => x !== undefined);
};

describe("nextSalesStep", () => {
  it("until it ships, it is the warehouse's work; only an admin confirms, or ships at once", () => {
    expect(sale("DRAFT", "ADMIN")).toEqual(["nextConfirm", "confirm", "shipNow"]);
    expect(sale("DRAFT", "WAREHOUSE")).toEqual(["waitConfirm"]);
    expect(sale("CONFIRMED", "ADMIN")).toEqual(["nextPick", "pick", "shipNow"]);
    expect(sale("CONFIRMED", "WAREHOUSE")).toEqual(["nextPick", "pick"]);
    expect(sale("PICKING", "ADMIN")).toEqual(["nextPicking", "pick"]);
    expect(sale("PACKING", "WAREHOUSE")).toEqual(["nextPack", "pack"]);
    expect(sale("READY_TO_SHIP", "WAREHOUSE")).toEqual(["nextShip", "ship"]);
  });

  it("after it ships, an admin sees to the invoice, then to the money, then closes it", () => {
    expect(sale("SHIPPED", "ADMIN")).toEqual(["nextInvoice", "createInvoice", "complete"]);
    expect(sale("SHIPPED", "ADMIN", doc("INVOICE", 1, DRAFT))).toEqual(["nextIssue", "openInvoice", "complete", 1]);
    expect(sale("SHIPPED", "ADMIN", doc("INVOICE", 1))).toEqual(["nextPayment", "receivePayment", "complete", 1]);
    expect(sale("SHIPPED", "ADMIN", doc("INVOICE", 1, { is_overdue: true }))).toEqual(["nextPaymentLate", "receivePayment", "complete", 1]);
    expect(sale("SHIPPED", "ADMIN", doc("INVOICE", 1, PAID))).toEqual(["nextComplete", "complete"]);
  });

  it("a paid sale at the counter leaves nothing to do, one that is owed does", () => {
    expect(nextSalesStep("SHIPPED", [doc("INVOICE", 1, PAID)], "ADMIN", "STORE")).toEqual({ text: "docPage.storeDone", other: "complete" });
    expect(nextSalesStep("SHIPPED", [doc("INVOICE", 1)], "ADMIN", "STORE").main).toBe("receivePayment");
    expect(nextSalesStep("COMPLETED", [doc("INVOICE", 1, PAID)], "ADMIN", "STORE")).toEqual({ text: "docPage.allDone" });
  });

  it("a closed order that is still owed asks for the money, and one that is paid for nothing", () => {
    expect(sale("COMPLETED", "ADMIN", doc("INVOICE", 1))).toEqual(["nextPayment", "receivePayment", 1]);
    expect(sale("COMPLETED", "ADMIN", doc("INVOICE", 1, PAID))).toEqual(["allDone"]);
    expect(sale("COMPLETED", "WAREHOUSE", doc("INVOICE", 1))).toEqual(["shippedDone"]);
    expect(sale("CANCELLED", "ADMIN")).toEqual(["cancelledDone"]);
  });

  it("a void invoice counts as none, and a receipt is no invoice", () => {
    expect(currentInvoice([doc("INVOICE", 1, VOID), doc("PAYMENT_RECEIPT", 2)])).toBeUndefined();
    expect(currentInvoice([doc("INVOICE", 1, VOID), doc("INVOICE", 2, PAID), doc("INVOICE", 3)])?.id).toBe(3);
  });

  it("goods come back only after they left, and only an order that has not left is cancelled", () => {
    const all = ["DRAFT", "CONFIRMED", "PICKING", "PACKING", "READY_TO_SHIP", "SHIPPED", "COMPLETED", "CANCELLED"];
    expect(all.filter(canReturn)).toEqual(["SHIPPED", "COMPLETED"]);
    expect(all.filter(canCancelSale)).toEqual(["DRAFT", "CONFIRMED", "PICKING", "PACKING", "READY_TO_SHIP"]);
  });
});

describe("nextPurchaseStep", () => {
  it("confirm, then receive", () => {
    expect(buy("DRAFT", "ADMIN")).toEqual(["nextConfirmPo", "confirm"]);
    expect(buy("DRAFT", "WAREHOUSE")).toEqual(["waitConfirm"]);
    expect(buy("CONFIRMED", "WAREHOUSE")).toEqual(["nextReceive", "receive"]);
  });

  it("while goods are still to come, receiving is first and the bill is beside it", () => {
    expect(buy("PARTIALLY_RECEIVED", "ADMIN")).toEqual(["nextReceiveRest", "receive", "recordBill"]);
    expect(buy("PARTIALLY_RECEIVED", "WAREHOUSE")).toEqual(["nextReceiveRest", "receive"]);
  });

  it("once everything is here: the bill, its approval, then the payment", () => {
    expect(buy("RECEIVED", "ADMIN")).toEqual(["nextBill", "recordBill"]);
    expect(buy("RECEIVED", "ADMIN", doc("SUPPLIER_BILL", 5, DRAFT))).toEqual(["nextIssueBill", "openBill", 5]);
    expect(buy("RECEIVED", "ADMIN", doc("SUPPLIER_BILL", 5))).toEqual(["nextPayBill", "pay", 5]);
    expect(buy("RECEIVED", "ADMIN", doc("SUPPLIER_BILL", 5, { is_overdue: true }))).toEqual(["nextPayBillLate", "pay", 5]);
    expect(buy("RECEIVED", "ADMIN", doc("SUPPLIER_BILL", 5, PAID))).toEqual(["allDone"]);
    expect(buy("RECEIVED", "ADMIN", doc("SUPPLIER_BILL", 5, VOID))).toEqual(["nextBill", "recordBill"]);
    expect(buy("RECEIVED", "WAREHOUSE", doc("SUPPLIER_BILL", 5))).toEqual(["receivedDone"]);
  });

  it("only one that nothing has come in for can be cancelled", () => {
    expect(["DRAFT", "CONFIRMED", "PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED"].filter(canCancelPurchase)).toEqual(["DRAFT", "CONFIRMED"]);
  });
});
