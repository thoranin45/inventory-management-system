import { describe, expect, it } from "vitest";

import { historyDetail } from "./document-history";

const line = (action: string, detail: string) => historyDetail({ action, detail }, "en");

describe("historyDetail", () => {
  it("shows a note as it was written, whatever it looks like", () => {
    expect(line("ADD_NOTE", "Invoice INV-1; total 1000.00")).toBe("Invoice INV-1; total 1000.00");
  });

  it("leaves out what the page already says", () => {
    expect(line("CREATE_INVOICE", "Created from SO-000007")).toBe("");
  });

  it("names the file, without its size and checksum", () => {
    expect(line("ATTACH_FILE", "attached slip (1).jpg (20345 bytes, sha256 0a1b2c)")).toBe("slip (1).jpg");
  });

  it("writes long amounts with commas, and leaves numbers of documents alone", () => {
    expect(line("X", "Total 11459.70 for INV-2026-0115 on 2026-12-18")).toBe("Total 11,459.70 for INV-2026-0115 on 2026-12-18");
  });
});
