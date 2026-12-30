/**
 * Wide screens (Owner 2026-12-23: everything is one size larger on a 32-inch 2K
 * monitor). Reads the CSS and the components as
 * text; no browser needed. The text sizes are the part that can rot: a size
 * used in a component but missing from wide-screen.css would stay small next to
 * larger text.
 */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = resolve(process.cwd(), "src");
const css = readFileSync(resolve(src, "app/wide-screen.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const globals = readFileSync(resolve(src, "app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const files = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx"))
  .map((f) => ({ f, text: readFileSync(resolve(src, f), "utf8") }));

/** `min-[768px]:text-[13px]` as a CSS class selector */
const selector = (name: string) => "." + name.replace(/[^\w-]/g, "\\$&");

describe("wide screens", () => {
  it("knows every text size the components use, also the ones that start at a breakpoint", () => {
    const used = new Set<string>();
    for (const { text } of files) {
      for (const m of text.matchAll(/(?<![\w-])((?:[a-z-]+-\[[^\]\s]+\]:|\[[^\]\s]+\]:|[a-z-]+:)*)text-\[([\d.]+)px\]/g)) {
        // sizes for small screens only never meet the wide-screen rules
        if (!/max-\[/.test(m[1])) used.add(m[0]);
      }
    }
    expect(used.size).toBeGreaterThan(15);
    expect([...used].filter((name) => !css.includes(selector(name)))).toEqual([]);
  });

  it("scales each size by its own value", () => {
    const rules = [...css.matchAll(/text-\\\[([\d.\\]+)px\\\][^{]*\{\s*font-size:\s*calc\(([\d.]+)px \* var\(--type-scale\)\)/g)];
    expect(rules.length).toBeGreaterThan(15);
    for (const [, name, value] of rules) expect(value).toBe(name.replaceAll("\\", ""));
  });

  it("the stylesheet's own text grows by the same factor", () => {
    const fixed = [...globals.matchAll(/font-size:\s*([^;]+);/g)].map((m) => m[1]).filter((v) => /px/.test(v) && !v.includes("var(--type-scale)"));
    expect(fixed).toEqual([]);
    expect(globals).toMatch(/--type-scale:\s*1;/);
  });

  it("a box in the centre grows with the text and has two columns where there is room", () => {
    const widths = [...globals.matchAll(/\.wc-box(?:\[data-size="[a-z]+"\])?\s*\{[^}]*?\n\s*width:\s*([^;]+);/g)].map((m) => m[1]);
    expect(widths.filter((w) => w.startsWith("min(94vw, ")).every((w) => w.endsWith("rem)"))).toBe(true);
    expect(widths.length).toBeGreaterThan(3);
    expect(globals).toMatch(/\n\.wc-box-body\s*\{\s*container-type:\s*inline-size/);
    expect(css).toMatch(/@container \(min-width: 640px\)[\s\S]*\.wc-detail\s*\{[^}]*columns:\s*2/);
  });
});
