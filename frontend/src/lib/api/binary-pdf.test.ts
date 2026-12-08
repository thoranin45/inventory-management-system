import { afterEach, describe, expect, it, vi } from "vitest";

import { openPdf } from "./binary";

afterEach(() => vi.restoreAllMocks());

describe("openPdf (UAT U11)", () => {
  it("checks the PDF first, then opens the BFF URL so the browser keeps the server filename", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("%PDF", {
      status: 200, headers: { "content-type": "application/pdf", "content-disposition": 'inline; filename="INV-2026-0001.pdf"' },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const tab = { opener: window } as unknown as Window;
    const open = vi.spyOn(window, "open").mockReturnValue(tab);
    await expect(openPdf("/api/bff/invoices/7/pdf")).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith("/api/bff/invoices/7/pdf", expect.objectContaining({ method: "GET" }));
    expect(open).toHaveBeenCalledWith("/api/bff/invoices/7/pdf", "_blank");
    expect(tab.opener).toBeNull();
  });

  it("reports a blocked popup only when the browser really blocked it", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("%PDF", { status: 200 })));
    vi.spyOn(window, "open").mockReturnValue(null);
    await expect(openPdf("/api/bff/invoices/7/pdf")).resolves.toBe(false);
  });

  it("does not open a tab when the server refuses", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: "no" }), {
      status: 409, headers: { "content-type": "application/json" },
    })));
    const open = vi.spyOn(window, "open");
    await expect(openPdf("/api/bff/invoices/7/pdf")).rejects.toBeTruthy();
    expect(open).not.toHaveBeenCalled();
  });
});
