/**
 * UI audit settings: which pages, in which viewport × theme × language, with
 * which optional checks. Everything is chosen through environment variables so
 * the same suite can run a quick pass or the full matrix (see README.md).
 */
import fs from "node:fs";
import path from "node:path";

export type Theme = "light" | "dark";
export type Locale = "th" | "en";
export type Viewport = { name: string; width: number; height: number };
export type Combo = { name: string; viewport: Viewport; theme: Theme; locale: Locale };

const VIEWPORTS: Viewport[] = [
  { name: "phone", width: 390, height: 844 },
  { name: "tablet", width: 834, height: 1112 },
  { name: "desktop", width: 1440, height: 900 },
];
const THEMES: Theme[] = ["light", "dark"];
const LOCALES: Locale[] = ["th", "en"];

function combo(viewport: Viewport, theme: Theme, locale: Locale): Combo {
  return { name: `${viewport.name}-${viewport.width} ${theme} ${locale}`, viewport, theme, locale };
}

/** "full" (default): every viewport × theme × language. "quick": three representative combinations. */
export const PROFILE = process.env.UI_AUDIT_PROFILE === "quick" ? "quick" : "full";

export const COMBOS: Combo[] =
  PROFILE === "quick"
    ? [combo(VIEWPORTS[2], "light", "th"), combo(VIEWPORTS[0], "light", "th"), combo(VIEWPORTS[2], "dark", "en")]
    : VIEWPORTS.flatMap((vp) => THEMES.flatMap((theme) => LOCALES.map((locale) => combo(vp, theme, locale))));

export const SETTINGS = {
  /** axe-core WCAG scan on every page (UI_AUDIT_AXE=off to skip it). */
  axe: process.env.UI_AUDIT_AXE !== "off",
  /** Fail a page that has error-level findings (default: report only). */
  strict: process.env.UI_AUDIT_STRICT === "1",
  /** "findings" (default): screenshot pages with findings; "all"; or "off". */
  screenshots: (["all", "off"].includes(process.env.UI_AUDIT_SCREENSHOTS ?? "")
    ? process.env.UI_AUDIT_SCREENSHOTS
    : "findings") as "findings" | "all" | "off",
  /** Which signed-in user the pages are seen as: "admin" (default) or "warehouse". */
  role: process.env.UI_AUDIT_ROLE === "warehouse" ? "warehouse" : "admin",
} as const;

/** The Next.js app, the only thing the browser talks to. */
export const BASE_URL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/+$/, "");

/**
 * The existing user the pages are seen as. Nothing is created: for the warehouse
 * role, E2E_WAREHOUSE_USERNAME / E2E_WAREHOUSE_PASSWORD must name a real account.
 */
export function credentials(): { username: string; password: string } {
  const prefix = SETTINGS.role === "warehouse" ? "E2E_WAREHOUSE" : "E2E_ADMIN";
  const username = process.env[`${prefix}_USERNAME`];
  const password = process.env[`${prefix}_PASSWORD`];
  if (!username || !password) throw new Error(`set ${prefix}_USERNAME and ${prefix}_PASSWORD (see e2e/ui-audit/README.md)`);
  return { username, password };
}

/** WCAG 2.0/2.1/2.2 level A and AA rules. */
export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const APP_SHELL_DIR = path.resolve(__dirname, "../../../src/app/(app)");

/**
 * Every page of the signed-in app shell, found from `src/app/(app)/**\/page.tsx`
 * so a new page is audited without editing this suite. Pages with a dynamic
 * segment (`[id]`) need a real id and are only listed as skipped; pass concrete
 * paths for them in UI_AUDIT_EXTRA_ROUTES.
 */
export function discoverRoutes(): { audited: string[]; dynamic: string[] } {
  const audited: string[] = [];
  const dynamic: string[] = [];
  const walk = (dir: string, segments: string[]) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        // "_private" folders and "@slot" parallel routes are not URL segments to visit.
        if (entry.name.startsWith("_") || entry.name.startsWith("@")) continue;
        // "(group)" folders add no URL segment.
        const isGroup = /^\(.*\)$/.test(entry.name);
        walk(path.join(dir, entry.name), isGroup ? segments : [...segments, entry.name]);
      } else if (/^page\.(tsx|ts|jsx|js)$/.test(entry.name)) {
        const route = `/${segments.join("/")}`;
        (segments.some((s) => s.startsWith("[")) ? dynamic : audited).push(route);
      }
    }
  };
  walk(APP_SHELL_DIR, []);
  return { audited: audited.sort(), dynamic: dynamic.sort() };
}

function listFromEnv(name: string): string[] {
  return (process.env[name] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.startsWith("/") ? s : `/${s}`));
}

/**
 * UI_AUDIT_ROUTES replaces the discovered list (e.g. "/invoices,/ar-aging");
 * UI_AUDIT_EXTRA_ROUTES adds paths such as "/picking/3" for dynamic pages.
 */
export function selectRoutes(): { routes: string[]; dynamicSkipped: string[] } {
  const found = discoverRoutes();
  const only = listFromEnv("UI_AUDIT_ROUTES");
  const extra = listFromEnv("UI_AUDIT_EXTRA_ROUTES");
  const routes = [...new Set([...(only.length ? only : found.audited), ...extra])];
  return { routes, dynamicSkipped: only.length ? [] : found.dynamic };
}

export const STATE_FILE = "e2e/.auth/ui-audit-user.json";
