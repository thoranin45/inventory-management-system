import { describe, expect, it } from "vitest";

import { localizeReasonCodes, reasonLabel } from "./stock-adjustment-requests";

describe("reasonLabel", () => {
  it("gives the reason in the UI language and leaves unknown codes as they are", () => {
    expect(reasonLabel("CYCLE_COUNT_VARIANCE", "th")).toBe("นับสต็อกไม่ตรง");
    expect(reasonLabel("CYCLE_COUNT_VARIANCE", "en")).toBe("Cycle count variance");
    expect(reasonLabel("EXPIRY_WRITE_OFF", "en")).toBe("Expiry write-off (expired lot)");
    expect(reasonLabel("NOT_A_REASON", "th")).toBe("NOT_A_REASON");
    expect(reasonLabel("toString", "en")).toBe("toString");
  });
});

describe("localizeReasonCodes (UI-QA-1)", () => {
  it("labels the reason in the public remark of an adjustment movement", () => {
    expect(localizeReasonCodes("ADJ-000001: CYCLE_COUNT_VARIANCE", "th")).toBe("ADJ-000001: นับสต็อกไม่ตรง");
    expect(localizeReasonCodes("ADJ-000001: CYCLE_COUNT_VARIANCE", "en")).toBe("ADJ-000001: Cycle count variance");
  });

  it("labels the reason in audit descriptions, keeping the rest as written", () => {
    expect(localizeReasonCodes("Product 11; actor_id=1; before=10.000; after=7.500; reason=ADJ-000001: DAMAGE", "en"))
      .toBe("Product 11; actor_id=1; before=10.000; after=7.500; reason=ADJ-000001: Damage");
    expect(localizeReasonCodes("ADJ-000003: -> PENDING. Product 23; observed=10.000; requested=7.5; reason=LOSS_THEFT", "th"))
      .toBe("ADJ-000003: -> PENDING. Product 23; observed=10.000; requested=7.5; reason=สูญหาย/ถูกขโมย");
  });

  it("never touches other text, unknown codes or longer codes", () => {
    expect(localizeReasonCodes("Recount: OTHER DAMAGE found by the ADJ team", "en")).toBe("Recount: OTHER DAMAGE found by the ADJ team");
    expect(localizeReasonCodes("reason=NOT_A_REASON", "en")).toBe("reason=NOT_A_REASON");
    expect(localizeReasonCodes("reason=OTHER_THING", "en")).toBe("reason=OTHER_THING");
    expect(localizeReasonCodes("Receive from PO-000033", "th")).toBe("Receive from PO-000033");
  });
});
