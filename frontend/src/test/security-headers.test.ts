import { afterEach, describe, expect, it, vi } from "vitest";

import nextConfig from "../../next.config";

afterEach(() => vi.unstubAllEnvs());

describe("security headers", () => {
  it("pages may load only from the app itself", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const [rule] = await nextConfig.headers!();
    const csp = rule.headers.find((h) => h.key === "Content-Security-Policy")?.value ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/https?:|\*|unsafe-eval/);
  });

  it("covers pages, not the API or document links", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const [rule] = await nextConfig.headers!();
    const source = new RegExp(`^${rule.source}$`);
    for (const path of ["/", "/login", "/dashboard", "/documents"]) expect(path, path).toMatch(source);
    for (const path of ["/api/bff/products", "/d/abc"]) expect(path, path).not.toMatch(source);
  });

  it("is off in development and never names the framework", async () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(await nextConfig.headers!()).toEqual([]);
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
