import { describe, expect, it } from "vitest";

import { formatQty, formatPlainDelta, formatPlainQty, formatQtyDelta, formatShortDateTime, formatMoney, formatCount, qtyScaleAnomaly, formatFileSize, shortReceiptRef } from "./format";
import { sumDecimals, compareDecimals, isZero, ratio } from "./decimal";

describe("formatQty — Concept B fixed 3-decimal inventory quantity, exact (D-R4-1)", () => {
  it.each([
    ["0", "0.000"],
    ["10", "10.000"],
    ["10.000", "10.000"],
    ["5", "5.000"],
    ["0.001", "0.001"], // a small nonzero quantity never shows as zero
    ["1.234", "1.234"],
    ["1.13", "1.130"],
    ["1.125", "1.125"], // never rounded
    ["1673", "1,673.000"],
    ["6702.000", "6,702.000"],
    ["1234567.5", "1,234,567.500"],
    ["-42.5", "−42.500"], // real minus sign
    ["-0.000", "0.000"], // no signed zero
  ])("formatQty(%s) -> %s", (input, expected) => {
    expect(formatQty(input)).toBe(expected);
  });

  it("never rounds or truncates a value beyond 3 decimals, and flags it", () => {
    expect(formatQty("0.0009")).toBe("0.0009");
    expect(formatQty("1.23456")).toBe("1.23456");
    expect(qtyScaleAnomaly("0.0009")).toBe(true);
    expect(qtyScaleAnomaly("1.234")).toBe(false);
    expect(qtyScaleAnomaly(null)).toBe(false);
  });

  it("keeps huge values exact (no Number precision loss)", () => {
    expect(formatQty("90071992547409910.000")).toBe("90,071,992,547,409,910.000");
  });

  it("null/empty -> em dash; non-numeric text is shown as-is, never as a number", () => {
    expect(formatQty(null)).toBe("—");
    expect(formatQty(undefined)).toBe("—");
    expect(formatQty("")).toBe("—");
    expect(formatQty("abc")).toBe("abc");
    expect(formatQty("1.")).toBe("1.");
  });
});

describe("formatPlainQty — on a document: only the decimals a quantity has", () => {
  it.each([
    ["20.000", "20"],
    ["100", "100"], // zeros before the point stay
    ["1.500", "1.5"],
    ["1.125", "1.125"],
    ["0.001", "0.001"], // a small nonzero quantity never shows as zero
    ["0.000", "0"],
    ["6700.000", "6,700"],
    ["-42.500", "−42.5"],
    ["0.0009", "0.0009"], // never rounded
  ])("formatPlainQty(%s) -> %s", (input, expected) => {
    expect(formatPlainQty(input)).toBe(expected);
  });
  it("empty", () => expect(formatPlainQty(null)).toBe("—"));
});

describe("formatShortDateTime — the year only when it is another one", () => {
  const shown = (iso: string | null, locale: "en" | "th", today: string) => formatShortDateTime(iso, locale, today).replace(/\u00a0/g, " ");
  it("this year: the day and the clock in Bangkok", () => {
    expect(shown("2026-12-24T18:30:00Z", "th", "2026-12-30")).toBe("25 ธ.ค. 01:30");
  });
  it("another year is said, also when only Bangkok has got there", () => {
    expect(shown("2026-12-24T18:30:00Z", "th", "2027-01-02")).toContain("2569");
    expect(shown("2026-12-31T18:30:00Z", "th", "2027-01-02")).toBe("1 ม.ค. 01:30");
  });
  it("empty", () => expect(shown(null, "en", "2026-12-30")).toBe("—"));
});

describe("formatQtyDelta — signed quantity changes", () => {
  it.each([
    ["12", "+12.000"],
    ["-0.005", "−0.005"],
    ["0", "0.000"],
    ["-0.000", "0.000"],
    ["1234.5", "+1,234.500"],
  ])("formatQtyDelta(%s) -> %s", (input, expected) => {
    expect(formatQtyDelta(input)).toBe(expected);
  });
  it("empty and invalid", () => {
    expect(formatQtyDelta(null)).toBe("—");
    expect(formatQtyDelta("x")).toBe("x");
  });
});

describe("formatMoney / formatCount", () => {
  it("money keeps 2 decimals, half-up, with the symbol (unchanged by the quantity policy)", () => {
    expect(formatMoney("78.00")).toBe("฿78.00");
    expect(formatMoney("78")).toBe("฿78.00");
    expect(formatMoney("1.125")).toBe("฿1.13");
    expect(formatMoney("1.124")).toBe("฿1.12");
    expect(formatMoney("1234567.5")).toBe("฿1,234,567.50");
    expect(formatMoney("-42.5")).toBe("-฿42.50");
    expect(formatMoney("-1387.89")).toBe("-฿1,387.89");
    expect(formatMoney("-0.01")).toBe("-฿0.01");
    expect(formatMoney("-0.004")).toBe("฿0.00");
    expect(formatMoney(null)).toBe("—");
  });
  it("count groups thousands, never decimals", () => {
    expect(formatCount(1234567)).toBe("1,234,567");
    expect(formatCount(0)).toBe("0");
  });
});

describe("Decimal-safe helpers (scaled BigInt, no parseFloat)", () => {
  it("sumDecimals is exact", () => {
    expect(sumDecimals(["6172.000", "580.000", "140.000", "0"])).toBe("6892.000");
  });
  it("compareDecimals", () => {
    expect(compareDecimals("6892.000", "7132.000")).toBe(-1);
    expect(compareDecimals("100.00", "100.000")).toBe(0);
    expect(compareDecimals("2", "1.999")).toBe(1);
  });
  it("isZero", () => {
    expect(isZero("0")).toBe(true);
    expect(isZero("0.000")).toBe(true);
    expect(isZero("0.001")).toBe(false);
  });
  it("ratio for a bar width, clamped end conversion", () => {
    expect(ratio("6172.000", "6892.000")).toBeCloseTo(0.8955, 3);
    expect(ratio("5", "0")).toBe(0);
  });
});

describe("formatPlainDelta", () => {
  it("keeps the sign and leaves out decimals that are zero", () => {
    expect(["12.000", "-0.200", "-0.005", "0.000", "1200.500"].map(formatPlainDelta)).toEqual(["+12", "−0.2", "−0.005", "0", "+1,200.5"]);
    expect(formatPlainDelta(null)).toBe("—");
  });
});

describe("shortReceiptRef", () => {
  it("shortens prefixed hex receipt numbers", () => {
    expect(shortReceiptRef("POR-0123456789abcdef0123456789abcdef")).toBe("POR-01234567");
    expect(shortReceiptRef("TRR-abcdef0123456789abcdef0123456789")).toBe("TRR-ABCDEF01");
  });
  it("leaves other values untouched", () => {
    expect(shortReceiptRef("PO-2026-0001")).toBe("PO-2026-0001");
  });
});

describe("formatFileSize", () => {
  it("shows KB up to a megabyte, then MB with one decimal", () => {
    expect([1, 421_888, 1024 * 1024 - 1, 3_984_589, 10 * 1024 * 1024].map(formatFileSize)).toEqual(["1 KB", "412 KB", "1.0 MB", "3.8 MB", "10.0 MB"]);
  });
});
