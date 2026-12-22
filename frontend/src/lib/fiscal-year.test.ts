import { describe, expect, it } from "vitest";

import { fiscalYearAfter, fiscalYearName, previousDay, suggestedStart } from "./fiscal-year";

describe("fiscal-year dates", () => {
  it("counts whole months across a year end", () => {
    expect(fiscalYearAfter("2027-01-01", 12)).toBe("2028-01-01");
    expect(fiscalYearAfter("2027-10-01", 3)).toBe("2028-01-01");
    expect(fiscalYearAfter("2027-12-01", 1)).toBe("2028-01-01");
    expect(previousDay("2028-03-01")).toBe("2028-02-29");
    expect(previousDay("2028-01-01")).toBe("2027-12-31");
  });

  it("suggests the day after the newest year, else this calendar year", () => {
    expect(suggestedStart([], "2026-12-22")).toBe("2026-01-01");
    expect(suggestedStart([{ end_date: "2028-03-31" }, { end_date: "2027-03-31" }], "2026-12-22")).toBe("2028-04-01");
    expect(suggestedStart([{ end_date: "2027-12-31" }], "2026-12-22")).toBe("2028-01-01");
  });

  it("shows default names as Buddhist-era years in Thai and leaves other names alone", () => {
    expect(fiscalYearName("2027", "th")).toBe("2570");
    expect(fiscalYearName("2027/2028", "th")).toBe("2570/2571");
    expect(fiscalYearName("2027", "en")).toBe("2027");
    expect(fiscalYearName("ปีแรก 2027", "th")).toBe("ปีแรก 2027");
  });
});
