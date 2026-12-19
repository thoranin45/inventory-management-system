import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/api/server", () => ({ rawRequest: vi.fn() }));

import { rawRequest } from "@/lib/api/server";
import { GET } from "./route";

/* I2: a document link sent through LINE: the PDF, or a small Thai/English page. */

const mocked = vi.mocked(rawRequest);
const TOKEN = `12-${"A".repeat(16)}${"b_-9".repeat(4)}`;

beforeEach(() => {
  mocked.mockReset();
});

function open(token: string) {
  return GET(new Request(`http://localhost/d/${token}`), { params: Promise.resolve({ token }) });
}

describe("GET /d/[token]", () => {
  it("streams the PDF without a session and keeps it out of caches and search engines", async () => {
    mocked.mockResolvedValue(
      new Response("%PDF-1.4 test", {
        status: 200,
        headers: { "content-type": "application/pdf", "content-disposition": 'inline; filename="INV-2026-0001.pdf"' },
      }),
    );
    const res = await open(TOKEN);
    expect(mocked).toHaveBeenCalledWith(`/public/documents/${TOKEN}`, { auth: false, headers: { accept: "application/pdf" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe('inline; filename="INV-2026-0001.pdf"');
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(await res.text()).toBe("%PDF-1.4 test");
  });

  it("never calls FastAPI for something that is not a token", async () => {
    for (const bad of ["nope", "12-short", `x-${"A".repeat(32)}`, `${TOKEN}/x`]) {
      const res = await open(bad);
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("text/html");
    }
    expect(mocked).not.toHaveBeenCalled();
  });

  it.each([
    [404, "Link not found", "ไม่พบเอกสารจากลิงก์นี้"],
    [410, "This link has expired", "ลิงก์นี้หมดอายุแล้ว"],
    [410, "This link was cancelled by the shop", "ร้านยกเลิกลิงก์นี้แล้ว"],
    [410, "This document was cancelled", "เอกสารนี้ถูกยกเลิกแล้ว"],
    [429, "Too many requests", "มีการเปิดลิงก์บ่อยเกินไป"],
    [500, "Internal error", "เปิดเอกสารไม่ได้ในขณะนี้"],
  ])("shows a page for %i %s", async (status, message, thai) => {
    mocked.mockResolvedValue(Response.json({ success: false, message }, { status }));
    const res = await open(TOKEN);
    expect(res.status).toBe(status);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toContain(thai);
  });

  it("shows the error page when FastAPI cannot be reached", async () => {
    mocked.mockRejectedValue(new Error("down"));
    const res = await open(TOKEN);
    expect(res.status).toBe(502);
  });
});
