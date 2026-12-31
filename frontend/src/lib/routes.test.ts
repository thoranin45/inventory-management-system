import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { BOTTOM_NAV, NAV_ITEMS, isBottomNavActive, isNavActive, menuOf, visibleNavItems } from "./nav";
import { REGISTERED_ROUTE_EXAMPLES, resolveRoute } from "./routes";

/** Every page under app/(app), with dynamic segments filled in. */
function appPages(): string[] {
  const root = resolve(process.cwd(), "src/app/(app)");
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, `${prefix}/${name.startsWith("[") ? "1" : name}`);
      else if (name === "page.tsx") out.push(prefix || "/");
    }
  };
  walk(root, "");
  return out.sort();
}

describe("route registry (breadcrumbs)", () => {
  it("covers every page in the authenticated app — a new page cannot be forgotten", () => {
    const pages = appPages();
    expect(pages.length).toBeGreaterThan(30);
    for (const path of pages) expect(resolveRoute(path), path).not.toBeNull();
  });

  it("every registered example resolves", () => {
    for (const path of REGISTERED_ROUTE_EXAMPLES) expect(resolveRoute(path), path).not.toBeNull();
  });

  it("each nav destination is its own page with the nav item's section", () => {
    for (const n of NAV_ITEMS) {
      const trail = resolveRoute(n.href)!;
      expect(trail.page.key, n.href).toBe(n.key);
      expect(trail.group).toBe(n.group);
      expect(trail.leaf).toBeUndefined();
    }
  });

  it("the list of settings is above the settings groups", () => {
    expect(resolveRoute("/settings")).toMatchObject({ group: null, page: { key: "settings", href: "/settings" } });
    expect(resolveRoute("/settings/unknown")).toBeNull();
  });

  it("nested routes add a leaf under their parent page", () => {
    expect(resolveRoute("/purchase-orders/42/receive")).toMatchObject({ page: { key: "purchase-orders" }, leaf: "routes.receive" });
    expect(resolveRoute("/transfers/9/receive")).toMatchObject({ page: { key: "transfers" }, leaf: "routes.receive" });
    expect(resolveRoute("/picking/12")).toMatchObject({ page: { key: "picking" }, group: "tasks", leaf: "routes.pick" });
    expect(resolveRoute("/stock-adjustments/new")).toMatchObject({ page: { key: "stock-adjustments" }, leaf: "routes.newRequest" });
    expect(resolveRoute("/reports/near-expiry")).toMatchObject({ page: { key: "reports" }, leaf: "routes.nearExpiry" });
  });

  it("a document's own page shows its own trail, and leaves the longer addresses alone", () => {
    for (const path of ["/transfers/9", "/stock-adjustments/9", "/journal/9", "/sales/9", "/supplier-bills/9"]) {
      expect(resolveRoute(path), path).toMatchObject({ ownTrail: true });
    }
    for (const path of ["/transfers/9/receive", "/stock-adjustments/new", "/transfers", "/journal"]) {
      expect(resolveRoute(path)?.ownTrail, path).toBeUndefined();
    }
  });

  it("tolerates a trailing slash and maps / to the dashboard; unknown paths give no trail", () => {
    expect(resolveRoute("/stock/")?.page.key).toBe("stock");
    expect(resolveRoute("/")?.page.key).toBe("dashboard");
    expect(resolveRoute("/reports/unknown-report")).toMatchObject({ page: { key: "reports" } });
    expect(resolveRoute("/reports/unknown-report")?.leaf).toBeUndefined();
    expect(resolveRoute("/login")).toBeNull();
    expect(resolveRoute("/purchase-orders/1/edit")).toBeNull();
  });
});

describe("navigation helpers", () => {
  it("role filtering hides exactly the admin-only items from warehouse users", () => {
    expect(visibleNavItems(true)).toHaveLength(NAV_ITEMS.length);
    const wh = visibleNavItems(false).map((n) => n.key);
    // one adjustments page for every role (the backend scopes the list to the requester)
    expect(wh).toContain("stock-adjustments");
    expect(wh).not.toContain("stock-adjustment-approvals");
    expect(wh).not.toContain("audit");
    expect(wh).not.toContain("company-profile");
    expect(wh).not.toContain("users");
    expect(wh).not.toContain("imports");
    expect(wh).not.toContain("quotations");
    expect(wh).not.toContain("invoices");
    expect(wh).not.toContain("adjustments");
    expect(wh).not.toContain("receipts");
    expect(wh).not.toContain("billing");
    expect(wh).not.toContain("ar-aging");
    expect(wh).not.toContain("gross-profit");
    expect(wh).not.toContain("accounting-pack");
    expect(wh).not.toContain("integrations");
    expect(wh).not.toContain("accounting-setup");
    expect(wh).not.toContain("journal");
    expect(wh).not.toContain("accounting-reports");
    expect(wh).not.toContain("owner-summary");
    expect(wh).not.toContain("money");
    expect(wh).not.toContain("month-end");
    expect(wh).not.toContain("bank");
    expect(wh).not.toContain("counter");
    expect(wh).not.toContain("counter-shifts");
    expect(wh).not.toContain("payment-notices");
    for (const key of ["categories", "units", "brands", "warehouses", "discount-limit", "bank-accounts"]) expect(wh).not.toContain(key);
    for (const key of ["employees", "pay-runs", "pay-forms", "pay-rates"]) expect(wh).not.toContain(key);
    // 37 admin-only pages (the separate approvals page is gone since UI pack 3; I0 added integrations, GL0 accounting setup, GL1 journal, GL3 accounting reports, then money in and out, the owner summary, month-end, I6 bank transactions, orders from a chat, the counter and its shifts, payment notices; the settings menu took in four lists and gained the discount limit and the bank accounts; employees, pay runs, their forms and rates)
    expect(wh).toHaveLength(NAV_ITEMS.length - 37);
  });

  it("lights only the page itself when it is under the address of another item", () => {
    const lit = (path: string) => NAV_ITEMS.filter((n) => isNavActive(path, n.href)).map((n) => n.key);
    expect(lit("/payroll/rates")).toEqual(["pay-rates"]);
    expect(lit("/payroll/4")).toEqual(["pay-runs"]);
  });

  it("knows which of the two menus a page is in", () => {
    for (const path of ["/settings", "/settings/bank-accounts", "/units", "/warehouses/3", "/audit"]) expect(menuOf(path), path).toBe("settings");
    for (const path of ["/", "/dashboard", "/bank", "/bank/import", "/counter-shifts", "/products", "/somewhere"]) expect(menuOf(path), path).toBe("main");
  });

  it("active matching is segment-aware", () => {
    expect(isNavActive("/stock", "/stock")).toBe(true);
    expect(isNavActive("/stock-in", "/stock")).toBe(false);
    expect(isNavActive("/", "/dashboard")).toBe(true);
    expect(isNavActive("/dashboards", "/dashboard")).toBe(false);
  });

  it("Concept B bottom bar: Home, Tasks, Stock, Orders, More on existing routes (D5)", () => {
    expect(BOTTOM_NAV.map((b) => [b.key, b.href])).toEqual([
      ["home", "/dashboard"],
      ["tasks", "/stock-in"],
      ["stock", "/stock"],
      ["orders", "/picking"],
      ["more", undefined],
    ]);
    // every destination is an existing page
    for (const b of BOTTOM_NAV) if (b.href) expect(resolveRoute(b.href), b.href).not.toBeNull();
  });

  it("bottom bar active state follows the task, stock and order flows", () => {
    const active = (path: string) => BOTTOM_NAV.filter((b) => isBottomNavActive(path, b)).map((b) => b.key);
    expect(active("/dashboard")).toEqual(["home"]);
    expect(active("/stock-out")).toEqual(["tasks"]);
    expect(active("/stock-in")).toEqual(["tasks"]);
    expect(active("/stock-adjustments")).toEqual(["stock"]);
    expect(active("/stock-adjustments/new")).toEqual(["stock"]);
    expect(active("/inventory/ledger")).toEqual(["stock"]);
    expect(active("/packing/3")).toEqual(["orders"]);
    expect(active("/purchase-orders/1/receive")).toEqual(["orders"]);
    expect(active("/customers")).toEqual([]);
  });
});
