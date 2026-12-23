import { describe, expect, it } from "vitest";

import { discountedLinePreview } from "@/components/invoices/charge-lines";
import { lineRemaining, netUnitPrice } from "@/components/invoices/adjustment-form";
import { businessYear } from "@/components/invoices/revenue-card";
import { formMessage } from "@/lib/order-copy";
import {
  adjustmentActions,
  adjustmentDraftInput,
  invoiceActions,
  invoiceDraftInput,
  invoiceItemSchema,
  invoiceRowSchema,
  toAdjustmentPayload,
  serviceInvoiceInput,
  toInvoicePayload,
  toServiceInvoicePayload,
} from "./invoices";

const charge = { item_type: "SHIPPING" as const, description: "ค่าจัดส่ง", quantity: "1", unit_price: "150", discount_amount: "" };
const line = { invoice_item_id: 1, quantity: "1.500", unit_price: "10.00", description: "" };

describe("invoice schemas", () => {
  it("parses a list row with decimal strings", () => {
    const row = invoiceRowSchema.parse({
      id: 1, invoice_number: "INV-2026-0001", status: "ISSUED", is_overdue: true, sales_order_id: 4,
      customer_id: 2, credit_days: 30, vat_amount: "0.00", grand_total: "100.00", adjusted_total: "0.00", balance: "100.00",
    });
    expect(row.is_overdue).toBe(true);
  });

  it("draft form: credit days 0..365, discount blank or money", () => {
    const ok = invoiceDraftInput.safeParse({ credit_days: 0, notes: "", items: [{ line_no: 1, discount_amount: "" }], charges: [] });
    expect(ok.success).toBe(true);
    expect(invoiceDraftInput.safeParse({ credit_days: 366, items: [], charges: [] }).success).toBe(false);
    expect(invoiceDraftInput.safeParse({ credit_days: Number.NaN, items: [], charges: [] }).success).toBe(false);
    expect(invoiceDraftInput.safeParse({ credit_days: 30, items: [{ line_no: 1, discount_amount: "1.234" }], charges: [] }).success).toBe(false);
  });

  it("invoice payload: blank discount is 0 and blank description keeps the current one", () => {
    expect(
      toInvoicePayload({ credit_days: 15, notes: "", items: [{ line_no: 2, discount_amount: "", description: "" }], charges: [charge] }),
    ).toEqual({
      credit_days: 15, notes: null, items: [{ line_no: 2, discount_amount: "0", description: null }],
      charges: [{ item_type: "SHIPPING", description: "ค่าจัดส่ง", quantity: "1", unit_price: "150", discount_amount: "0" }],
    });
  });

  it("services only: a customer, at least one line, blank credit days = the customer's terms", () => {
    const base = { customer_id: 3, credit_days: "", notes: "", charges: [charge] };
    expect(serviceInvoiceInput.safeParse(base).success).toBe(true);
    expect(toServiceInvoicePayload(base)).toMatchObject({ customer_id: 3, credit_days: null, notes: null });
    expect(toServiceInvoicePayload({ ...base, credit_days: "0" }).credit_days).toBe(0);
    expect(serviceInvoiceInput.safeParse({ ...base, customer_id: 0 }).success).toBe(false);
    expect(serviceInvoiceInput.safeParse({ ...base, charges: [] }).success).toBe(false);
    for (const days of ["366", "-1", "1.5", "x"]) expect(serviceInvoiceInput.safeParse({ ...base, credit_days: days }).success, days).toBe(false);
  });

  it("a delivery or service line needs a text, a price, and a discount within the line; every message is translated", () => {
    const messages = (over: Partial<typeof charge>) =>
      (serviceInvoiceInput.safeParse({ customer_id: 3, credit_days: "", charges: [{ ...charge, ...over }] }).error?.issues ?? []).map((i) => i.message);
    expect(messages({ description: "  " })).toEqual(["Say what the charge is for"]);
    expect(messages({ quantity: "0" })).toEqual(["Enter a quantity above 0"]);
    expect(messages({ unit_price: "" })).toEqual(["Enter an amount above 0"]);
    expect(messages({ discount_amount: "1.234" })).toEqual(["Enter an amount like 10.50"]);
    expect(messages({ quantity: "2", discount_amount: "300.01" })).toEqual(["The discount is larger than the line amount"]);
    expect(messages({ quantity: "2", discount_amount: "300" })).toEqual([]);
    for (const over of [{ description: "" }, { quantity: "0" }, { unit_price: "0" }, { discount_amount: "x" }, { discount_amount: "999" }]) {
      for (const message of messages(over)) expect("key" in formMessage(message), message).toBe(true);
    }
  });

  it("an invoice without a sales order, and one from before line types existed, both parse", () => {
    const line = { id: 1, line_no: 1, description: "ค่าติดตั้ง", quantity: "1.000", unit_price: "500.00", discount_amount: "0.00", line_total: "500.00", adjusted_amount: "0.00" };
    expect(invoiceItemSchema.parse({ ...line, item_type: "SERVICE", product_id: null }).item_type).toBe("SERVICE");
    expect(invoiceItemSchema.parse({ ...line, product_id: 8 }).item_type).toBe("PRODUCT");
  });

  it("adjustment form needs a reason, a line, positive amounts and no duplicate lines", () => {
    const base = { invoice_id: 9, sales_return_receipt_id: null, reason: "price fix", items: [line] };
    expect(adjustmentDraftInput.safeParse(base).success).toBe(true);
    expect(adjustmentDraftInput.safeParse({ ...base, reason: " " }).success).toBe(false);
    expect(adjustmentDraftInput.safeParse({ ...base, items: [] }).success).toBe(false);
    expect(adjustmentDraftInput.safeParse({ ...base, items: [{ ...line, invoice_item_id: 0 }] }).success).toBe(false);
    expect(adjustmentDraftInput.safeParse({ ...base, items: [{ ...line, quantity: "0" }] }).success).toBe(false);
    expect(adjustmentDraftInput.safeParse({ ...base, items: [{ ...line, unit_price: "0.00" }] }).success).toBe(false);
    expect(adjustmentDraftInput.safeParse({ ...base, items: [line, line] }).success).toBe(false);
    expect(toAdjustmentPayload(base).items[0].description).toBeNull();
  });

  it("actions follow status; void is blocked while an issued adjustment exists", () => {
    expect(invoiceActions("DRAFT", false)).toMatchObject({ edit: true, issue: true, remove: true, pdf: false, void: false });
    expect(invoiceActions("ISSUED", false)).toMatchObject({ edit: false, void: true, adjust: true, pdf: true });
    expect(invoiceActions("ISSUED", true).void).toBe(false);
    expect(invoiceActions("VOID", false)).toMatchObject({ void: false, adjust: false, pdf: true });
    expect(adjustmentActions("ISSUED")).toMatchObject({ void: true, edit: false, pdf: true });
  });
});

describe("previews", () => {
  it("line after discount, half up per line", () => {
    expect(discountedLinePreview("1.125", "10.01", "")).toBe("11.260");
    expect(discountedLinePreview("2", "100", "15.50")).toBe("184.500");
    expect(discountedLinePreview("24.000", "100", "15.50", "12.000")).toBe("184.500");
    expect(discountedLinePreview("2", "100", "abc")).toBe("200.000");
  });

  it("net unit price rounds down so qty x price never exceeds the line", () => {
    expect(netUnitPrice({ quantity: "3.000", line_total: "100.00" })).toBe("33.33");
    expect(netUnitPrice({ quantity: "0", line_total: "100.00" })).toBe("");
    // 24 bottles billed as 2 cartons of 12: per carton, like the line's own price
    expect(netUnitPrice({ quantity: "24.000", line_total: "190.00", unit_factor: "12.000" })).toBe("95.00");
    expect(lineRemaining({ line_total: "100.00", adjusted_amount: "33.33" })).toBe("66.67");
  });

  it("business year is Bangkok time", () => {
    expect(businessYear(new Date("2026-12-31T17:30:00Z"))).toBe(2027);
    expect(businessYear(new Date("2026-12-31T16:30:00Z"))).toBe(2026);
  });
});
