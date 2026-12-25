import { describe, expect, it } from "vitest";

import type { CounterProduct, RefundLine } from "@/lib/api/schemas/counter-sales";
import {
  addProduct,
  allowanceOf,
  billTotal,
  change,
  changeUnit,
  countedCash,
  discountTotal,
  lineAmount,
  lineTrouble,
  needsApproval,
  newBill,
  notesFor,
  refreshed,
  refundAmount,
  removeLine,
  setCount,
  setDiscount,
  step,
  toSale,
  vatInside,
  type Bill,
} from "./counter-bill";

const CUP: CounterProduct = {
  id: 1, sku: "CUP", name: "Paper cup", unit_name: "pack", price: "55.00", available: "86.000",
  units: [{ unit_id: 3, unit_name: "carton", factor: "20.000", price: "1000.00" }],
};
const TEA: CounterProduct = { id: 2, sku: "TEA", name: "Thai tea", unit_name: "bag", price: "150.00", available: "2.000", units: [] };
const bill = (...add: [CounterProduct, number | null][]): Bill => add.reduce((b, [p, unit]) => addProduct(b, p, unit), newBill("bill-0001"));
const shown = (b: Bill) => b.lines.map((l) => `${l.count} ${l.product.sku}${l.unit_id ? "/carton" : ""}`);

describe("the bill at the counter", () => {
  it("scanning the same thing again adds one more, on top; a carton is a line of its own", () => {
    const b = bill([CUP, null], [TEA, null], [CUP, 3], [CUP, null]);
    expect(shown(b)).toEqual(["2 CUP", "1 CUP/carton", "1 TEA"]);
    expect(b.last).toBe("1:0");
    expect(billTotal(b)).toBe("1260.00"); // 2 x 55 + 1,000 + 150
  });

  it("sends counts in the unit of the stock, the total that was shown, and no price", () => {
    const cartons = setCount({ ...bill([TEA, null], [CUP, 3]), cash: "1000" }, "1:3", "1.5");
    expect(cartons.cash).toBe(""); // any change of the goods asks for the money again
    const b = { ...cartons, cash: "2000", customer: { id: 7, name: "Somchai" } };
    const sale = toSale(b, "1650.00");
    expect(sale).toEqual({
      client_request_id: "bill-0001",
      customer_id: 7,
      items: [{ product_id: 1, quantity: "30", unit_id: 3, unit_factor: "20.000" }, { product_id: 2, quantity: "1" }],
      expected_total: "1650.00",
      payment_method: "CASH",
      cash_received: "2000.00",
    });
    expect(toSale({ ...b, method: "TRANSFER" }, "1.00")).not.toHaveProperty("cash_received");
    expect(JSON.stringify(sale)).not.toContain("price");
  });

  it("rounds each line half up, as the server does", () => {
    const b = setCount(bill([{ ...TEA, price: "0.35" }, null]), "2:0", "0.5");
    expect(lineAmount(b.lines[0])).toBe("0.18");
    expect(vatInside("107.00", "7.00")).toBe("7.00");
    expect(vatInside("145.00", "7.00")).toBe("9.49");
  });

  it("one fewer than one takes the line out; a typed count is kept as typed", () => {
    let b = step(bill([CUP, null], [TEA, null]), "2:0", 1);
    expect(shown(b)).toEqual(["2 TEA", "1 CUP"]);
    b = step(step(b, "2:0", -1), "2:0", -1);
    expect(shown(b)).toEqual(["1 CUP"]);
    expect(shown(step(setCount(b, "1:0", "2.5"), "1:0", 1))).toEqual(["3.5 CUP"]);
    expect(removeLine(b, "1:0").lines).toEqual([]);
  });

  it("another unit keeps the count, and joins a line of that unit", () => {
    const b = setCount(bill([CUP, 3], [CUP, null]), "1:0", "2");
    expect(shown(changeUnit(b, "1:0", 3))).toEqual(["3 CUP/carton"]);
    expect(shown(changeUnit(bill([CUP, null]), "1:0", 3))).toEqual(["1 CUP/carton"]);
  });

  it("says what is wrong with a line; only too little stock is left to the server", () => {
    const at = (b: Bill, i = 0) => lineTrouble(b, b.lines[i]);
    expect(at(bill([TEA, null]))).toBeNull();
    for (const count of ["", "0", "1.", "1.2345"]) {
      const b = setCount(bill([TEA, null]), "2:0", count);
      expect([count, at(b), billTotal(b)]).toEqual([count, "count", null]);
    }
    expect(at(bill([{ ...TEA, price: null }, null]))).toBe("price");
    expect(at(bill([CUP, 9]))).toBe("unit");
    const three = setCount(bill([TEA, null]), "2:0", "3");
    expect([at(three), billTotal(three)]).toEqual(["stock", "450.00"]);
    // 4 cartons (80) and 7 packs are more than the 86 there are, on both lines
    const both = setCount(setCount(bill([CUP, null], [CUP, 3]), "1:3", "4"), "1:0", "7");
    expect([at(both, 0), at(both, 1)]).toEqual(["stock", "stock"]);
  });

  it("new prices ask for the money again; the same ones do not; what is gone stops the bill", () => {
    const b = { ...bill([TEA, null]), cash: "200" };
    expect(refreshed(b, [TEA])).toMatchObject({ cash: "200" });
    const dearer = refreshed(b, [{ ...TEA, price: "160.00" }]);
    expect([dearer.cash, billTotal(dearer)]).toEqual(["", "160.00"]);
    const gone = refreshed(b, []);
    expect([lineTrouble(gone, gone.lines[0]), billTotal(gone)]).toEqual(["gone", null]);
  });

  it("works out the change, and the notes a customer may hand over", () => {
    expect(change({ ...newBill(), cash: "500." }, "412.50")).toBe("87.50");
    expect(change({ ...newBill(), cash: "400" }, "412.50")).toBe("-12.50");
    expect(change(newBill(), "412.50")).toBeNull();
    expect(notesFor("412.50")).toEqual(["500", "1000"]);
    expect(notesFor("55.00")).toEqual(["100", "500", "1000"]);
    expect(notesFor("2335.00")).toEqual(["2400", "2500", "3000"]);
  });
});

describe("discounts", () => {
  const percent = (value: string) => ({ kind: "PERCENT" as const, value });
  const baht = (value: string) => ({ kind: "BAHT" as const, value });

  it("takes the lines first and the bill from what is left; the server gets baht", () => {
    let b = { ...bill([TEA, null], [CUP, null]), cash: "300" };
    b = setDiscount(b, "2:0", percent("10"));
    expect([b.cash, lineAmount(b.lines[1]), billTotal(b)]).toEqual(["", "135.00", "190.00"]);
    b = setDiscount({ ...b, cash: "300" }, null, percent("10"));
    expect([b.cash, billTotal(b), discountTotal(b)]).toEqual(["", "171.00", "34.00"]);
    const sale = toSale(b, "171.00");
    expect(sale.items).toEqual([{ product_id: 1, quantity: "1" }, { product_id: 2, quantity: "1", discount_amount: "15.00" }]);
    expect(sale).toMatchObject({ bill_discount: "19.00", expected_total: "171.00" });
    expect(sale).not.toHaveProperty("approval");
    const without = toSale(setDiscount(setDiscount(b, "2:0", undefined), null, undefined), "205.00");
    expect(JSON.stringify(without)).not.toContain("discount");
  });

  it("a percentage follows the count, baht stay as typed; both stay with the line when it is scanned again", () => {
    const b = setDiscount(setDiscount(bill([TEA, null], [CUP, null]), "2:0", percent("10")), "1:0", baht("5"));
    const more = addProduct(addProduct(b, TEA, null), CUP, null);
    expect(more.lines.map(lineAmount)).toEqual(["105.00", "270.00"]);
    expect(lineAmount(changeUnit(b, "1:0", 3).lines.find((l) => l.product.id === 1)!)).toBe("995.00");
  });

  it("more than the price stops the line; a bill for nothing can't be sold, a free line can", () => {
    const b = bill([TEA, null], [CUP, null]);
    const over = setDiscount(b, "1:0", baht("55.01"));
    expect([lineTrouble(over, over.lines[0]), billTotal(over)]).toEqual(["discount", null]);
    expect(billTotal(setDiscount(b, "1:0", percent("100")))).toBe("150.00");
    expect(billTotal(setDiscount(b, null, percent("100")))).toBeNull();
  });

  it("asks for an admin above the limit of a cashier, and again when the discount grew past the approval", () => {
    const b = setDiscount(bill([TEA, null], [CUP, null]), null, baht("20.50"));
    expect(allowanceOf(b, "10")).toBe("20.50");
    expect([needsApproval(b, "10"), needsApproval(b, "9.99"), needsApproval(b, "0"), needsApproval(b, null)]).toEqual([false, true, true, false]);
    expect(needsApproval(bill([TEA, null]), "0")).toBe(false);
    const yes = { ...b, approval: { note: "n1", by: "boss", amount: "20.50" } };
    expect(needsApproval(yes, "0")).toBe(false);
    expect(needsApproval(setDiscount(yes, null, baht("21")), "0")).toBe(true);
    expect(toSale(yes, "184.50")).toMatchObject({ approval: "n1", bill_discount: "20.50" });
  });

  it("the allowance is the kinder of the two ways to round", () => {
    const small = bill([{ ...TEA, price: "0.05" }, null], [{ ...CUP, price: "0.05" }, null]);
    expect(allowanceOf(small, "10")).toBe("0.02"); // 0.01 on each line, 0.01 on the 0.10
  });
});

describe("giving money back", () => {
  const line = (over: Partial<RefundLine> = {}): RefundLine => ({
    invoice_item_id: 1, description: "Thai tea", quantity: "3.000", unit_price: "3.3400", discount_amount: "0.02", line_total: "10.00", unit_name: "bag",
    unit_factor: "1.000", base_unit_name: "bag", returned_quantity: "0.000", taken_amount: "0.00", left_quantity: "3.000", ...over,
  });

  it("gives back the share that was paid, and the rest with the last of it", () => {
    expect(refundAmount(line(), "1")).toBe("3.33");
    expect(refundAmount(line(), "3")).toBe("10.00");
    expect(refundAmount(line({ returned_quantity: "2.000", taken_amount: "6.66", left_quantity: "1.000" }), "1")).toBe("3.34");
  });

  it("never more than the price of what comes back", () => {
    const carton = line({ quantity: "20.000", unit_price: "1000.0000", unit_factor: "20.000", line_total: "1000.00", discount_amount: "0.00", left_quantity: "20.000" });
    expect(refundAmount(carton, "1")).toBe("50.00");
    expect(refundAmount(line({ returned_quantity: "2.000", taken_amount: "0.00" }), "1")).toBe("3.34");
  });
});

it("adds up the notes and coins of the drawer", () => {
  expect(countedCash({ "1000": "1", "100": "7", "0.25": "3", "20": "" })).toBe("1700.75");
  expect(countedCash({})).toBe("0.00");
});
