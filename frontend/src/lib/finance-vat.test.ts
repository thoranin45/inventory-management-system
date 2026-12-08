import { describe, expect, it } from "vitest";

import { vatRegistered } from "./finance-vat";

describe("vatRegistered (UAT U1)", () => {
  it("uses the issued snapshot when there is one", () => {
    expect(vatRegistered({ vat_registered: true }, "0.00")).toBe(true);
    expect(vatRegistered({ vat_registered: false }, "7.00")).toBe(false);
  });
  it("falls back to the draft's computed VAT when no snapshot exists yet", () => {
    expect(vatRegistered(null, "2383.08")).toBe(true);
    expect(vatRegistered(undefined, "0.00")).toBe(false);
    expect(vatRegistered({}, null)).toBe(false);
  });
});
