import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/api/server", () => ({ rawRequest: vi.fn() }));
const jar = vi.hoisted(() => ({ kept: new Map<string, { value: string; options?: object }>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => jar.kept.get(name),
    set: (name: string, value: string, options: object) => void jar.kept.set(name, { value, options }),
    delete: (name: string) => void jar.kept.delete(name),
  }),
}));

import { rawRequest } from "@/lib/api/server";
import { GET as callback } from "./callback/route";
import { DELETE, GET } from "./route";

const upstream = vi.mocked(rawRequest);
const URL_AT_LINE = "https://access.line.me/oauth2/v2.1/authorize?state=s1";
const says = (data: object, status = 200) => new Response(JSON.stringify({ success: true, message: "", data }), { status });
const leave = (query = "") => GET(new Request(`http://localhost/api/public/line-login${query}`));
const comeBack = (query: string) => callback(new Request(`http://localhost/api/public/line-login/callback?${query}`));
const where = (res: Response) => [res.status, res.headers.get("location")];

beforeEach(() => {
  jar.kept.clear();
  upstream.mockReset().mockImplementation(async (path) => (path.endsWith("start") ? says({ state: "s1", url: URL_AT_LINE }) : says({ session: "U1.9.ff", seconds: 60 })));
});

describe("signing in with LINE on the order page", () => {
  it("goes to LINE and comes back signed in, to the page it left", async () => {
    expect(where(await leave("?back=again"))).toEqual([303, URL_AT_LINE]);
    expect(where(await comeBack("code=c1&state=s1"))).toEqual([303, "/shop?view=again"]);
    expect(new TextDecoder().decode(upstream.mock.calls[1][1]?.body as Uint8Array)).toBe('{"code":"c1","state":"s1"}');
    expect([...jar.kept]).toEqual([["ims_shop_line", { value: "U1.9.ff", options: expect.objectContaining({ httpOnly: true, sameSite: "lax", maxAge: 60 }) }]]);
  });

  it("takes no answer this browser did not ask for", async () => {
    expect(where(await comeBack("code=c1&state=s1"))).toEqual([303, "/shop"]);
    await leave();
    await comeBack("code=c1&state=another");
    await comeBack("code=c1&state=s1"); // asked once, answered once
    expect(upstream.mock.calls.map(([path]) => path)).toEqual(["/public/line-login/start"]);
    expect(jar.kept.size).toBe(0);
  });

  it("goes on without it when the person says no, LINE fails, or the shop has not set it up", async () => {
    await leave("?back=cart");
    expect(where(await comeBack("error=ACCESS_DENIED&state=s1"))).toEqual([303, "/shop?view=cart"]);
    await leave();
    upstream.mockResolvedValueOnce(new Response("{}", { status: 502 }));
    expect(where(await comeBack("code=c1&state=s1"))).toEqual([303, "/shop"]);
    upstream.mockResolvedValueOnce(new Response("{}", { status: 404 }));
    expect(where(await leave())).toEqual([303, "/shop"]);
    expect(jar.kept.size).toBe(0);
  });

  it("sends nobody anywhere but LINE and the order page, and signs out", async () => {
    upstream.mockResolvedValueOnce(says({ state: "s1", url: "https://evil.example.com/" }));
    expect(where(await leave())).toEqual([303, "/shop"]);
    await leave("?back=//evil.example.com");
    expect(where(await comeBack("code=c1&state=s1"))).toEqual([303, "/shop"]);
    expect((await DELETE()).status).toBe(200);
    expect(jar.kept.size).toBe(0);
  });
});
