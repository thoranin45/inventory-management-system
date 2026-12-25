import { describe, expect, it } from "vitest";

import type { BillingDetail } from "@/lib/api/schemas/payments";
import { nextBillingStep } from "./next-step";

const item = (invoice_id: number, current_balance: string, invoice_status = "ISSUED") => ({ invoice_id, current_balance, invoice_status });
const note = (over: object = {}) =>
  ({ status: "ISSUED", payment_due_date: "2099-12-31", items: [item(5, "700.00"), item(6, "250.50"), item(7, "0.00")], ...over }) as unknown as BillingDetail;

describe("nextBillingStep", () => {
  it("is to collect what its invoices still have to be paid", () => {
    expect(nextBillingStep(note())).toEqual({ text: "docPage.nextBilling", main: "pay", open: [5, 6], owed: "950.50", collected: false });
  });

  it("says when it should have been paid already", () => {
    expect(nextBillingStep(note({ payment_due_date: "2020-01-01" })).text).toBe("docPage.nextBillingLate");
    expect(nextBillingStep(note({ payment_due_date: null })).text).toBe("docPage.nextBilling");
  });

  it("is collected once every invoice that still counts is paid", () => {
    const paid = nextBillingStep(note({ items: [item(5, "0.00"), item(6, "250.00", "VOID")] }));
    expect(paid).toMatchObject({ text: "docPage.billingCollected", collected: true, open: [] });
    expect(paid.main).toBeUndefined();
  });

  it("has nothing to collect when all its invoices were voided", () => {
    expect(nextBillingStep(note({ items: [item(5, "700.00", "VOID")] }))).toMatchObject({ text: "docPage.billingNothing", collected: false });
  });

  it("a draft is issued first, and a voided one is done with", () => {
    expect(nextBillingStep(note({ status: "DRAFT" }))).toMatchObject({ main: "issue", other: "edit" });
    expect(nextBillingStep(note({ status: "VOID" })).main).toBeUndefined();
  });
});
