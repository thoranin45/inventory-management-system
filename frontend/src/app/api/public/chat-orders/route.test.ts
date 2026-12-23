import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/api/server", () => ({ rawRequest: vi.fn() }));

import { rawRequest } from "@/lib/api/server";
import { POST } from "./route";

const upstream = vi.mocked(rawRequest);
const send = (body: string, headers: Record<string, string> = { authorization: "Bearer ims_test" }) =>
  POST(new Request("http://localhost/api/public/chat-orders", { method: "POST", body, headers }));

beforeEach(() => {
  upstream.mockReset();
});

describe("POST /api/public/chat-orders", () => {
  it("passes the key and the exact body on, without the browser's session", async () => {
    upstream.mockResolvedValue(new Response('{"success":true}', { status: 201, headers: { "content-type": "application/json" } }));
    const body = '{"channel":"LINE","message_id":"1","message":"น้ำดื่ม 2 ลัง"}';
    const res = await send(body);
    expect([res.status, res.headers.get("cache-control"), await res.text()]).toEqual([201, "no-store", '{"success":true}']);
    const [path, opts] = upstream.mock.calls[0];
    expect(path).toBe("/public/chat-orders");
    expect(opts).toMatchObject({ method: "POST", auth: false, contentType: "application/json", headers: { authorization: "Bearer ims_test" } });
    expect(new TextDecoder().decode(opts!.body as Uint8Array)).toBe(body);
  });

  it("refuses a call without a key, or with too long a body, before asking FastAPI", async () => {
    expect((await send("{}", {})).status).toBe(401);
    expect((await send("x".repeat(64 * 1024 + 1))).status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("passes a refusal on, with when to try again", async () => {
    upstream.mockResolvedValue(new Response("{}", { status: 429, headers: { "retry-after": "60" } }));
    const res = await send("{}");
    expect([res.status, res.headers.get("retry-after")]).toEqual([429, "60"]);
  });

  it("answers 502 when FastAPI cannot be reached", async () => {
    upstream.mockRejectedValue(new Error("down"));
    expect((await send("{}")).status).toBe(502);
  });
});
