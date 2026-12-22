import { describe, expect, it } from "vitest";

import { fulfillmentFailureIsDefinitive } from "./fulfillment-failure";

describe("fulfillmentFailureIsDefinitive", () => {
  it("a backend refusal means nothing was counted, whatever its text", () => {
    for (const message of [
      "PRODUCT_NOT_IN_ORDER",
      "ALLOCATION_SCAN_EXCEEDS_REMAINING",
      "UNDO_BELOW_ZERO",
      "FULFILLMENT_HELD_BY_OTHER",
      "Sales Order state conflict: PACKING; requires PICKING",
      "Idempotency-Key already used with a different payload",
      "Something else",
    ]) {
      expect(fulfillmentFailureIsDefinitive({ kind: "conflict", status: 409, message }), message).toBe(true);
    }
    expect(fulfillmentFailureIsDefinitive({ kind: "not_found", status: 404, message: "BARCODE_NOT_FOUND" })).toBe(true);
    expect(fulfillmentFailureIsDefinitive({ kind: "validation", status: 422, message: "Validation error" })).toBe(true);
  });

  it("no answer, timeouts, 5xx, unreadable answers and sign-in or rate-limit refusals leave the outcome unknown", () => {
    expect(fulfillmentFailureIsDefinitive({ kind: "network" })).toBe(false);
    expect(fulfillmentFailureIsDefinitive({ kind: "network", status: 504 })).toBe(false);
    expect(fulfillmentFailureIsDefinitive({ kind: "parse", status: 200, message: "x" })).toBe(false);
    expect(fulfillmentFailureIsDefinitive({ kind: "server", status: 500, message: "BARCODE_NOT_FOUND" })).toBe(false);
    expect(fulfillmentFailureIsDefinitive({ kind: "server", status: 502, message: "Upstream request failed." })).toBe(false);
    // refused before the counter, but an earlier send of the same scan may have counted
    for (const status of [401, 403, 408, 429]) {
      expect(fulfillmentFailureIsDefinitive({ status, message: "BARCODE_NOT_FOUND" }), String(status)).toBe(false);
    }
    expect(fulfillmentFailureIsDefinitive(null)).toBe(false);
    expect(fulfillmentFailureIsDefinitive({})).toBe(false);
  });
});
