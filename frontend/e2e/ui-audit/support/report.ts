/**
 * Collects one record per audited page (one JSON line per worker, so parallel
 * workers never write the same file) and turns them into findings.json and a
 * readable summary.md at the end of the run.
 */
import fs from "node:fs";
import path from "node:path";

import type { Finding, Severity } from "./checks";

export const REPORT_DIR = path.resolve(__dirname, "../../../ui-audit-report");
const META_FILE = path.join(REPORT_DIR, "run.json");

export type PageRecord = {
  route: string;
  combo: string;
  finalPath: string;
  loadMs: number;
  findings: Finding[];
  screenshot?: string;
};

export type RunMeta = {
  startedAt: string;
  baseURL: string;
  profile: string;
  role: string;
  combos: string[];
  routes: string[];
  dynamicSkipped: string[];
  axe: boolean;
  strict: boolean;
  screenshots: string;
};

export function resetReport(meta: RunMeta): void {
  fs.rmSync(REPORT_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(REPORT_DIR, "screenshots"), { recursive: true });
  fs.writeFileSync(META_FILE, JSON.stringify(meta, null, 2));
}

export function screenshotFile(combo: string, route: string): { absolute: string; relative: string } {
  const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "root";
  const relative = `screenshots/${slug(combo)}__${slug(route)}.png`;
  return { absolute: path.join(REPORT_DIR, relative), relative };
}

export function recordPage(workerIndex: number, record: PageRecord): void {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  fs.appendFileSync(path.join(REPORT_DIR, `pages-${workerIndex}.jsonl`), `${JSON.stringify(record)}\n`);
}

function readRecords(): PageRecord[] {
  if (!fs.existsSync(REPORT_DIR)) return [];
  return fs
    .readdirSync(REPORT_DIR)
    .filter((f) => /^pages-\d+\.jsonl$/.test(f))
    .flatMap((f) => fs.readFileSync(path.join(REPORT_DIR, f), "utf8").split("\n").filter(Boolean))
    .map((line) => JSON.parse(line) as PageRecord)
    .sort((a, b) => a.route.localeCompare(b.route) || a.combo.localeCompare(b.combo));
}

const md = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const inline = (s: string) => s.replace(/`/g, "'").replace(/\n/g, " ");

export type SummaryTotals = { pages: number; errors: number; warnings: number; file: string };

/** Writes findings.json and summary.md; returns the number of distinct problems for the console. */
export function writeSummary(): SummaryTotals {
  const meta = fs.existsSync(META_FILE) ? (JSON.parse(fs.readFileSync(META_FILE, "utf8")) as RunMeta) : null;
  const records = readRecords();
  const flat = records.flatMap((r) => r.findings.map((f) => ({ ...f, route: r.route, combo: r.combo, screenshot: r.screenshot })));
  fs.writeFileSync(path.join(REPORT_DIR, "findings.json"), JSON.stringify({ meta, pages: records }, null, 2));

  const pagesWith = (sev: Severity) => new Set(flat.filter((f) => f.severity === sev).map((f) => `${f.route} ${f.combo}`)).size;

  // The same problem (rule + message + element) is reported once, with every page and
  // combination where it was seen: app-shell issues then show up as one item, not one per page.
  type Group = {
    rule: string;
    severity: Severity;
    message: string;
    detail?: string;
    example?: string;
    helpUrl?: string;
    routes: Set<string>;
    combos: Set<string>;
    screenshot?: string;
  };
  const groups = new Map<string, Group>();
  for (const f of flat) {
    // A finding with its own key is identified per page; the others by what they say.
    const key = f.key ? `${f.rule}\u0000${f.route}\u0000${f.key}` : `${f.rule}\u0000${f.message}\u0000${f.detail ?? ""}`;
    const g = groups.get(key) ?? {
      rule: f.rule,
      severity: f.severity,
      message: f.message,
      detail: f.detail,
      example: f.example,
      helpUrl: f.helpUrl,
      routes: new Set<string>(),
      combos: new Set<string>(),
      screenshot: f.screenshot,
    };
    g.routes.add(f.route);
    g.combos.add(f.combo);
    groups.set(key, g);
  }
  const ordered = [...groups.values()].sort(
    (a, b) =>
      (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1) ||
      b.routes.size - a.routes.size ||
      a.rule.localeCompare(b.rule),
  );

  const byRule = new Map<string, { severity: Severity; items: number; views: Set<string>; routes: Set<string> }>();
  for (const g of ordered) {
    const r = byRule.get(g.rule) ?? { severity: g.severity, items: 0, views: new Set<string>(), routes: new Set<string>() };
    r.items += 1;
    if (g.severity === "error") r.severity = "error";
    byRule.set(g.rule, r);
  }
  for (const f of flat) {
    const r = byRule.get(f.rule);
    r?.views.add(`${f.route} ${f.combo}`);
    r?.routes.add(f.route);
  }

  const distinct = (sev: Severity) => ordered.filter((g) => g.severity === sev).length;
  const totalCombos = meta?.combos.length ?? 0;
  const lines: string[] = [];
  lines.push("# UI audit report", "");
  if (meta) {
    lines.push(
      `- Started: ${meta.startedAt} · Base URL: ${meta.baseURL} · Signed in as: ${meta.role}`,
      `- Profile: ${meta.profile} (${meta.combos.length} combinations: ${meta.combos.join("; ")})`,
      `- Routes: ${meta.routes.length} · axe-core: ${meta.axe ? "on" : "off"} · strict: ${meta.strict ? "on" : "off"} · screenshots: ${meta.screenshots}`,
    );
    if (meta.dynamicSkipped.length) {
      lines.push(`- Not visited (need an id; add them with UI_AUDIT_EXTRA_ROUTES): ${meta.dynamicSkipped.join(", ")}`);
    }
  }
  lines.push(
    `- Pages audited: ${records.length}${meta ? ` of ${meta.routes.length * totalCombos}` : ""}`,
    `- Distinct problems: ${distinct("error")} errors, ${distinct("warning")} warnings · Page views with an error: ${pagesWith("error")}, with a warning: ${pagesWith("warning")}`,
    "",
    "## By rule",
    "",
    "| Rule | Level | Distinct problems | Page views | Routes |",
    "| --- | --- | ---: | ---: | ---: |",
    ...[...byRule.entries()]
      .sort((a, b) => (a[1].severity === b[1].severity ? b[1].views.size - a[1].views.size : a[1].severity === "error" ? -1 : 1))
      .map(([rule, r]) => `| ${md(rule)} | ${r.severity} | ${r.items} | ${r.views.size} | ${r.routes.size} |`),
    "",
    "## Findings",
    "",
    "Each item is one problem, with the pages and the viewport · theme · language combinations where it was seen.",
    "",
  );
  if (!ordered.length) lines.push("No findings.");
  const totalRoutes = meta?.routes.length ?? 0;
  for (const g of ordered) {
    const routes = [...g.routes].sort();
    const pages =
      routes.length === totalRoutes && totalRoutes > 1
        ? `every audited page (${routes.length})`
        : routes.length > 8
          ? `${routes.length} pages: ${routes.slice(0, 8).join(", ")}, …`
          : routes.join(", ");
    const combos = g.combos.size === totalCombos && totalCombos > 1 ? "all combinations" : [...g.combos].sort().join("; ");
    const links = [g.helpUrl ? `[rule](${g.helpUrl})` : "", g.screenshot ? `[screenshot](${g.screenshot})` : ""].filter(Boolean).join(" · ");
    lines.push(`- **${g.severity.toUpperCase()}** \`${g.rule}\` ${inline(g.message)}`);
    if (g.detail) {
      // axe details describe an element (code); the other rules' details are plain notes.
      const example = g.example ? ` (e.g. "${inline(g.example)}")` : "";
      lines.push(g.rule.startsWith("axe:") && g.detail.startsWith("<") ? `  - Element: \`${inline(g.detail)}\`${example}` : `  - Note: ${inline(g.detail)}`);
    }
    lines.push(`  - Pages: ${pages}`, `  - Seen in: ${combos}${links ? ` · ${links}` : ""}`);
  }
  const slowest = [...records].sort((a, b) => b.loadMs - a.loadMs).slice(0, 5);
  if (slowest.length) {
    lines.push(
      "",
      "## Slowest pages to settle",
      "",
      "Time from opening the page until no request was open for 0.5 s and the title showed. The first visit to a page after a server restart is slower.",
      "",
      ...slowest.map((r) => `- ${r.route} (${r.combo}): ${(r.loadMs / 1000).toFixed(1)} s`),
    );
  }
  const file = path.join(REPORT_DIR, "summary.md");
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  return { pages: records.length, errors: distinct("error"), warnings: distinct("warning"), file };
}
