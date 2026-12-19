import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/api/server", () => ({ rawRequest: vi.fn() }));

import { rawRequest } from "@/lib/api/server";
import { POST } from "./route";

/* I2: LINE's servers call this route; the body must reach FastAPI byte for byte (signature). */

const mocked = vi.mocked(rawRequest);

beforeEach(() => {
  mocked.mockReset();
});

function lineRequest(body: string, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/line/webhook", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "x-line-signature": "c2ln", ...headers },
  });
}

describe("POST /api/line/webhook", () => {
  it("forwards the exact bytes and the signature, without a session", async () => {
    mocked.mockResolvedValue(new Response('{"success":true}', { status: 200, headers: { "content-type": "application/json" } }));
    const body = '{"destination":"U1","events":[{"type":"message","message":{"text":"IMS-7K3P-Q9XD ไทย"}}]}';
    const res = await POST(lineRequest(body));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const [path, opts] = mocked.mock.calls[0];
    expect(path).toBe("/line/webhook");
    expect(opts).toMatchObject({ method: "POST", auth: false, contentType: "application/json", headers: { "x-line-signature": "c2ln" } });
    expect(new TextDecoder().decode(opts!.body as Uint8Array)).toBe(body);
  });

  it("passes FastAPI's refusal through (a bad signature stays a 401)", async () => {
    mocked.mockResolvedValue(new Response('{"success":false,"message":"Invalid LINE signature"}', { status: 401 }));
    const res = await POST(lineRequest("{}", { "x-line-signature": "" }));
    expect(res.status).toBe(401);
    expect(mocked.mock.calls[0][1]).toMatchObject({ headers: {} });
  });

  it("refuses a body bigger than LINE ever sends, before calling FastAPI", async () => {
    const res = await POST(lineRequest("x".repeat(256 * 1024 + 1)));
    expect(res.status).toBe(413);
    expect(mocked).not.toHaveBeenCalled();
  });

  it("answers 502 when FastAPI cannot be reached", async () => {
    mocked.mockRejectedValue(new Error("down"));
    const res = await POST(lineRequest("{}"));
    expect(res.status).toBe(502);
  });
});
