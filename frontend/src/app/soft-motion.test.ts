/**
 * Soft motion guard (Owner 2026-12-11: details on the right and tab switches
 * should appear softly). Reads globals.css as text; no browser needed.
 *  - every animation names keyframes that exist, and each name is defined once
 *    (a second `@keyframes wc-sheet-in` once silently turned the phone "More"
 *    sheet's slide-up into a fade)
 *  - each Radix open/close pair uses two different animation names: Presence
 *    keeps a closing element mounted only when its animation name changes
 *  - all of it sits behind prefers-reduced-motion: no-preference
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The bodies of every `@media (prefers-reduced-motion: no-preference)` block. */
function noPreferenceBlocks(): string {
  const out: string[] = [];
  const marker = "@media (prefers-reduced-motion: no-preference)";
  for (let at = css.indexOf(marker); at >= 0; at = css.indexOf(marker, at + 1)) {
    const open = css.indexOf("{", at);
    let depth = 0;
    let end = open;
    for (; end < css.length; end++) {
      if (css[end] === "{") depth++;
      if (css[end] === "}" && --depth === 0) break;
    }
    out.push(css.slice(open + 1, end));
  }
  return out.join("\n");
}

/** The animation name a rule for `selector` (alone or in a selector list) sets inside `scope`. */
function animationName(scope: string, selector: string): string | null {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m0 = new RegExp(`${esc}\\s*[{,]`).exec(scope);
  if (!m0) return null;
  const at = m0.index;
  const body = scope.slice(scope.indexOf("{", at) + 1, scope.indexOf("}", at));
  const m = body.match(/animation:\s*([a-z0-9-]+)/);
  return m ? m[1] : null;
}

describe("soft motion", () => {
  const keyframes = [...css.matchAll(/@keyframes\s+([a-z0-9-]+)/g)].map((m) => m[1]);

  it("defines each keyframes name once", () => {
    const dupes = keyframes.filter((name, i) => keyframes.indexOf(name) !== i);
    expect(dupes).toEqual([]);
  });

  it("only animates with keyframes that exist", () => {
    const used = [...css.matchAll(/animation:\s*([a-z][a-z0-9-]*)/g)].map((m) => m[1]).filter((n) => n !== "none");
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((n) => !keyframes.includes(n))).toEqual([]);
  });

  const motion = noPreferenceBlocks();

  it.each([
    [".wc-drawer", "wc-drawer-in", "wc-drawer-out"],
    [".wc-overlay", "wc-fade-in", "wc-fade-out"],
    [".wc-dialog", "wc-dialog-in", "wc-dialog-out"],
    [".wc-sidebar-drawer", "wc-sidebar-in", "wc-sidebar-out"],
    [".wc-more-sheet", "wc-sheet-in", "wc-sheet-out"],
  ])("%s animates in and out (distinct names) only without reduced motion", (selector, inName, outName) => {
    expect(animationName(motion, `${selector}[data-state="open"]`)).toBe(inName);
    expect(animationName(motion, `${selector}[data-state="closed"]`)).toBe(outName);
    // nowhere outside the no-preference blocks
    const outside = css.split("@media (prefers-reduced-motion: no-preference)")[0];
    expect(animationName(outside, `${selector}[data-state="open"]`)).toBeNull();
  });

  it("fades new list rows, slides the detail pane and glides the tab highlight", () => {
    expect(animationName(motion, ".wc-row-in")).toBe("wc-fade-in");
    expect(animationName(motion, ".wc-pane-in")).toBe("wc-pane-in");
    expect(motion).toMatch(/\.wc-tab-pill\[data-glide\]\s*\{\s*transition:[^}]*transform[^}]*width/);
    // the pill's own box (position, colour) applies with or without motion
    expect(css).toMatch(/\.wc-tab-pill\s*\{[^}]*position:\s*absolute[^}]*background:\s*var\(--surface\)/);
  });
});
