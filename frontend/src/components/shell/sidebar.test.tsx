import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DICTIONARIES, translate, type MessageKey } from "@/lib/i18n/translate";
import { NAV_GROUPS, NAV_ITEMS, SETTINGS_GROUPS, groupNavItems, isSettingsGroup } from "@/lib/nav";

/** English label (components render English outside a LanguageProvider). */
const en = (key: MessageKey) => translate(DICTIONARIES.en, key);

const session = { user: { id: 1, username: "wc_admin", role: "admin", is_active: true } };
let pathname = "/dashboard";

vi.mock("next/navigation", () => ({ usePathname: () => pathname }));
vi.mock("@/components/session-provider", () => ({ useSession: () => session }));
vi.mock("./sidebar-search", () => ({ SidebarSearch: () => null }));

import { SidebarNav } from "./sidebar";

beforeEach(() => {
  pathname = "/dashboard";
  session.user.role = "admin";
});

describe("Concept B navigation model", () => {
  it("keeps every destination (grouping is presentation only), with two settings that were buttons inside another page", () => {
    expect(NAV_ITEMS.map((n) => n.href)).toEqual([
      "/dashboard", "/products", "/categories", "/units", "/brands", "/stock", "/warehouses", "/inventory/ledger", "/stock-in", "/stock-out",
      "/stock-adjustments", "/counter", "/counter-shifts", "/chat-orders", "/sales", "/quotations", "/invoices", "/adjustment-notes", "/payment-notices", "/payment-receipts", "/billing-notes", "/picking", "/packing", "/shipping",
      "/purchase-orders", "/supplier-bills", "/payment-vouchers", "/transfers", "/customers", "/suppliers", "/company-profile", "/accounting-setup", "/settings/discount-limit", "/settings/bank-accounts", "/users", "/imports", "/integrations", "/reports", "/ar-aging", "/ap-aging", "/gross-profit", "/owner-summary", "/money", "/bank", "/accounting-reports", "/journal", "/month-end", "/accounting-pack", "/employees", "/payroll", "/payroll/filings", "/payroll/rates", "/audit",
    ]);
    expect(NAV_ITEMS.filter((n) => n.adminOnly).map((n) => n.key)).toEqual([
      "categories", "units", "brands", "warehouses", "counter", "counter-shifts", "chat-orders", "quotations", "invoices", "adjustments", "payment-notices", "receipts", "billing", "supplier-bills", "payment-vouchers", "company-profile", "accounting-setup", "discount-limit", "bank-accounts", "users", "imports", "integrations", "ar-aging", "ap-aging", "gross-profit", "owner-summary", "money", "bank", "accounting-reports", "journal", "month-end", "accounting-pack", "employees", "pay-runs", "pay-forms", "pay-rates", "audit",
    ]);
  });

  it("assigns every item to one section of one of the two menus, listed once in its order", () => {
    expect(NAV_GROUPS.map((g) => en(g.labelKey))).toEqual([
      "Overview", "Sales", "Money in", "Purchasing", "Warehouse tasks", "Products & stock", "Accounting & bank", "People & pay", "Reports",
    ]);
    expect(SETTINGS_GROUPS.map((g) => en(g.labelKey))).toEqual([
      "Business and people", "Products and warehouses", "Counter", "Money and accounting", "System",
    ]);
    const all = [...NAV_GROUPS, ...SETTINGS_GROUPS];
    expect(all.flatMap((g) => groupNavItems(NAV_ITEMS, g).map((n) => n.key)).sort()).toEqual(NAV_ITEMS.map((n) => n.key).sort());
    // nothing in a section's list is misspelt or belongs to another section
    for (const g of all) expect(groupNavItems(NAV_ITEMS, g).map((n) => n.key), g.key).toEqual(g.items);
    // short groups: six pages at most
    for (const g of all) expect(g.items.length, g.key).toBeLessThanOrEqual(6);
  });

  it("everything in the settings menu is for admins", () => {
    for (const n of NAV_ITEMS.filter((x) => isSettingsGroup(x.group))) expect(n.adminOnly, n.key).toBe(true);
  });
});

/** The folding group headed by `name`, and its heading button. */
function group(name: string) {
  const g = screen.getByRole("group", { name });
  return { g, head: within(g).getByRole("button", { name }) };
}

describe("SidebarNav — Dashboard and eight folding groups", () => {
  it("admin: Dashboard first, then eight labelled groups in order, every item once in its own group, Settings last", () => {
    render(<SidebarNav />);
    const nav = screen.getByRole("navigation");
    expect(within(nav).getAllByRole("link")[0]).toHaveAccessibleName("Dashboard");
    const groups = screen.getAllByRole("group");
    expect(groups.map((g) => g.getAttribute("aria-labelledby") && document.getElementById(g.getAttribute("aria-labelledby")!)?.textContent))
      .toEqual(NAV_GROUPS.filter((g) => g.key !== "overview").map((g) => en(g.labelKey)));
    expect(within(nav).getAllByRole("link").at(-1)).toHaveAttribute("href", "/settings");
    for (const n of NAV_ITEMS.filter((x) => x.group !== "overview" && !isSettingsGroup(x.group))) {
      const { g } = group(en(NAV_GROUPS.find((x) => x.key === n.group)!.labelKey));
      expect(within(g).getByRole("link", { name: en(n.labelKey) })).toHaveAttribute("href", n.href);
    }
  });

  it("opens the current page's group only; the others are folded and inert", () => {
    pathname = "/invoices/7";
    render(<SidebarNav />);
    const open = screen.getAllByRole("group").filter((g) => within(g).getByRole("button").getAttribute("aria-expanded") === "true");
    expect(open).toEqual([group("Money in").g]);
    const stock = group("Products & stock");
    const list = document.getElementById(stock.head.getAttribute("aria-controls")!)!;
    expect(list).toHaveAttribute("inert");
    expect(list).not.toHaveAttribute("data-open");
    expect(within(group("Money in").g).getByRole("link", { name: "Invoices" })).toHaveAttribute("aria-current", "page");
  });

  it("starts with today's tasks open on the dashboard, which is in no group", () => {
    render(<SidebarNav />);
    expect(group("Warehouse tasks").head).toHaveAttribute("aria-expanded", "true");
    expect(group("Sales").head).toHaveAttribute("aria-expanded", "false");
  });

  it("opening a group folds the one that was open", async () => {
    pathname = "/sales";
    render(<SidebarNav />);
    await userEvent.click(group("Purchasing").head);
    expect(group("Purchasing").head).toHaveAttribute("aria-expanded", "true");
    expect(group("Sales").head).toHaveAttribute("aria-expanded", "false");
  });

  it("a heading folds and unfolds its group", async () => {
    render(<SidebarNav />);
    const { head } = group("Purchasing");
    const list = () => document.getElementById(head.getAttribute("aria-controls")!)!;
    await userEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "true");
    expect(list()).toHaveAttribute("data-open");
    expect(list()).not.toHaveAttribute("inert");
    await userEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(list()).toHaveAttribute("inert");
  });

  it("moving to a page in a folded group opens that group", () => {
    const { rerender } = render(<SidebarNav />);
    expect(group("Reports").head).toHaveAttribute("aria-expanded", "false");
    pathname = "/gross-profit";
    rerender(<SidebarNav />);
    expect(group("Reports").head).toHaveAttribute("aria-expanded", "true");
    expect(group("Warehouse tasks").head).toHaveAttribute("aria-expanded", "false");
  });

  it("warehouse: money, accounting and Settings are not rendered; Reports stays", () => {
    session.user.role = "warehouse";
    render(<SidebarNav />);
    expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Money in" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Accounting & bank" })).toBeNull();
    // the section stays because the reports are visible to warehouse staff
    expect(within(group("Reports").g).getByRole("link", { name: "All reports" })).toBeInTheDocument();
    expect(screen.getAllByRole("group")).toHaveLength(5);
  });

  it("marks the current page with aria-current", () => {
    pathname = "/stock-adjustments/new";
    render(<SidebarNav />);
    expect(screen.getByRole("link", { name: "Stock Adjustments" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Dashboard" })).not.toHaveAttribute("aria-current");
  });

  it("gives each rendered copy of the sidebar its own heading ids", () => {
    render(
      <>
        <SidebarNav />
        <SidebarNav />
      </>,
    );
    const ids = screen.getAllByRole("group").map((g) => g.getAttribute("aria-labelledby"));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("SidebarNav — the settings menu", () => {
  const back = () => screen.queryByRole("button", { name: "Back to the main menu" });

  it("takes the place of the main menu on a settings page: every setting once, under its heading", () => {
    pathname = "/units";
    render(<SidebarNav />);
    expect(back()).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Dashboard" })).toBeNull();
    expect(screen.getAllByRole("group")).toHaveLength(SETTINGS_GROUPS.length);
    for (const g of SETTINGS_GROUPS) {
      const links = within(screen.getByRole("group", { name: en(g.labelKey) })).getAllByRole("link");
      expect(links.map((a) => a.getAttribute("href"))).toEqual(groupNavItems(NAV_ITEMS, g).map((n) => n.href));
    }
    expect(screen.getByRole("link", { name: "Units" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Settings" })).not.toHaveAttribute("aria-current");
  });

  it("opens from Settings and goes back by hand, without leaving the page, and the focus follows", async () => {
    pathname = "/settings";
    render(<SidebarNav />);
    await userEvent.click(back()!);
    expect(back()).toBeNull();
    expect(screen.getByRole("link", { name: "Dashboard" })).toBeInTheDocument();
    const settings = screen.getByRole("link", { name: "Settings" });
    expect(settings).toHaveFocus();
    settings.addEventListener("click", (e) => e.preventDefault()); // jsdom can't navigate
    await userEvent.click(settings);
    expect(back()).toHaveFocus();
  });

  it("follows the page: into settings and out again; only a menu that takes the other's place slides", () => {
    const { rerender, container } = render(<SidebarNav />);
    const shown = () => container.querySelector(".wc-nav-menu")!;
    expect(shown()).not.toHaveAttribute("data-moved");
    pathname = "/audit";
    rerender(<SidebarNav />);
    expect(back()).toBeInTheDocument();
    expect(shown()).toHaveAttribute("data-moved");
    expect(document.body).toHaveFocus(); // nobody pressed a menu: the focus is left alone
    pathname = "/products";
    rerender(<SidebarNav />);
    expect(back()).toBeNull();
    expect(group("Products & stock").head).toHaveAttribute("aria-expanded", "true");
  });

  it("narrow: icons with tooltips, and the way back", () => {
    pathname = "/users";
    render(<SidebarNav collapsed />);
    expect(back()).toHaveAttribute("title", "Back to the main menu");
    expect(screen.getByRole("link", { name: "Users" })).toHaveAttribute("title", "Users");
  });

  it("warehouse: a settings page opened by its address leaves the main menu in place", () => {
    session.user.role = "warehouse";
    pathname = "/units";
    render(<SidebarNav />);
    expect(back()).toBeNull();
    expect(screen.getByRole("link", { name: "Dashboard" })).toBeInTheDocument();
  });
});

describe("SidebarNav — narrow (collapsed) desktop menu", () => {
  it("keeps one menu: icons with tooltips, every group folded, labels kept for screen readers", () => {
    pathname = "/stock";
    render(<SidebarNav collapsed />);
    expect(screen.getByRole("navigation")).toHaveAttribute("data-collapsed");
    const { head } = group("Products & stock");
    expect(head).toHaveAttribute("title", "Products & stock");
    expect(head).toHaveAttribute("aria-expanded", "false");
    // the group holding the current page is marked on its icon
    expect(head).toHaveAttribute("data-current");
    for (const g of screen.getAllByRole("group")) {
      const list = document.getElementById(`${g.getAttribute("aria-labelledby")}-items`)!;
      expect(list).toHaveAttribute("inert");
    }
  });

  it("a group icon opens its pages in a panel beside it; Esc closes it and returns focus", async () => {
    pathname = "/stock";
    render(<SidebarNav collapsed />);
    const { head } = group("Products & stock");
    await userEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "true");
    const panel = await screen.findByRole("dialog", { name: "Products & stock" });
    expect(within(panel).getByRole("link", { name: "Stock" })).toHaveAttribute("aria-current", "page");
    expect(within(panel).getByRole("link", { name: "Transfers" })).toHaveAttribute("href", "/transfers");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(head).toHaveFocus();
  });

  it("clicking the open group's icon again closes its panel; another icon switches panels", async () => {
    render(<SidebarNav collapsed />);
    const sales = group("Sales").head;
    await userEvent.click(sales);
    expect(await screen.findByRole("dialog", { name: "Sales" })).toBeInTheDocument();
    await userEvent.click(sales);
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(sales);
    await userEvent.click(group("Purchasing").head);
    expect(screen.queryByRole("dialog", { name: "Sales" })).toBeNull();
    expect(await screen.findByRole("dialog", { name: "Purchasing" })).toBeInTheDocument();
  });

  it("choosing a page in the panel closes it", async () => {
    const onNavigate = vi.fn();
    render(<SidebarNav collapsed onNavigate={onNavigate} />);
    await userEvent.click(group("Reports").head);
    const panel = await screen.findByRole("dialog", { name: "Reports" });
    await userEvent.click(within(panel).getByRole("link", { name: "All reports" }));
    expect(onNavigate).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
