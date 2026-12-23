import { describe, expect, it } from "vitest";

import { divideDecimals } from "@/lib/decimal";
import {
  baseQuantity, fromBase, GONE_UNIT, inBiggerUnit, scannableBarcode, toApiLine, toBase, toFormUnit, unitPrice, unitsOfLine, unitsPerScan,
} from "./units";
import { quotationDraftInput } from "./quotations";

const carton = { unit_id: 4, unit_name: "carton", factor: "12.000", sale_price: null, barcode: "8850001" };

describe("divideDecimals", () => {
  it("rounds half up and never divides by zero", () => {
    expect(divideDecimals("100", "12", 2)).toBe("8.33");
    expect(divideDecimals("1", "8", 2)).toBe("0.13");
    expect(divideDecimals("24.000", "12.000", 3)).toBe("2.000");
    expect(divideDecimals("5", "0", 2)).toBe("0.00");
  });
});

describe("cartons and pieces", () => {
  it("counts a carton in pieces, exactly or not at all", () => {
    expect(toBase("2", "12.000")).toBe("24");
    expect(toBase("0.5", "12.000")).toBe("6");
    expect(toBase("0.001", "0.5")).toBeNull(); // 0.0005 is below the three decimals the stock keeps
    expect(fromBase("24.000", "12.000")).toBe("2");
    expect(fromBase("10.000", "12.000")).toBeNull();
    expect(fromBase("1.", "12")).toBeNull();
  });

  it("a line without a bigger unit is sent as it always was", () => {
    expect(toApiLine({ product_id: 1, quantity: "2.5", unit_price: "40", unit_id: null, unit_factor: "1" })).toEqual({
      product_id: 1, quantity: "2.5", unit_price: "40",
    });
    expect(baseQuantity({ quantity: "abc", unit_id: 4, unit_factor: "12" })).toBe("abc");
  });

  it("a stored line goes back to the unit it was written in", () => {
    expect(toFormUnit({ quantity: "24.000", unit_id: 4, unit_name: "carton", unit_factor: "12.000", base_unit_name: "bottle" })).toEqual({
      quantity: "2", unit_id: 4, unit_factor: "12.000",
    });
    // its unit was deleted since: another one has to be chosen
    expect(toFormUnit({ quantity: "24.000", unit_id: null, unit_name: "carton", unit_factor: "12.000" }).unit_id).toBe(GONE_UNIT);
    expect(toFormUnit({ quantity: "24.000" })).toEqual({ quantity: "24.000", unit_id: null, unit_factor: "1" });
  });

  it("a deleted unit is refused by the form until another one is chosen", () => {
    const parsed = quotationDraftInput.safeParse({
      customer_id: 1, valid_until: "", vat_rate: "", discount_amount: "", notes: "", terms: "",
      items: [{ product_id: 1, quantity: "2", unit_price: "100", unit_id: GONE_UNIT, unit_factor: "12.000", description: "" }],
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues.map((i) => i.message)).toContain("Choose the unit again");
  });

  it("prices a carton: its own price, or the pieces in it", () => {
    expect(unitPrice("10.00", carton)).toBe("120.00");
    expect(unitPrice("10.00", { ...carton, sale_price: "100.00" })).toBe("100.00");
    expect(unitPrice("10.00", null)).toBe("10.00");
    expect(unitPrice(null, carton)).toBe("");
  });

  it("knows the bar codes of a product", () => {
    const water = { barcode: null, units: [carton] };
    expect(scannableBarcode(water)).toBe("8850001");
    expect(scannableBarcode({ barcode: null, units: [] })).toBeNull();
    expect(unitsPerScan(water, "8850001")).toBe("12.000");
    expect(unitsPerScan({ barcode: "1", units: [carton] }, "1")).toBe("1");
    expect(unitsPerScan(water, "999")).toBeNull();
  });

  it("offers the unit of a line only when it is a bigger one", () => {
    expect(unitsOfLine({ unit_id: 4, unit_name: "carton", unit_factor: "12.000" })).toEqual([{ unit_id: 4, unit_name: "carton", factor: "12.000" }]);
    expect(unitsOfLine({ unit_id: null, unit_name: "bottle", unit_factor: "1.000" })).toEqual([]);
    expect(inBiggerUnit(undefined)).toBe(false);
  });
});
