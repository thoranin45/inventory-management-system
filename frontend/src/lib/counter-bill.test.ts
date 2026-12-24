import { describe, expect, it } from "vitest";

import type { CounterProduct } from "@/lib/api/schemas/counter-sales";
import {
  addProduct,
  billTotal,
  change,
  changeUnit,
  lineAmount,
  lineTrouble,
  newBill,
  notesFor,
  refreshed,
  removeLine,
  setCount,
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
