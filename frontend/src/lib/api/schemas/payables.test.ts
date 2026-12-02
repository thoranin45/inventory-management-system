import { describe, expect, it } from "vitest";

import { billActions, billPreview, billTabQuery, lineTotal, toVoucherPayload, voucherFormInput } from "./payables";

describe("payables helpers", () => {
  it("lineTotal rounds half up to 2 dp like the server", () => {
    expect(lineTotal("1.005", "1.00")).toBe("1.01");
    expect(lineTotal("3", "33.33")).toBe("99.99");
    expect(lineTotal("0.125", "0.10")).toBe("0.01");
    expect(lineTotal("abc", "1")).toBe("0.00");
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
    const base = { supplier_id: 2, paid_date: "2026-12-02", method: "CASH" as const, reference: "", notes: "" };
    const over = voucherFormInput.safeParse({
      ...base, lines: [{ supplier_bill_id: 4, balance: "100.00", amount: "95", wht_amount: "6", wht_certificate_no: "" }],
    });
    expect(over.success).toBe(false);
    const ok = voucherFormInput.parse({
      ...base,
      lines: [
        { supplier_bill_id: 4, balance: "100.00", amount: "97", wht_amount: "3", wht_certificate_no: "" },
        { supplier_bill_id: 5, balance: "50.00", amount: "", wht_amount: "", wht_certificate_no: "" },
      ],
    });
    expect(toVoucherPayload(ok, "abcdefgh1234").allocations).toEqual([
      { supplier_bill_id: 4, amount: "97", wht_amount: "3", wht_certificate_no: null },
    ]);
  });
});
