import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/api/server", () => ({ rawRequest: vi.fn() }));
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined) }) }));

import { rawRequest } from "@/lib/api/server";
import { GET as picture } from "./images/[id]/route";
import { GET as order } from "./orders/[token]/route";
import { GET as mine } from "./orders/route";
import { GET, POST } from "./route";

const upstream = vi.mocked(rawRequest);
const open = (id: string) => picture(new Request(`http://localhost/api/public/shop/images/${id}`), { params: Promise.resolve({ id }) });

beforeEach(() => {
  jar.clear();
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

  it("tells FastAPI which LINE account is ordering, from the cookie alone", async () => {
    upstream.mockImplementation(async () => new Response("{}"));
    const send = () => POST(new Request("http://localhost/api/public/shop", { method: "POST", body: "{}", headers: { "x-shop-session": "from-the-browser" } }));
    await send();
    await mine();
    jar.set("ims_shop_line", "Uabc.1700000000.ff");
    await send();
    await mine();
    jar.set("ims_shop_line", "not a header\n");
    await mine();
    expect(upstream.mock.calls.map(([, opts]) => opts?.headers)).toEqual([{}, {}, { "x-shop-session": "Uabc.1700000000.ff" }, { "x-shop-session": "Uabc.1700000000.ff" }, {}]);
  });

  it("opens one order by its link only", async () => {
    upstream.mockImplementation(async () => new Response("{}"));
    const open = (token: string) => order(new Request("http://localhost/x"), { params: Promise.resolve({ token }) });
    expect((await open("42-abc_DEF")).status).toBe(200);
    expect((await open("../shop")).status).toBe(404);
    expect(upstream.mock.calls.map(([path]) => path)).toEqual(["/public/shop-orders/42-abc_DEF"]);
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
