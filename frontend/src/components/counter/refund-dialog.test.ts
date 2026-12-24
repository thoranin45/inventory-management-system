import { describe, expect, it } from "vitest";

import { fullReceiptNumber } from "./refund-dialog";

describe("the number on a receipt", () => {
  it("its last figures are enough for a receipt of this year", () => {
    expect(fullReceiptNumber("87", "2026-12-24")).toBe("RC-2026-0087");
    expect(fullReceiptNumber(" 0087 ", "2027-01-01")).toBe("RC-2027-0087");
    expect(fullReceiptNumber("12345", "2026-12-24")).toBe("RC-2026-12345");
  });
  it("a whole number is taken as it is, of any year", () => {
    expect(fullReceiptNumber("rc-2025-0087", "2026-12-24")).toBe("RC-2025-0087");
    expect(fullReceiptNumber("")).toBe("");
  });
});
