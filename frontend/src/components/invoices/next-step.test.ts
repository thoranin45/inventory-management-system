import { describe, expect, it } from "vitest";

import type { AdjustmentDetail, InvoiceDetail } from "@/lib/api/schemas/invoices";
import { invoiceVoidBlock, isOwed, nextInvoiceStep, nextNoteStep } from "./next-step";

const invoice = (over: Partial<InvoiceDetail> = {}) =>
  ({ status: "ISSUED", balance: "700.00", is_overdue: false, adjustments: [], payments: [], refunds: [], ...over }) as unknown as InvoiceDetail;
const made = (status: string) => [{ id: 1, status }] as never;

describe("nextInvoiceStep", () => {
  it.each([
    [{ status: "DRAFT" }, { text: "docPage.nextIssueInvoice", main: "issue", other: "edit" }],
    [{}, { text: "docPage.nextCollect", main: "pay" }],
    [{ is_overdue: true }, { text: "docPage.nextCollectLate", main: "pay" }],
    [{ balance: "0.00" }, { text: "docPage.invoiceSettled" }],
    [{ status: "VOID", balance: "0.00" }, { text: "docPage.voidDone" }],
  ])("%o", (over, step) => {
    expect(nextInvoiceStep(invoice(over as Partial<InvoiceDetail>))).toEqual(step);
  });

  it("a draft and a voided invoice owe nothing yet, or any more", () => {
    expect([invoice(), invoice({ status: "DRAFT" }), invoice({ status: "VOID" }), invoice({ balance: "0.00" })].map(isOwed)).toEqual([true, false, false, false]);
  });
});

describe("invoiceVoidBlock", () => {
  it("what was made from it stands in the way, the hardest to undo first", () => {
    const all = { refunds: made("DONE"), payments: made("ISSUED"), adjustments: made("ISSUED") };
    expect(invoiceVoidBlock(invoice(all))).toBe("invoices.voidBlockedByRefund");
    expect(invoiceVoidBlock(invoice({ ...all, refunds: [] }))).toBe("invoices.voidBlockedByReceipt");
    expect(invoiceVoidBlock(invoice({ adjustments: made("ISSUED") }))).toBe("invoices.voidBlocked");
  });

  it("what was voided or is still a draft does not", () => {
    expect(invoiceVoidBlock(invoice({ payments: made("VOID"), adjustments: made("DRAFT") }))).toBeUndefined();
  });

  it("only an issued invoice is asked about", () => {
    expect(invoiceVoidBlock(invoice({ status: "DRAFT", payments: made("ISSUED") }))).toBeUndefined();
  });
});

describe("nextNoteStep", () => {
  it.each([
    [{ status: "DRAFT" }, { text: "docPage.nextIssueNote", main: "issue", other: "edit" }],
    [{ status: "ISSUED" }, { text: "docPage.noteApplied" }],
    [{ status: "ISSUED", refunded: true }, { text: "docPage.noteRefunded" }],
    [{ status: "VOID" }, { text: "docPage.voidDone" }],
  ])("%o", (note, step) => {
    expect(nextNoteStep(note as AdjustmentDetail)).toEqual(step);
  });
});
