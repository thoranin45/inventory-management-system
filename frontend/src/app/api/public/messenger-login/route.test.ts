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
import { GET } from "./route";

const upstream = vi.mocked(rawRequest);
const open = async (query: string) => {
  const res = await GET(new Request(`http://localhost/api/public/messenger-login?${query}`));
  return [res.status, res.headers.get("location")];
};

beforeEach(() => {
  jar.kept.clear();
  upstream.mockReset().mockImplementation(async () => new Response(JSON.stringify({ data: { session: "123.9.ff", seconds: 60 } }), { status: 200 }));
});

describe("a person's own button in Messenger", () => {
  it("opens the order page as them, on the page it was made for and nowhere else", async () => {
    expect(await open("key=123.8.aa")).toEqual([303, "/shop"]);
    expect([upstream.mock.calls[0][0], new TextDecoder().decode(upstream.mock.calls[0][1]?.body as Uint8Array)]).toEqual(["/public/messenger-login", '{"key":"123.8.aa"}']);
    expect([...jar.kept]).toEqual([["ims_shop_line", { value: "123.9.ff", options: expect.objectContaining({ httpOnly: true, sameSite: "lax", maxAge: 60 }) }]]);
    expect(await open("key=123.8.aa&back=bills")).toEqual([303, "/shop?view=bills"]);
    expect(await open("key=123.8.aa&back=//evil.example.com")).toEqual([303, "/shop"]);
  });

  it("says that it is too old, unless this browser is known already", async () => {
    upstream.mockImplementation(async () => new Response("{}", { status: 410 }));
    expect(await open("key=old&back=bills")).toEqual([303, "/shop?view=expired"]);
    expect(await open("")).toEqual([303, "/shop?view=expired"]);
    jar.kept.set("ims_shop_line", { value: "123.9.ff" });
    expect(await open("key=old&back=bills")).toEqual([303, "/shop?view=bills"]);
    expect(jar.kept.get("ims_shop_line")).toEqual({ value: "123.9.ff" });
  });
});
