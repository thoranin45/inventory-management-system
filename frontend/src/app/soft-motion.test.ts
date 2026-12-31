/**
 * Soft motion guard (Owner 2026-12-11: details and tab switches should appear
 * softly; 2026-12-23: every menu too). Reads globals.css as text; no browser needed.
 *  - every animation names keyframes that exist, and each name is defined once
 *    (a second `@keyframes wc-sheet-in` once silently turned the phone "More"
 *    sheet's slide-up into a fade)
 *  - each Radix open/close pair uses two different animation names: Presence
 *    keeps a closing element mounted only when its animation name changes
 *  - all of it sits behind prefers-reduced-motion: no-preference
 */
import { readdirSync, readFileSync } from "node:fs";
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
    [".wc-box", "wc-dialog-in", "wc-dialog-out"],
    [".wc-overlay", "wc-fade-in", "wc-fade-out"],
    [".wc-dialog", "wc-dialog-in", "wc-dialog-out"],
    [".wc-sidebar-drawer", "wc-sidebar-in", "wc-sidebar-out"],
    [".wc-more-sheet", "wc-sheet-in", "wc-sheet-out"],
    [".wc-menu", "wc-menu-in", "wc-menu-out"],
  ])("%s animates in and out (distinct names) only without reduced motion", (selector, inName, outName) => {
    expect(animationName(motion, `${selector}[data-state="open"]`)).toBe(inName);
    expect(animationName(motion, `${selector}[data-state="closed"]`)).toBe(outName);
    // nowhere outside the no-preference blocks
    const outside = css.split("@media (prefers-reduced-motion: no-preference)")[0];
    expect(animationName(outside, `${selector}[data-state="open"]`)).toBeNull();
  });

  it("fades pages, panels and waiting rows, slides the detail pane and glides the tab highlight", () => {
    expect(animationName(motion, ".wc-content > *")).toBe("wc-fade-in");
    expect(animationName(motion, ".wc-box-body > *")).toBe("wc-fade-in");
    expect(animationName(motion, ".wc-view-in")).toBe("wc-fade-in");
    expect(animationName(motion, ".wc-skeleton-in")).toBe("wc-fade-in");
    expect(animationName(motion, ".wc-pane-in")).toBe("wc-pane-in");
    expect(motion).toMatch(/\.wc-tab-pill\[data-glide\]\s*\{\s*transition:[^}]*transform[^}]*width/);
    // the old rows step back softly, and only then
    expect(motion).toMatch(/\.wc-list-body\s*\{\s*transition:\s*opacity/);
    // the pill's own box (position, colour) applies with or without motion
    expect(css).toMatch(/\.wc-tab-pill\s*\{[^}]*position:\s*absolute[^}]*background:\s*var\(--surface\)/);
  });

  // Owner 2026-12-23: the whole page moved 7.5 px sideways when a tab made the list
  // shorter than the window and the scrollbar went away.
  it.each([".wc-content", ".wc-box-body"])("%s keeps the scrollbar's room at all times", (selector) => {
    const esc = selector.replace(".", "\\.");
    expect(css).toMatch(new RegExp(`\\n${esc}\\s*\\{[^}]*scrollbar-gutter:\\s*stable`));
  });

  // Owner 2026-12-25 and 2026-12-30: details, forms and papers used to slide in at the right.
  it("a box stands in the centre and nothing moves in from the right", () => {
    const box = css.match(/\n\.wc-box\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(box).toMatch(/right:\s*0;\s*left:\s*0;/);
    expect(box).toMatch(/margin-inline:\s*auto/);
    // hung from the top: when it grows, what is being read stays where it is
    expect(box).toMatch(/top:\s*calc\(var\(--env-banner-h\) \+ var\(--box-gap\)\)/);
    expect(css).not.toMatch(/translateX\(\s*100%/);
    expect(css).not.toMatch(/wc-drawer|--drawer-/);
  });

  it("the content area holds its own hidden texts, so the window never gets a second scrollbar", () => {
    expect(css).toMatch(/\n\.wc-content\s*\{\s*position:\s*relative/);
  });

  it("every menu and picker uses the one drop-down motion", () => {
    const files = readdirSync(resolve(process.cwd(), "src/components"), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx"))
      .map((f) => ({ f, text: readFileSync(resolve(process.cwd(), "src/components", f), "utf8") }));
    const missing: string[] = [];
    let found = 0;
    for (const { f, text } of files) {
      for (const m of text.matchAll(/<(?:DropdownMenu|Popover)\.Content\b[\s\S]*?className="([^"]*)"/g)) {
        found++;
        if (!/\bwc-menu\b|\bwc-nav-flyout\b/.test(m[1])) missing.push(f);
      }
    }
    expect(found).toBeGreaterThan(9);
    expect(missing).toEqual([]);
  });
});
