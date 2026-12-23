import { describe, expect, it } from "vitest";

import { isAnotherView } from "./use-soft-swap";

describe("isAnotherView", () => {
  it.each([
    ["another tab: no row in common", ["1", "2", "3"], ["7", "8"], true],
    ["loading, then rows", ["loading"], ["1", "2"], true],
    ["the last row is gone", ["1"], ["empty"], true],
    ["most rows gone", ["1", "2", "3", "4", "5"], ["2"], true],
    ["the same rows in another order", ["1", "2", "3"], ["3", "2", "1"], true],
    ["the same rows again", ["1", "2", "3"], ["1", "2", "3"], false],
    ["one new row on top pushes the last one off", ["1", "2", "3"], ["4", "1", "2"], false],
    ["one row removed", ["1", "2", "3"], ["1", "3"], false],
  ])("%s", (_name, before, after, expected) => {
    expect(isAnotherView(before, after)).toBe(expected);
  });
});
