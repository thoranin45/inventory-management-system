import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/api/server", () => ({ rawRequest: vi.fn() }));

import { rawRequest } from "@/lib/api/server";
import { GET, POST } from "./route";

/* Meta's servers call this route. What every webhook has in common is tested with LINE's. */

const upstream = vi.mocked(rawRequest);
const ADDRESS = "http://localhost/api/messenger/webhook";

beforeEach(() => void upstream.mockReset());

describe("/api/messenger/webhook", () => {
  it("forwards the exact bytes, escapes and all, with Meta's signature", async () => {
    upstream.mockResolvedValue(new Response('{"success":true}', { status: 200 }));
    const body = String.raw`{"object":"page","entry":[{"messaging":[{"message":{"text":"\u0e19\u0e49\u0e33 \/"}}]}]}`;
    const res = await POST(new Request(ADDRESS, { method: "POST", body, headers: { "x-hub-signature-256": "sha256=ab", "x-line-signature": "no", cookie: "ims=1" } }));
    expect(res.status).toBe(200);
    const [path, sent] = upstream.mock.calls[0];
    expect([path, sent!.auth, sent!.headers]).toEqual(["/messenger/webhook", false, { "x-hub-signature-256": "sha256=ab" }]);
    expect(new TextDecoder().decode(sent!.body as Uint8Array)).toBe(body);
  });

  it("answers Meta's question with nothing but the challenge, and passes on only what Meta asks", async () => {
    upstream.mockResolvedValueOnce(new Response("1158201444", { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } }));
    const res = await GET(new Request(`${ADDRESS}?hub.mode=subscribe&hub.verify_token=a%20word&hub.challenge=1158201444&other=x`));
    expect([res.status, await res.text(), res.headers.get("content-type")]).toEqual([200, "1158201444", "text/plain; charset=utf-8"]);
    expect(upstream).toHaveBeenCalledWith("/messenger/webhook?hub.mode=subscribe&hub.verify_token=a+word&hub.challenge=1158201444", { auth: false });
    upstream.mockResolvedValueOnce(new Response("{}", { status: 403 }));
    expect((await GET(new Request(ADDRESS))).status).toBe(403);
    upstream.mockRejectedValueOnce(new Error("down"));
    expect((await GET(new Request(ADDRESS))).status).toBe(502);
  });
});
