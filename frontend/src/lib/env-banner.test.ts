import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { environmentBanner } from "./env-banner";

describe("environmentBanner (UI pack 3c)", () => {
  it("shows the banner only when the container says uat", () => {
    expect(environmentBanner("uat")).toBe("uat");
    expect(environmentBanner(" UAT ")).toBe("uat");
    expect(environmentBanner(undefined)).toBeNull();
    expect(environmentBanner("")).toBeNull();
    expect(environmentBanner("production")).toBeNull();
    expect(environmentBanner("1")).toBeNull();
  });

  it("keeps the shell, overlays and boxes clear of the banner", () => {
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    // production: zero, nothing moves
    expect(css).toMatch(/:root \{\s*--env-banner-h: 0px;\s*\}/);
    expect(css).toContain("height: calc(100dvh - var(--env-banner-h));");
    expect(css).toMatch(/\.wc-overlay,\s*\.wc-sidebar-scrim \{\s*top: var\(--env-banner-h\);/);
    expect(css).toMatch(/\.wc-box \{[^}]*\btop: calc\(var\(--env-banner-h\) /);
    expect(css).toMatch(/html\[data-env-banner\] body \{\s*padding-top: var\(--env-banner-h\);/);
  });
});
