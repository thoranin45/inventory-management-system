import { describe, expect, it } from "vitest";

import {
  addDays,
  addMonths,
  formatDateLong,
  formatDateText,
  formatMonthTitle,
  monthGrid,
  parseDateText,
  weekday,
  withinRange,
} from "./date-text";

describe("date-text", () => {
  it("formats dd/mm/yyyy with a Buddhist-era year in Thai and Gregorian in English", () => {
    expect(formatDateText("2026-12-10", "th")).toBe("10/12/2569");
    expect(formatDateText("2026-12-10", "en")).toBe("10/12/2026");
    expect(formatDateText("", "th")).toBe("");
    expect(formatDateText("2026-02-31", "th")).toBe("");
  });

  it("parses typed dates: BE or CE years, / - . separators and ISO", () => {
    expect(parseDateText("10/12/2569")).toEqual({ kind: "date", iso: "2026-12-10" });
    expect(parseDateText("10/12/2026")).toEqual({ kind: "date", iso: "2026-12-10" });
    expect(parseDateText("1-2-2570")).toEqual({ kind: "date", iso: "2027-02-01" });
    expect(parseDateText("1.2.2027")).toEqual({ kind: "date", iso: "2027-02-01" });
    expect(parseDateText("2027-09-30")).toEqual({ kind: "date", iso: "2027-09-30" });
    expect(parseDateText("2570-09-30")).toEqual({ kind: "date", iso: "2027-09-30" });
    expect(parseDateText("  ")).toEqual({ kind: "empty" });
  });

  it("refuses dates that do not exist instead of rolling them over", () => {
    expect(parseDateText("31/02/2569")).toEqual({ kind: "invalid" });
    expect(parseDateText("29/02/2569")).toEqual({ kind: "invalid" }); // 2026 is not a leap year
    expect(parseDateText("29/02/2571")).toEqual({ kind: "date", iso: "2028-02-29" });
    expect(parseDateText("10/12")).toEqual({ kind: "invalid" });
    expect(parseDateText("abc")).toEqual({ kind: "invalid" });
  });

  it("long form and month titles", () => {
    expect(formatDateLong("2026-12-10", "th")).toBe("พฤหัสบดี 10 ธันวาคม 2569");
    expect(formatDateLong("2026-12-10", "en")).toBe("Thursday 10 December 2026");
    expect(formatMonthTitle(2026, 12, "th")).toBe("ธันวาคม 2569");
  });

  it("day arithmetic without time zones", () => {
    expect(weekday(2026, 12, 10)).toBe(4);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
  });

  it("month grid starts on Sunday and has 42 cells", () => {
    const g = monthGrid(2026, 12);
    expect(g).toHaveLength(42);
    expect(g[0]).toEqual({ iso: "2026-11-29", day: 29, outside: true });
    expect(g[2]).toEqual({ iso: "2026-12-01", day: 1, outside: false });
  });

  it("range check", () => {
    expect(withinRange("2026-12-10", "2026-12-01", "2026-12-31")).toBe(true);
    expect(withinRange("2027-01-01", undefined, "2026-12-31")).toBe(false);
    expect(withinRange("2026-11-30", "2026-12-01")).toBe(false);
  });
});
