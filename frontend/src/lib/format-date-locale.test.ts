import { describe, expect, it } from "vitest";

import { displayYear, thaiDateHint } from "./business-date";
import { formatBusinessDateTime, formatDocDate, formatIsoDate, formatStoredWallClock } from "./format";

/** The Thai date is one unbreakable unit: its spaces are U+00A0. */
const nb = (date: string) => date.replace(/ /g, "\u00a0");

describe("UAT U7: the Thai UI shows Buddhist-era dates, English keeps its CE format", () => {
  it("document dates", () => {
    expect(formatDocDate("2026-12-08")).toBe("08/12/2026");
    expect(formatDocDate("2026-12-08", "en")).toBe("08/12/2026");
    expect(formatDocDate("2026-12-08", "th")).toBe(nb("8 ธ.ค. 2569"));
    expect(formatDocDate("2027-01-31T10:00:00Z", "th")).toBe(nb("31 ม.ค. 2570"));
    expect(formatDocDate(null, "th")).toBe("—");
    expect(formatDocDate("soon", "th")).toBe("soon");
    // not a real date: shown as stored, never shifted
    expect(formatDocDate("2026-02-30", "th")).toBe("2026-02-30");
  });

  it("the date part of an ISO value", () => {
    expect(formatIsoDate("2026-09-07T03:00:00Z")).toBe("2026-09-07");
    expect(formatIsoDate("2026-09-07T03:00:00Z", "th")).toBe(nb("7 ก.ย. 2569"));
    expect(formatIsoDate("2026-09-07", "th")).toBe(nb("7 ก.ย. 2569"));
    expect(formatIsoDate(undefined, "th")).toBe("—");
  });

  it("date-times keep the Bangkok clock and the time, only the date part changes", () => {
    expect(formatBusinessDateTime("2026-10-09T17:00:00Z")).toBe("2026-10-10 00:00");
    expect(formatBusinessDateTime("2026-10-09T17:00:00Z", "th")).toBe(`${nb("10 ต.ค. 2569")} 00:00`);
    expect(formatBusinessDateTime("2026-10-09T17:00:00", "th")).toBe("—");
    expect(formatStoredWallClock("2026-10-09T17:30:00", "th")).toBe(`${nb("9 ต.ค. 2569")} 17:30`);
    expect(formatStoredWallClock("2026-10-09T17:30:00")).toBe("2026-10-09 17:30");
  });

  it("years and the hint under a date input", () => {
    expect(displayYear(2026, "th")).toBe(2569);
    expect(displayYear(2026, "en")).toBe(2026);
    expect(thaiDateHint("2026-12-08", "th")).toBe("8 ธ.ค. 2569");
    expect(thaiDateHint("2026-12-08", "en")).toBeUndefined();
    expect(thaiDateHint("", "th")).toBeUndefined();
    expect(thaiDateHint(undefined, "th")).toBeUndefined();
  });
});
