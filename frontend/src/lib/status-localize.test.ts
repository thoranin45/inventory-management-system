import { describe, expect, it } from "vitest";

import { localizeStatusCodes } from "./status";

describe("localizeStatusCodes (UAT U12)", () => {
  it("translates known status codes in audit text and leaves other words alone", () => {
    const t = (key: string) => ({ "status.PACKING": "แพ็กสินค้า", "status.READY_TO_SHIP": "พร้อมส่ง" })[key] ?? key;
    expect(localizeStatusCodes("SO-000012: PACKING -> READY_TO_SHIP. VAT ok", t))
      .toBe("SO-000012: แพ็กสินค้า -> พร้อมส่ง. VAT ok");
    expect(localizeStatusCodes("status=NOT_A_STATUS", t)).toBe("status=NOT_A_STATUS");
  });
});
