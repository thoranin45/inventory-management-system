import { beforeEach, describe, expect, it } from "vitest";

import { replaceQuery } from "./replace-query";

describe("replaceQuery", () => {
  beforeEach(() => window.history.replaceState(null, "", "/invoices"));

  it("puts the query in the address without adding a history entry", () => {
    const entries = window.history.length;
    replaceQuery("/invoices", new URLSearchParams({ status: "ISSUED", page: "2" }));
    expect(window.location.pathname + window.location.search).toBe("/invoices?status=ISSUED&page=2");
    expect(window.history.length).toBe(entries);
  });

  it("leaves no question mark behind when nothing is set", () => {
    replaceQuery("/invoices", "status=ISSUED");
    replaceQuery("/invoices", new URLSearchParams());
    expect(window.location.href).toMatch(/\/invoices$/);
  });
});
