import { describe, expect, it } from "vitest";

import { allowedForBill, billVoidBlock, nextBillStep } from "./next-step";

const bill = (over: object = {}) => ({ status: "ISSUED", balance: "535.00", paid_total: "0.00", is_overdue: false, ...over });

describe("a supplier's bill: what to do next", () => {
  it("a draft is checked and issued", () => {
    expect(nextBillStep(bill({ status: "DRAFT" }))).toEqual({ text: "docPage.nextIssueThisBill", main: "issue", other: "edit" });
  });

  it("an issued one is paid, all or what is left of it", () => {
    expect(nextBillStep(bill())).toEqual({ text: "docPage.nextPay", main: "pay" });
    expect(nextBillStep(bill({ is_overdue: true, balance: "0.01", paid_total: "534.99" }))).toEqual({ text: "docPage.nextPayLate", main: "pay" });
  });

  it("once it is paid or voided there is nothing left to do", () => {
    expect(nextBillStep(bill({ balance: "0.00", paid_total: "535.00" }))).toEqual({ text: "docPage.invoiceSettled" });
    expect(nextBillStep(bill({ status: "VOID" }))).toEqual({ text: "docPage.voidDone" });
  });

  it("a voucher stands in the way of voiding it, and the page says so", () => {
    expect([allowedForBill(bill()).void, billVoidBlock(bill())]).toEqual([true, undefined]);
    const part = bill({ balance: "35.00", paid_total: "500.00" });
    expect([allowedForBill(part).void, billVoidBlock(part)]).toEqual([false, "payables.voidBlocked"]);
    expect(billVoidBlock(bill({ status: "VOID" }))).toBeUndefined();
  });
});
