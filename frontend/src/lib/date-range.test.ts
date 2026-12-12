import { describe, expect, it } from "vitest";

import { formatRangeText, parseRangeText, rangeDays, rangePreset, RANGE_PRESET_KEYS } from "./date-range";

describe("date range helpers (UI pack 3c)", () => {
  it("builds the presets from today, both ends inclusive", () => {
    const today = "2026-12-12";
    expect(rangePreset("today", today)).toEqual([today, today]);
    expect(rangePreset("last7", today)).toEqual(["2026-12-06", today]);
    expect(rangePreset("last30", today)).toEqual(["2026-11-13", today]);
    expect(rangePreset("thisMonth", today)).toEqual(["2026-12-01", today]);
    expect(rangePreset("lastMonth", today)).toEqual(["2026-11-01", "2026-11-30"]);
    expect(rangePreset("thisQuarter", today)).toEqual(["2026-10-01", today]);
    expect(rangePreset("thisYear", today)).toEqual(["2026-01-01", today]);
    expect(rangePreset("lastMonth", "2026-01-15")).toEqual(["2025-12-01", "2025-12-31"]);
    expect(rangePreset("lastMonth", "2028-03-01")).toEqual(["2028-02-01", "2028-02-29"]);
    expect(RANGE_PRESET_KEYS).toHaveLength(7);
    for (const key of RANGE_PRESET_KEYS) {
      const [from, to] = rangePreset(key, today);
      expect(from <= to).toBe(true);
    }
  });

  it("counts days with both ends", () => {
    expect(rangeDays("2026-12-01", "2026-12-12")).toBe(12);
    expect(rangeDays("2026-12-12", "2026-12-12")).toBe(1);
    expect(rangeDays("2026-02-01", "2026-03-01")).toBe(29);
  });

  it("writes the field text in the user's calendar", () => {
    expect(formatRangeText("2026-12-01", "2026-12-12", "th")).toBe("01/12/2569 – 12/12/2569");
    expect(formatRangeText("2026-12-01", "2026-12-12", "en")).toBe("01/12/2026 – 12/12/2026");
    expect(formatRangeText("2026-12-01", "", "th")).toBe("01/12/2569 –");
    expect(formatRangeText("", "2026-12-12", "th")).toBe("– 12/12/2569");
    expect(formatRangeText("", "", "th")).toBe("");
  });

  it("reads what the user typed", () => {
    expect(parseRangeText("1/12/2569 – 12/12/2569")).toEqual({ kind: "range", from: "2026-12-01", to: "2026-12-12" });
    expect(parseRangeText("2026-12-01 - 2026-12-12")).toEqual({ kind: "range", from: "2026-12-01", to: "2026-12-12" });
    expect(parseRangeText("1/12/2569 ถึง 12/12/2569")).toEqual({ kind: "range", from: "2026-12-01", to: "2026-12-12" });
    expect(parseRangeText("12/12/2569–1/12/2569")).toEqual({ kind: "range", from: "2026-12-01", to: "2026-12-12" });
    expect(parseRangeText("5/12/2569")).toEqual({ kind: "range", from: "2026-12-05", to: "2026-12-05" });
    expect(parseRangeText("01/12/2569 –")).toEqual({ kind: "range", from: "2026-12-01", to: "" });
    expect(parseRangeText("– 12/12/2569")).toEqual({ kind: "range", from: "", to: "2026-12-12" });
    expect(parseRangeText("")).toEqual({ kind: "empty" });
    expect(parseRangeText("31/02/2569 – 1/3/2569").kind).toBe("invalid");
    expect(parseRangeText("hello").kind).toBe("invalid");
    expect(parseRangeText("–").kind).toBe("invalid");
  });
});
