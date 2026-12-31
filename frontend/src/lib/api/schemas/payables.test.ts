import { describe, expect, it } from "vitest";

import { billActions, billPreview, billTabQuery, lineTotal, toBillPayload, toVoucherPayload } from "./payables";
import { paymentFormInput } from "./payments";

describe("payables helpers", () => {
  it("lineTotal rounds half up to 2 dp like the server", () => {
    expect(lineTotal("1.005", "1.00")).toBe("1.01");
    expect(lineTotal("3", "33.33")).toBe("99.99");
    expect(lineTotal("0.125", "0.10")).toBe("0.01");
    expect(lineTotal("abc", "1")).toBe("0.00");
  });

  it("a line in cartons: the price is for one carton, and an order line takes its unit from the order", () => {
    expect(lineTotal("24", "90.00", "12.000")).toBe("180.00");
    expect(lineTotal("5", "100", "12")).toBe("41.67");
    const unit = { unit_id: 4, unit_name: "carton", unit_factor: "12.000", base_unit_name: "bottle" };
    const line = { product_id: 3, expense_account_id: null, description: "Water", quantity: "24", unit_price: "90", max_quantity: null, unit };
    const form = {
      supplier_id: 2, purchase_order_id: 9, supplier_invoice_no: "", supplier_invoice_date: "", credit_days: "", discount_amount: "", vat_amount: "", notes: "",
      items: [{ ...line, purchase_order_item_id: 11 }, { ...line, purchase_order_item_id: null }],
    };
    expect(billPreview(form).subtotal).toBe("360.00");
    const [ordered, free] = toBillPayload(form).items;
    expect(ordered).not.toHaveProperty("unit_id");
    expect(free).toMatchObject({ quantity: "24", unit_id: 4, unit_factor: "12.000" });
  });

  it("billPreview: subtotal - discount + VAT", () => {
    const items = [{ quantity: "2", unit_price: "100.00" }, { quantity: "1.5", unit_price: "10.00" }] as never;
    expect(billPreview({ items, discount_amount: "15", vat_amount: "14.00" })).toEqual({ subtotal: "215.00", total: "214.00" });
  });

  it("billActions follow the status and payments", () => {
    expect(billActions("DRAFT", false, true)).toMatchObject({ edit: true, remove: true, issue: true, void: false, pay: false });
    expect(billActions("ISSUED", false, true)).toMatchObject({ edit: false, void: true, pay: true });
    expect(billActions("ISSUED", true, false)).toMatchObject({ void: false, pay: false });
    expect(billActions("VOID", false, false)).toMatchObject({ edit: false, void: false, pay: false });
  });

  it("bill tabs map to the list query", () => {
    expect(billTabQuery("OPEN")).toEqual({ payment: "open" });
    expect(billTabQuery("PAID")).toEqual({ payment: "paid" });
    expect(billTabQuery("OVERDUE")).toEqual({ status: "OVERDUE" });
    expect(billTabQuery("all")).toEqual({});
  });

  it("voucher form refuses more than a bill's balance and drops empty lines", () => {
    const base = { paid_on: "2026-12-02", method: "CASH" as const, reference: "", notes: "" };
    const over = paymentFormInput.safeParse({
      ...base, lines: [{ document_id: 4, balance: "100.00", amount: "95", wht_amount: "6", wht_certificate_no: "" }],
    });
    expect(over.success).toBe(false);
    const ok = paymentFormInput.parse({
      ...base,
      lines: [
        { document_id: 4, balance: "100.00", amount: "97", wht_amount: "3", wht_certificate_no: "" },
        { document_id: 5, balance: "50.00", amount: "", wht_amount: "", wht_certificate_no: "" },
      ],
    });
    expect(toVoucherPayload(2, ok, "abcdefgh1234")).toEqual({
      supplier_id: 2,
      paid_date: "2026-12-02",
      method: "CASH",
      reference: null,
      notes: null,
      client_request_id: "abcdefgh1234",
      allocations: [{ supplier_bill_id: 4, amount: "97", wht_amount: "3", wht_certificate_no: null }],
    });
  });
});
