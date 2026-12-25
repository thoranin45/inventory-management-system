import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DICTIONARIES, translate, type MessageKey } from "@/lib/i18n/translate";
import { NAV_GROUPS, NAV_GROUP_ORDER, NAV_ITEMS, groupNavItems } from "@/lib/nav";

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
  it("keeps every destination (grouping is presentation only); requests and approvals are one page since UI pack 3", () => {
    expect(NAV_ITEMS.map((n) => n.href)).toEqual([
      "/dashboard", "/products", "/categories", "/units", "/brands", "/stock", "/warehouses", "/inventory/ledger", "/stock-in", "/stock-out",
      "/stock-adjustments", "/counter", "/counter-shifts", "/chat-orders", "/sales", "/quotations", "/invoices", "/adjustment-notes", "/payment-receipts", "/billing-notes", "/picking", "/packing", "/shipping",
      "/purchase-orders", "/supplier-bills", "/payment-vouchers", "/transfers", "/customers", "/suppliers", "/company-profile", "/accounting-setup", "/users", "/imports", "/integrations", "/reports", "/ar-aging", "/ap-aging", "/gross-profit", "/owner-summary", "/money", "/bank", "/accounting-reports", "/journal", "/month-end", "/accounting-pack", "/audit",
    ]);
    expect(NAV_ITEMS.filter((n) => n.adminOnly).map((n) => n.key)).toEqual([
      "counter", "counter-shifts", "chat-orders", "quotations", "invoices", "adjustments", "receipts", "billing", "supplier-bills", "payment-vouchers", "company-profile", "accounting-setup", "users", "imports", "integrations", "ar-aging", "ap-aging", "gross-profit", "owner-summary", "money", "bank", "accounting-reports", "journal", "month-end", "accounting-pack", "audit",
    ]);
  });

  it("assigns every item to one of the seven canvas sections, listed once in its group's order", () => {
    const groups = new Set(NAV_GROUPS.map((g) => g.key));
    expect(NAV_GROUPS.map((g) => en(g.labelKey))).toEqual([
      "Overview", "Warehouse tasks", "Products & stock", "Sales", "Purchasing", "Reports", "Settings",
    ]);
    for (const n of NAV_ITEMS) expect(groups.has(n.group), n.key).toBe(true);
    // the order lists hold exactly each group's items, each once
    for (const g of NAV_GROUPS) {
      expect([...NAV_GROUP_ORDER[g.key]].sort(), g.key).toEqual(NAV_ITEMS.filter((n) => n.group === g.key).map((n) => n.key).sort());
    }
    expect(groupNavItems(NAV_ITEMS, "sales").map((n) => n.key)).toEqual([
      "counter", "counter-shifts", "customers", "chat-orders", "quotations", "sales", "invoices", "billing", "receipts", "adjustments", "ar-aging",
    ]);
  });
});

/** The folding group headed by `name`, and its heading button. */
function group(name: string) {
  const g = screen.getByRole("group", { name });
  return { g, head: within(g).getByRole("button", { name }) };
}

describe("SidebarNav — Dashboard and six folding groups (UI pack 2)", () => {
  it("admin: Dashboard first, then six labelled groups in order, every item once in its own group", () => {
    render(<SidebarNav />);
    const nav = screen.getByRole("navigation");
    expect(within(nav).getAllByRole("link")[0]).toHaveAccessibleName("Dashboard");
    const groups = screen.getAllByRole("group");
    expect(groups.map((g) => g.getAttribute("aria-labelledby") && document.getElementById(g.getAttribute("aria-labelledby")!)?.textContent))
      .toEqual(NAV_GROUPS.filter((g) => g.key !== "overview").map((g) => en(g.labelKey)));
    for (const n of NAV_ITEMS.filter((x) => x.group !== "overview")) {
      const { g } = group(en(NAV_GROUPS.find((x) => x.key === n.group)!.labelKey));
      expect(within(g).getByRole("link", { name: en(n.labelKey) })).toHaveAttribute("href", n.href);
    }
  });

  it("opens the current page's group and today's tasks; the others start folded and are inert", () => {
    pathname = "/invoices/7";
    render(<SidebarNav />);
    expect(group("Sales").head).toHaveAttribute("aria-expanded", "true");
    expect(group("Warehouse tasks").head).toHaveAttribute("aria-expanded", "true");
    const stock = group("Products & stock");
    expect(stock.head).toHaveAttribute("aria-expanded", "false");
    const list = document.getElementById(stock.head.getAttribute("aria-controls")!)!;
    expect(list).toHaveAttribute("inert");
    expect(list).not.toHaveAttribute("data-open");
    expect(within(group("Sales").g).getByRole("link", { name: "Invoices" })).toHaveAttribute("aria-current", "page");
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
  });

  it("warehouse: Approvals, Audit and the Settings group are not rendered; Reports stays", () => {
    session.user.role = "warehouse";
    render(<SidebarNav />);
    expect(screen.queryByRole("link", { name: "Approvals" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Audit" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Settings" })).toBeNull();
    // the section stays because Reports is visible to warehouse staff
    expect(within(group("Reports").g).getByRole("link", { name: "Reports" })).toBeInTheDocument();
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
    await userEvent.click(within(panel).getByRole("link", { name: "Reports" }));
    expect(onNavigate).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
