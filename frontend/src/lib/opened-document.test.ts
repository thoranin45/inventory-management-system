import { beforeEach, expect, it, vi } from "vitest";

const redirect = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ redirect }));

import { toOpenedDocument } from "./opened-document";

beforeEach(() => redirect.mockReset());

it("leads an old link to the page of its document", async () => {
  await toOpenedDocument("/invoices", Promise.resolve({ open: "5" }));
  expect(redirect).toHaveBeenCalledExactlyOnceWith("/invoices/5");
});

it.each([undefined, "", "0", "x", "5/../../login", "//evil.example", ["5", "6"]])("stays on the list for %o", async (open) => {
  await toOpenedDocument("/invoices", Promise.resolve({ open }));
  expect(redirect).not.toHaveBeenCalled();
});
