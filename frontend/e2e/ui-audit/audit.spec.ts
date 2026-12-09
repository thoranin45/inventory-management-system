/**
 * UI audit: opens every signed-in page in every viewport × theme × language and
 * records what a reviewer would otherwise have to spot by eye (see README.md).
 * It only navigates: no clicks, no form input, no writes.
 *
 * Report-only by default: findings go to ui-audit-report/ and the test passes.
 * With UI_AUDIT_STRICT=1 a page with error-level findings fails.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Request } from "@playwright/test";

import {
  AXE_ELEMENTS_PER_RULE,
  axeFindings,
  axeSelector,
  collectPageFacts,
  describeElements,
  eventFindings,
  findingsFromFacts,
  type Finding,
  type HttpProblem,
} from "./support/checks";
import { recordPage, screenshotFile } from "./support/report";
import { AXE_TAGS, BASE_URL, COMBOS, SETTINGS, selectRoutes } from "./support/settings";

const { routes } = selectRoutes();

/** The page counts as settled after this long without an open request. */
const QUIET_MS = 500;
/** A page still busy after this long is audited anyway and reported as `network-not-idle`. */
const BUSY_LIMIT_MS = 10_000;

async function waitForQuiet(inFlight: Set<Request>, quietMs: number, limitMs: number): Promise<boolean> {
  const deadline = Date.now() + limitMs;
  let quietSince = Date.now();
  while (Date.now() < deadline) {
    if (inFlight.size > 0) quietSince = Date.now();
    else if (Date.now() - quietSince >= quietMs) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return inFlight.size === 0;
}

const uniqueList = (items: string[], limit: number) => [...new Set(items)].slice(0, limit).join(", ") || "(none)";

for (const combo of COMBOS) {
  test.describe(combo.name, () => {
    test.use({ viewport: { width: combo.viewport.width, height: combo.viewport.height } });

    test.beforeEach(async ({ context }) => {
      await context.addCookies([{ name: "akk_lang", value: combo.locale, url: BASE_URL }]);
      // next-themes reads its choice from localStorage["theme"] before first paint.
      await context.addInitScript((theme) => window.localStorage.setItem("theme", theme), combo.theme);
    });

    for (const route of routes) {
      test(route, async ({ page }) => {
        const consoleErrors: string[] = [];
        const pageErrors: string[] = [];
        const http: HttpProblem[] = [];
        page.on("console", (msg) => {
          if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 300));
        });
        page.on("pageerror", (err) => pageErrors.push(err.message.slice(0, 300)));
        // Requests the page is waiting on. Next.js link prefetches (Next-Router-Prefetch
        // header) are background guesses about the next click, so they are left out.
        const inFlight = new Set<Request>();
        page.on("request", (req) => {
          if (req.headers()["next-router-prefetch"] === undefined) inFlight.add(req);
        });
        page.on("requestfinished", (req) => inFlight.delete(req));
        page.on("requestfailed", (req) => inFlight.delete(req));
        page.on("response", (res) => {
          if (res.status() >= 400 && res.url().startsWith(BASE_URL)) {
            http.push({ status: res.status(), method: res.request().method(), path: res.url().slice(BASE_URL.length) });
          }
        });

        const findings: Finding[] = [];
        const started = Date.now();
        let loaded = true;
        try {
          await page.goto(route, { waitUntil: "load", timeout: 30_000 });
          // Let client-side data requests finish. A page that is still busy after 10 s is
          // audited anyway, and the requests that kept it busy are reported.
          if (!(await waitForQuiet(inFlight, QUIET_MS, BUSY_LIMIT_MS))) {
            const busy = [...inFlight].map((r) => `${r.method()} ${r.url().replace(BASE_URL, "")}`);
            findings.push({
              rule: "network-not-idle",
              severity: "warning",
              message: `Requests still open ${BUSY_LIMIT_MS / 1000} s after the page loaded: ${uniqueList(busy, 5)}`,
            });
          }
          await page.locator("h1").first().waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
        } catch (error) {
          loaded = false;
          findings.push({ rule: "navigation-failed", severity: "error", message: String(error).split("\n")[0].slice(0, 300) });
        }
        const loadMs = Date.now() - started;

        if (loaded) {
          findings.push(...findingsFromFacts(await page.evaluate(collectPageFacts), combo));
          if (SETTINGS.axe) {
            const result = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
            const selectors = result.violations.flatMap((v) => v.nodes.slice(0, AXE_ELEMENTS_PER_RULE).map((n) => axeSelector(n.target)));
            const elements = await page.evaluate(describeElements, [...new Set(selectors)]);
            findings.push(...axeFindings(result.violations, elements));
          }
        }
        findings.push(...eventFindings(consoleErrors, pageErrors, http));

        const finalPath = new URL(page.url()).pathname;
        if (loaded && finalPath !== route) {
          findings.push({ rule: "redirected", severity: "warning", message: `Opened ${route} but ended on ${finalPath}` });
        }

        let screenshot: string | undefined;
        if (loaded && (SETTINGS.screenshots === "all" || (SETTINGS.screenshots === "findings" && findings.length > 0))) {
          const file = screenshotFile(combo.name, route);
          await page.screenshot({ path: file.absolute, fullPage: true });
          screenshot = file.relative;
        }

        recordPage(test.info().workerIndex, { route, combo: combo.name, finalPath, loadMs, findings, screenshot });
        if (findings.length) {
          await test.info().attach("findings.json", { body: JSON.stringify(findings, null, 2), contentType: "application/json" });
        }

        if (SETTINGS.strict) {
          const errors = findings.filter((f) => f.severity === "error").map((f) => `${f.rule}: ${f.message}`);
          expect(errors, `${route} (${combo.name})`).toEqual([]);
        }
      });
    }
  });
}
