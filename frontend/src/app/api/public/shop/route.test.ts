import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/api/server", () => ({ rawRequest: vi.fn() }));

import { rawRequest } from "@/lib/api/server";
import { GET as picture } from "./images/[id]/route";
import { GET, POST } from "./route";

const upstream = vi.mocked(rawRequest);
const open = (id: string) => picture(new Request(`http://localhost/api/public/shop/images/${id}`), { params: Promise.resolve({ id }) });

beforeEach(() => {
  upstream.mockReset();
});

describe("/api/public/shop", () => {
  it("shows the products and takes an order, never with the browser's session", async () => {
    upstream.mockImplementation(async () => new Response("{}", { status: 201, headers: { "content-type": "application/json" } }));
    const shown = await GET();
    expect(shown.headers.get("cache-control")).toBe("no-store");
    const sent = await POST(new Request("http://localhost/api/public/shop", { method: "POST", body: '{"name":"ก"}' }));
    expect(sent.status).toBe(201);
    expect(upstream.mock.calls.map(([path, opts]) => [path, opts?.method, opts?.auth])).toEqual([
      ["/shop", undefined, false],
      ["/public/shop-orders", "POST", false],
    ]);
  });

  it("refuses too long an order before asking FastAPI, and says when it can't be reached", async () => {
    const send = (body: string) => POST(new Request("http://localhost/api/public/shop", { method: "POST", body }));
    expect((await send("x".repeat(64 * 1024 + 1))).status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
    upstream.mockRejectedValue(new Error("down"));
    expect((await send("{}")).status).toBe(502);
  });

  it("lets a phone keep a picture, but not a refusal, and asks only for a product number", async () => {
    upstream.mockResolvedValueOnce(new Response("webp", { headers: { "content-type": "image/webp" } }));
    const found = await open("5");
    expect([upstream.mock.calls[0][0], found.headers.get("content-type"), found.headers.get("cache-control")]).toEqual(["/shop/images/5", "image/webp", "public, max-age=3600"]);
    upstream.mockResolvedValueOnce(new Response("{}", { status: 404 }));
    const missing = await open("6");
    expect([missing.status, missing.headers.get("cache-control")]).toEqual([404, "no-store"]);
    expect((await open("../orders")).status).toBe(404);
    expect(upstream).toHaveBeenCalledTimes(2);
  });
});
