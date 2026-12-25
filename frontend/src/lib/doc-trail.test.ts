import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { arriveAt, documentHref, followTrail, resetTrail, startFrom, startTrail, stopHref, useArrival, useDocTrail, type TrailStop } from "./doc-trail";

const ORDER: TrailStop = { kind: "SALES_ORDER", id: 122, number: "SO-000122" };
const INVOICE: TrailStop = { kind: "INVOICE", id: 9, number: "INV-2026-0122" };
const RECEIPT: TrailStop = { kind: "PAYMENT_RECEIPT", id: 4, number: "RC-2026-0112" };
const BILL: TrailStop = { kind: "SUPPLIER_BILL", id: 9, number: "BL-2026-0009" };
const NOTE: TrailStop = { kind: "BILLING_NOTE", id: 2, number: "BN-2026-0002" };

const trailOf = (stop: TrailStop) => renderHook(() => useDocTrail(stop)).result.current;
const numbers = (stop: TrailStop) => trailOf(stop).stops.map((s) => s.number);
/** as the page does it: the link is pressed, then the document is on the screen */
const goTo = (stop: TrailStop, address = `/x/${stop.kind}/${stop.id}`) => {
  followTrail();
  arriveAt(stop, address);
};

beforeEach(() => {
  resetTrail();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/sales?status=SHIPPED&page=2");
});

describe("the trail of documents", () => {
  it("starts at the list, as it was left, and grows with each document opened from another", () => {
    startTrail("SALES_ORDER", [{ id: 123 }, { id: 122 }]);
    arriveAt(ORDER, "/sales/122");
    expect(trailOf(ORDER).list).toEqual({ href: "/sales?status=SHIPPED&page=2", kind: "SALES_ORDER", ids: [123, 122] });
    goTo(INVOICE);
    goTo(RECEIPT);
    expect(numbers(RECEIPT)).toEqual(["SO-000122", "INV-2026-0122", "RC-2026-0112"]);
  });

  it("goes back to a document that is already in it, and never shows one twice", () => {
    startTrail("SALES_ORDER");
    arriveAt(ORDER, "/sales/122");
    goTo(INVOICE);
    goTo(RECEIPT);
    goTo(INVOICE); // the receipt links to its invoice
    expect(numbers(INVOICE)).toEqual(["SO-000122", "INV-2026-0122"]);
    // from there to another document: the receipt that was gone back from is left out
    goTo(NOTE);
    expect(numbers(NOTE)).toEqual(["SO-000122", "INV-2026-0122", "BN-2026-0002"]);
  });

  it("starts again with a document opened from a list or by its address", () => {
    startTrail("SALES_ORDER");
    arriveAt(ORDER, "/sales/122");
    goTo(INVOICE);
    arriveAt(RECEIPT, "/payment-receipts/4"); // typed in, or from the menu
    expect(trailOf(RECEIPT)).toMatchObject({ list: null, stops: [RECEIPT] });
    startTrail("INVOICE");
    arriveAt(INVOICE, "/invoices");
    expect(numbers(INVOICE)).toEqual(["INV-2026-0122"]);
  });

  it("is found again by address: Reload and the browser's Back", () => {
    startTrail("SALES_ORDER");
    arriveAt(ORDER, "/sales/122");
    goTo(INVOICE, "/invoices/9");
    resetTrail(); // the page was loaded again
    arriveAt(INVOICE, "/invoices/9");
    expect(numbers(INVOICE)).toEqual(["SO-000122", "INV-2026-0122"]);
    arriveAt(ORDER, "/sales/122"); // Back
    expect(numbers(ORDER)).toEqual(["SO-000122"]);
    expect(trailOf(ORDER).list?.href).toBe("/sales?status=SHIPPED&page=2");
  });

  it("takes a list that a link opened a panel on without that panel", () => {
    window.history.replaceState(null, "", "/supplier-bills?q=mae&open=9");
    startTrail("SUPPLIER_BILL");
    arriveAt(BILL, "/supplier-bills");
    expect(trailOf(BILL).list?.href).toBe("/supplier-bills?q=mae");
  });

  it("keeps the list, not the documents, when the next one of the list is opened", () => {
    startTrail("SALES_ORDER", [{ id: 122 }, { id: 121 }]);
    arriveAt(ORDER, "/sales/122");
    goTo(INVOICE);
    startFrom(trailOf(ORDER).list!);
    const next = { ...ORDER, id: 121, number: "SO-000121" };
    arriveAt(next, "/sales/121");
    expect(numbers(next)).toEqual(["SO-000121"]);
    expect(trailOf(next).list?.ids).toEqual([122, 121]);
  });

  it("is noted when a document appears, and again when what was over it closes", () => {
    startTrail("SALES_ORDER");
    const page = renderHook(({ covered }) => useArrival(covered ? null : ORDER), { initialProps: { covered: false } });
    page.rerender({ covered: true });
    act(() => goTo(INVOICE));
    expect(numbers(INVOICE)).toHaveLength(2);
    page.rerender({ covered: false });
    act(() => goTo(RECEIPT));
    expect(numbers(RECEIPT)).toEqual(["SO-000122", "RC-2026-0112"]); // opened from the order, not from the invoice
  });

  it("works without storage that can be read", () => {
    window.sessionStorage.setItem("ims.doc-trails", "{broken");
    arriveAt(ORDER, "/sales/122");
    expect(numbers(ORDER)).toEqual(["SO-000122"]);
  });
});

describe("where a step leads", () => {
  it("orders and the documents of the sales side have a page; bills and vouchers open beside their list", () => {
    expect(documentHref("SALES_ORDER", 5)).toBe("/sales/5");
    expect(documentHref("PURCHASE_ORDER", 5)).toBe("/purchase-orders/5");
    expect(documentHref("QUOTATION", 5)).toBe("/quotations/5");
    expect(documentHref("INVOICE", 5)).toBe("/invoices/5");
    expect(documentHref("ADJUSTMENT_NOTE", 5)).toBe("/adjustment-notes/5");
    expect(documentHref("BILLING_NOTE", 5)).toBe("/billing-notes/5");
    expect(documentHref("PAYMENT_RECEIPT", 5)).toBe("/payment-receipts/5");
    expect(documentHref("SUPPLIER_BILL", 5)).toBe("/supplier-bills?open=5");
    expect(documentHref("PAYMENT_VOUCHER", 5)).toBe("/payment-vouchers?open=5");
  });

  it("back to a panel of the list itself keeps the list's filters", () => {
    expect(stopHref(BILL, { href: "/supplier-bills?q=mae", kind: "SUPPLIER_BILL", ids: [] })).toBe("/supplier-bills?q=mae&open=9");
    expect(stopHref(BILL, { href: "/purchase-orders?q=mae", kind: "PURCHASE_ORDER", ids: [] })).toBe("/supplier-bills?open=9");
    expect(stopHref(INVOICE, { href: "/invoices?q=mae", kind: "INVOICE", ids: [] })).toBe("/invoices/9");
    expect(stopHref(ORDER, { href: "/sales?q=mae", kind: "SALES_ORDER", ids: [] })).toBe("/sales/122");
  });
});
