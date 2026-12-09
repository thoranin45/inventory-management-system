/**
 * Page checks for the UI audit. `collectPageFacts` runs inside the page (it is
 * serialised by Playwright, so it must not use anything from this module's
 * scope); the other functions turn those facts into findings in Node.
 */
import { en } from "../../../src/lib/i18n/dictionaries/en";
import { th } from "../../../src/lib/i18n/dictionaries/th";
import type { Combo } from "./settings";

export type Severity = "error" | "warning";
export type Finding = {
  rule: string;
  severity: Severity;
  message: string;
  /** Part of the problem's identity: the summary groups findings by rule + message + detail. */
  detail?: string;
  /** Shown with the problem but not part of its identity (e.g. an element's label in one language). */
  example?: string;
  /**
   * When set, the problem's identity on its page instead of message + detail. Used where the
   * message is in the page's language (table captions), so TH and EN views of one table group.
   */
  key?: string;
  helpUrl?: string;
};

export type ClippedTable = { index: number; label: string; tableWidth: number; visibleWidth: number; hiddenColumns: string[] };
export type PageFacts = {
  lang: string;
  theme: string | null;
  viewportWidth: number;
  overflowX: number;
  h1Count: number;
  text: string;
  /** Visible text nodes and placeholder / aria-label / title texts, trimmed. */
  strings: string[];
  clippedTables: ClippedTable[];
};

/** Runs in the browser. Self-contained on purpose. */
export function collectPageFacts(): PageFacts {
  type Checkable = Element & { checkVisibility?: (options?: Record<string, boolean>) => boolean };
  const isVisible = (el: Element | null): boolean => {
    if (!el) return false;
    const check = (el as Checkable).checkVisibility;
    if (typeof check === "function") return check.call(el, { checkOpacity: true, checkVisibilityCSS: true });
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

  const strings = new Set<string>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && strings.size < 5000; node = walker.nextNode()) {
    const text = clean(node.textContent);
    if (text.length >= 2 && text.length <= 300 && isVisible(node.parentElement)) strings.add(text);
  }
  for (const el of Array.from(document.querySelectorAll("[placeholder], [aria-label], [title]"))) {
    if (!isVisible(el)) continue;
    for (const attr of ["placeholder", "aria-label", "title"]) {
      const text = clean(el.getAttribute(attr));
      if (text.length >= 2 && text.length <= 300) strings.add(text);
    }
  }

  const clippedTables: ClippedTable[] = [];
  for (const [index, table] of Array.from(document.querySelectorAll("table")).entries()) {
    if (!isVisible(table)) continue;
    let box: HTMLElement | null = table.parentElement;
    while (box && box !== document.body) {
      const overflow = getComputedStyle(box).overflowX;
      if (overflow === "auto" || overflow === "scroll" || overflow === "hidden" || overflow === "clip") break;
      box = box.parentElement;
    }
    if (!box || box === document.body) continue;
    const container: HTMLElement = box;
    const visibleRight = container.getBoundingClientRect().left + container.clientWidth;
    const tableWidth = Math.round(table.scrollWidth);
    const visibleWidth = Math.round(container.clientWidth);
    if (tableWidth <= visibleWidth + 2) continue;
    const headerCells = Array.from(table.querySelectorAll("thead th, thead td"));
    const hiddenColumns = headerCells
      .filter((cell) => cell.getBoundingClientRect().right > visibleRight + 2)
      .map((cell) => clean((cell as HTMLElement).innerText) || "(unnamed column)");
    const label =
      clean(table.getAttribute("aria-label")) ||
      clean(table.querySelector("caption")?.textContent) ||
      clean((headerCells[0] as HTMLElement | undefined)?.innerText) ||
      "table";
    clippedTables.push({ index, label, tableWidth, visibleWidth, hiddenColumns });
  }

  return {
    lang: document.documentElement.lang,
    theme: document.documentElement.getAttribute("data-theme"),
    viewportWidth: window.innerWidth,
    overflowX: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth,
    h1Count: Array.from(document.querySelectorAll("h1")).filter(isVisible).length,
    text: (document.body.innerText ?? "").slice(0, 400_000),
    strings: Array.from(strings),
    clippedTables,
  };
}

type Dict = Record<string, Record<string, string>>;
const EN = en as unknown as Dict;
const TH = th as unknown as Dict;

/** Static dictionary messages (with `{placeholders}` left out: they never render verbatim). */
function messages(dict: Dict): Set<string> {
  const out = new Set<string>();
  for (const table of Object.values(dict)) {
    for (const value of Object.values(table)) {
      const text = value.replace(/\s+/g, " ").trim();
      if (text && !text.includes("{")) out.add(text);
    }
  }
  return out;
}
const EN_MESSAGES = messages(EN);
const TH_MESSAGES = messages(TH);

const NAMESPACES = Object.keys(EN);
const RAW_KEY = new RegExp(`\\b(${NAMESPACES.join("|")})\\.([A-Za-z][A-Za-z0-9_]*)\\b`, "g");
const PLACEHOLDER = /\{[A-Za-z_][A-Za-z0-9_]*\}/g;
const JUNK = /\b(undefined|NaN|Invalid Date)\b|\[object Object\]/g;
const NULL_WORD = /(^|[\s:(|])null($|[\s,.)|])/gm;
const ENUM_CODE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;
const THAI = /[฀-๿]/;

const uniq = (items: string[], limit = 12) => [...new Set(items)].slice(0, limit);
const matches = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => m[0].trim());

export function findingsFromFacts(facts: PageFacts, combo: Combo): Finding[] {
  const out: Finding[] = [];
  const add = (rule: string, severity: Severity, message: string, detail?: string, key?: string) =>
    out.push({ rule, severity, message, ...(detail ? { detail } : {}), ...(key ? { key } : {}) });

  if (facts.lang !== combo.locale) add("locale-not-applied", "error", `<html lang> is "${facts.lang}", expected "${combo.locale}"`);
  if (facts.theme !== combo.theme) add("theme-not-applied", "error", `data-theme is "${facts.theme}", expected "${combo.theme}"`);

  if (facts.overflowX > 1) {
    add("page-scrolls-sideways", "error", `The page is ${facts.overflowX}px wider than the ${facts.viewportWidth}px viewport`);
  }
  if (facts.h1Count === 0) add("missing-h1", "warning", "No visible <h1> page title");

  for (const t of facts.clippedTables) {
    const hidden = t.hiddenColumns.length ? `; columns not fully visible: ${t.hiddenColumns.join(", ")}` : "";
    add(
      "table-columns-off-screen",
      "warning",
      `Table "${t.label}" is ${t.tableWidth}px wide in a ${t.visibleWidth}px box${hidden}`,
      "Users must scroll the table sideways to see these columns; check that the important ones are visible first.",
      `table ${t.index + 1} at ${combo.viewport.name} width`,
    );
  }

  const rawKeys = matches(facts.text, RAW_KEY).filter((k) => {
    const [ns, key] = k.split(".");
    return EN[ns]?.[key] !== undefined;
  });
  if (rawKeys.length) add("raw-i18n-key", "error", `Message keys shown instead of text: ${uniq(rawKeys).join(", ")}`);

  const placeholders = matches(facts.text, PLACEHOLDER);
  if (placeholders.length) add("unfilled-placeholder", "error", `Unfilled placeholders: ${uniq(placeholders).join(", ")}`);

  const junk = matches(facts.text, JUNK);
  if (junk.length) add("junk-value", "error", `Programming values shown to users: ${uniq(junk).join(", ")}`);
  if (matches(facts.text, NULL_WORD).length) add("null-text", "warning", `The word "null" is shown on the page`);

  const codes = matches(facts.text, ENUM_CODE);
  if (codes.length) {
    add("raw-enum-code", "warning", `Raw codes shown instead of labels: ${uniq(codes).join(", ")}`);
  }

  const untranslated =
    combo.locale === "th"
      ? facts.strings.filter((s) => EN_MESSAGES.has(s) && !TH_MESSAGES.has(s) && /[A-Za-z]{2}/.test(s))
      : facts.strings.filter((s) => TH_MESSAGES.has(s) && !EN_MESSAGES.has(s) && THAI.test(s));
  if (untranslated.length) {
    add(
      "untranslated-text",
      "warning",
      `${combo.locale === "th" ? "English" : "Thai"} dictionary text on a ${combo.locale.toUpperCase()} page: ${uniq(untranslated).map((s) => `"${s}"`).join(", ")}`,
    );
  }
  return out;
}

export type AxeViolation = {
  id: string;
  impact?: string | null;
  help: string;
  helpUrl: string;
  nodes: { html: string; target: unknown[] }[];
};

/** Elements listed per axe rule and page; the rest are summarised in one line. */
export const AXE_ELEMENTS_PER_RULE = 5;

export type ElementInfo = { signature: string; label: string };

/** The CSS selector axe gives for an element (the last one when it is inside a frame). */
export const axeSelector = (target: unknown[]): string => String(target[target.length - 1] ?? "");

/**
 * Runs in the browser. Self-contained on purpose. Describes elements in a way that
 * does not change between pages or languages (tag, role/type, first classes and
 * the page area), because axe's own selectors differ from page to page for the
 * same shared component, and labels differ by language.
 */
export function describeElements(selectors: string[]): Record<string, ElementInfo> {
  const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  const out: Record<string, ElementInfo> = {};
  for (const selector of selectors) {
    let el: Element | null = null;
    try {
      el = document.querySelector(selector);
    } catch {
      el = null;
    }
    if (!el) continue;
    const attrs = ["role", "type", "scope", "name"]
      .map((name) => {
        const value = el?.getAttribute(name);
        return value ? ` ${name}="${value}"` : "";
      })
      .join("");
    const classes = Array.from(el.classList);
    const cls = classes.length ? ` class="${classes.slice(0, 3).join(" ")}${classes.length > 3 ? " …" : ""}"` : "";
    const area = el.closest("[role='dialog'], header, nav, aside, main, footer");
    const where = area ? ` in ${area.getAttribute("role") === "dialog" ? "a dialog" : `<${area.tagName.toLowerCase()}>`}` : "";
    const label = clean(el.getAttribute("aria-label") || (el as HTMLElement).innerText || el.getAttribute("title"));
    out[selector] = {
      signature: `<${el.tagName.toLowerCase()}${attrs}${cls}>${where}`,
      label: label.length > 60 ? `${label.slice(0, 60)}…` : label,
    };
  }
  return out;
}

/** Fallback description from axe's HTML snippet when the element could not be looked up. */
export function elementSnippet(html: string): string {
  const flat = html.replace(/\s+/g, " ").trim();
  const open = flat.match(/^<[^>]*>/)?.[0] ?? flat.slice(0, 120);
  return open.length > 200 ? `${open.slice(0, 200)}…` : open;
}

/** One finding per offending element, so a shared component shows up once in the summary. */
export function axeFindings(violations: AxeViolation[], elements: Record<string, ElementInfo> = {}): Finding[] {
  const out: Finding[] = [];
  for (const v of violations) {
    const base = {
      rule: `axe:${v.id}`,
      severity: (v.impact === "critical" || v.impact === "serious" ? "error" : "warning") as Severity,
      message: `${v.help} (${v.impact ?? "unknown"} impact)`,
      helpUrl: v.helpUrl,
    };
    for (const node of v.nodes.slice(0, AXE_ELEMENTS_PER_RULE)) {
      const info = elements[axeSelector(node.target)];
      out.push({
        ...base,
        detail: info?.signature ?? elementSnippet(node.html),
        ...(info?.label ? { example: info.label } : {}),
      });
    }
    if (v.nodes.length > AXE_ELEMENTS_PER_RULE) {
      out.push({ ...base, detail: `More than ${AXE_ELEMENTS_PER_RULE} elements on the page; the rest are not listed.` });
    }
  }
  return out;
}

export type HttpProblem = { status: number; method: string; path: string };

export function eventFindings(consoleErrors: string[], pageErrors: string[], http: HttpProblem[]): Finding[] {
  const out: Finding[] = [];
  for (const message of uniq(pageErrors, 5)) out.push({ rule: "page-error", severity: "error", message });
  for (const message of uniq(consoleErrors, 5)) out.push({ rule: "console-error", severity: "error", message });
  const seen = new Set<string>();
  for (const p of http) {
    const key = `${p.status} ${p.method} ${p.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ rule: p.status >= 500 ? "http-5xx" : "http-4xx", severity: p.status >= 500 ? "error" : "warning", message: key });
  }
  return out;
}
