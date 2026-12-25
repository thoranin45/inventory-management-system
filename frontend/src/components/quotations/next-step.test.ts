import { describe, expect, it } from "vitest";

import { nextQuotationStep } from "./next-step";

const next = (status: string, over: { is_expired?: boolean; revised_by_id?: number | null } = {}) =>
  nextQuotationStep({ status, is_expired: false, revised_by_id: null, ...over } as Parameters<typeof nextQuotationStep>[0]);

describe("nextQuotationStep", () => {
  it("leads from the draft to the sales order", () => {
    expect(next("DRAFT")).toEqual({ text: "docPage.nextIssueQuote", main: "issue", other: "edit" });
    expect(next("ISSUED")).toEqual({ text: "docPage.nextAnswer", main: "accept", other: "reject" });
    expect(next("ACCEPTED")).toEqual({ text: "docPage.nextConvert", main: "convert" });
    expect(next("CONVERTED")).toEqual({ text: "docPage.quoteConverted", main: "openOrder" });
  });

  it("offers a new one when it was turned down or has expired", () => {
    expect(next("REJECTED")).toEqual({ text: "docPage.quoteDeclined", main: "revise" });
    expect(next("ISSUED", { is_expired: true })).toEqual({ text: "docPage.quoteExpired", main: "revise" });
  });

  it("one that has been revised leads to its revision", () => {
    expect(next("REJECTED", { revised_by_id: 8 })).toEqual({ text: "docPage.quoteReplaced", main: "openRevision" });
  });

  it("a voided one is done with", () => {
    expect(next("VOID").main).toBeUndefined();
  });
});
