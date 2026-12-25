import type { LucideIcon } from "lucide-react";
import {
  Award,
  Banknote,
  CalendarCheck,
  FileMinus,
  FileSpreadsheet,
  FileUp,
  Files,
  FolderTree,
  NotebookText,
  Hourglass,
  Landmark,
  TrendingUp,
  FileInput,
  HandCoins,
  CalendarClock,
  Wallet,
  ReceiptText,
  ArrowLeftRight,
  Building2,
  BookOpen,
  Boxes,
  ClipboardCheck,
  ClipboardList,
  Coins,
  Ellipsis,
  Factory,
  FileText,
  LayoutGrid,
  MessageSquareText,
  Layers,
  PackageMinus,
  PackagePlus,
  PackageSearch,
  Scale,
  ScanBarcode,
  ScanLine,
  ScrollText,
  Ruler,
  Send,
  ShoppingCart,
  Store,
  Tags,
  Truck,
  UserCog,
  Users,
  Webhook,
  Warehouse,
} from "lucide-react";

import type { MessageKey } from "@/lib/i18n/translate";

/**
 * Sidebar sections. UI pack 2 (Owner's design canvas, approved 2026-12-11):
 * Dashboard on its own, then six folding groups — today's warehouse work,
 * products & stock, sales, purchasing, reports, settings. Seven in all.
 */
export type NavGroupKey = "overview" | "tasks" | "inventory" | "sales" | "purchasing" | "reports" | "settings";

export const NAV_GROUPS: { key: NavGroupKey; labelKey: MessageKey }[] = [
  { key: "overview", labelKey: "groups.overview" },
  { key: "tasks", labelKey: "groups.tasks" },
  { key: "inventory", labelKey: "groups.inventory" },
  { key: "sales", labelKey: "groups.sales" },
  { key: "purchasing", labelKey: "groups.purchasing" },
  { key: "reports", labelKey: "groups.reports" },
  { key: "settings", labelKey: "groups.settings" },
];

/** Order of the items inside each group (the canvas order); see `groupNavItems`. */
export const NAV_GROUP_ORDER: Record<NavGroupKey, string[]> = {
  overview: ["dashboard"],
  tasks: ["stock-in", "stock-out", "picking", "packing", "shipping"],
  inventory: ["products", "categories", "units", "brands", "stock", "warehouses", "transfers", "stock-adjustments", "inventory-ledger"],
  sales: ["counter", "counter-shifts", "customers", "chat-orders", "quotations", "sales", "invoices", "billing", "receipts", "adjustments", "ar-aging"],
  purchasing: ["suppliers", "purchase-orders", "supplier-bills", "payment-vouchers", "ap-aging"],
  reports: ["reports", "gross-profit", "owner-summary", "money", "bank", "accounting-reports", "journal", "month-end", "accounting-pack", "audit"],
  settings: ["company-profile", "accounting-setup", "users", "imports", "integrations"],
};

export interface NavItem {
  key: string;
  /** R2: translated label (see lib/i18n/dictionaries). */
  labelKey: MessageKey;
  href: string;
  icon: LucideIcon;
  /** Concept B sidebar section; presentation only (destinations unchanged). */
  group: NavGroupKey;
  /** hide unless the signed-in user is an admin (backend still enforces) */
  adminOnly?: boolean;
}

/**
 * Primary navigation. Destinations, order and role flags are unchanged since
 * R1; the array order is kept for the command palette. The sidebar, iPad rail
 * and phone More sheet render these items grouped by `group`.
 */
export const NAV_ITEMS: NavItem[] = [
  { key: "dashboard", labelKey: "nav.dashboard", href: "/dashboard", icon: LayoutGrid, group: "overview" },
  { key: "products", labelKey: "nav.products", href: "/products", icon: Boxes, group: "inventory" },
  { key: "categories", labelKey: "nav.categories", href: "/categories", icon: Tags, group: "inventory" },
  { key: "units", labelKey: "nav.units", href: "/units", icon: Ruler, group: "inventory" },
  { key: "brands", labelKey: "nav.brands", href: "/brands", icon: Award, group: "inventory" },
  { key: "stock", labelKey: "nav.stock", href: "/stock", icon: Layers, group: "inventory" },
  { key: "warehouses", labelKey: "nav.warehouses", href: "/warehouses", icon: Warehouse, group: "inventory" },
  { key: "inventory-ledger", labelKey: "nav.inventoryLedger", href: "/inventory/ledger", icon: BookOpen, group: "inventory" },
  { key: "stock-in", labelKey: "nav.stockIn", href: "/stock-in", icon: PackagePlus, group: "tasks" },
  { key: "stock-out", labelKey: "nav.stockOut", href: "/stock-out", icon: PackageMinus, group: "tasks" },
  { key: "stock-adjustments", labelKey: "nav.stockAdjustments", href: "/stock-adjustments", icon: ClipboardList, group: "inventory" },
  // The counter has a screen of its own, without the sidebar. A cashier sees only that one.
  { key: "counter", labelKey: "nav.counter", href: "/counter", icon: ScanBarcode, group: "sales", adminOnly: true },
  { key: "counter-shifts", labelKey: "nav.counterShifts", href: "/counter-shifts", icon: Coins, group: "sales", adminOnly: true },
  { key: "chat-orders", labelKey: "nav.chatOrders", href: "/chat-orders", icon: MessageSquareText, group: "sales", adminOnly: true },
  { key: "sales", labelKey: "nav.sales", href: "/sales", icon: ShoppingCart, group: "sales" },
  // F1b: finance is Admin-only (Owner, 26 Nov); the backend refuses every quotation call from other roles.
  { key: "quotations", labelKey: "nav.quotations", href: "/quotations", icon: FileText, group: "sales", adminOnly: true },
  { key: "invoices", labelKey: "nav.invoices", href: "/invoices", icon: ReceiptText, group: "sales", adminOnly: true },
  { key: "adjustments", labelKey: "nav.adjustments", href: "/adjustment-notes", icon: FileMinus, group: "sales", adminOnly: true },
  { key: "receipts", labelKey: "nav.receipts", href: "/payment-receipts", icon: Wallet, group: "sales", adminOnly: true },
  { key: "billing", labelKey: "nav.billing", href: "/billing-notes", icon: Files, group: "sales", adminOnly: true },
  { key: "picking", labelKey: "nav.picking", href: "/picking", icon: PackageSearch, group: "tasks" },
  { key: "packing", labelKey: "nav.packing", href: "/packing", icon: ClipboardCheck, group: "tasks" },
  { key: "shipping", labelKey: "nav.shipping", href: "/shipping", icon: Send, group: "tasks" },
  { key: "purchase-orders", labelKey: "nav.purchaseOrders", href: "/purchase-orders", icon: Truck, group: "purchasing" },
  // F4b: payables are Admin-only like the rest of finance.
  { key: "supplier-bills", labelKey: "nav.supplierBills", href: "/supplier-bills", icon: FileInput, group: "purchasing", adminOnly: true },
  { key: "payment-vouchers", labelKey: "nav.paymentVouchers", href: "/payment-vouchers", icon: HandCoins, group: "purchasing", adminOnly: true },
  { key: "transfers", labelKey: "nav.transfers", href: "/transfers", icon: ArrowLeftRight, group: "inventory" },
  { key: "customers", labelKey: "nav.customers", href: "/customers", icon: Users, group: "sales" },
  { key: "suppliers", labelKey: "nav.suppliers", href: "/suppliers", icon: Factory, group: "purchasing" },
  // F0b: finance is Admin-only for now (Owner, 26 Nov); the backend still lets every signed-in user read it.
  { key: "company-profile", labelKey: "nav.companyProfile", href: "/company-profile", icon: Building2, group: "settings", adminOnly: true },
  // GL0: chart of accounts and fiscal years (the backend is require_admin).
  { key: "accounting-setup", labelKey: "nav.accountingSetup", href: "/accounting-setup", icon: FolderTree, group: "settings", adminOnly: true },
  // Go-live G2: accounts, roles and password resets (the backend is require_admin).
  { key: "users", labelKey: "nav.users", href: "/users", icon: UserCog, group: "settings", adminOnly: true },
  // Excel import of products, customers, suppliers and opening stock (the backend is require_admin).
  { key: "imports", labelKey: "nav.imports", href: "/imports", icon: FileUp, group: "settings", adminOnly: true },
  // I0: webhooks and the outbound message log (the backend is require_admin).
  { key: "integrations", labelKey: "nav.integrations", href: "/integrations", icon: Webhook, group: "settings", adminOnly: true },
  { key: "reports", labelKey: "nav.reports", href: "/reports", icon: ClipboardCheck, group: "reports" },
  { key: "ar-aging", labelKey: "nav.arAging", href: "/ar-aging", icon: Hourglass, group: "sales", adminOnly: true },
  { key: "ap-aging", labelKey: "nav.apAging", href: "/ap-aging", icon: CalendarClock, group: "purchasing", adminOnly: true },
  { key: "gross-profit", labelKey: "nav.grossProfit", href: "/gross-profit", icon: TrendingUp, group: "reports", adminOnly: true },
  // Profit, money left, who owes us and whom we owe (read from the reports, all require_admin).
  { key: "owner-summary", labelKey: "nav.ownerSummary", href: "/owner-summary", icon: Store, group: "reports", adminOnly: true },
  // Money in and out in plain words, posted as a manual entry (the backend is require_admin).
  { key: "money", labelKey: "nav.money", href: "/money", icon: Banknote, group: "reports", adminOnly: true },
  // I6: bank statements matched with receipts, vouchers and entries (the backend is require_admin).
  { key: "bank", labelKey: "nav.bank", href: "/bank", icon: Landmark, group: "reports", adminOnly: true },
  // GL3: trial balance, profit and loss, balance sheet, account ledger, VAT and withholding tax (the backend is require_admin).
  { key: "accounting-reports", labelKey: "nav.accountingReports", href: "/accounting-reports", icon: Scale, group: "reports", adminOnly: true },
  // GL1: entries posted from documents (the backend is require_admin).
  { key: "journal", labelKey: "nav.journal", href: "/journal", icon: NotebookText, group: "reports", adminOnly: true },
  // The steps of closing a month (the backend is require_admin).
  { key: "month-end", labelKey: "nav.monthEnd", href: "/month-end", icon: CalendarCheck, group: "reports", adminOnly: true },
  // F5: one workbook per period for the accountant.
  { key: "accounting-pack", labelKey: "nav.accountingPack", href: "/accounting-pack", icon: FileSpreadsheet, group: "reports", adminOnly: true },
  { key: "audit", labelKey: "nav.audit", href: "/audit", icon: ScrollText, group: "reports", adminOnly: true },
];

/** Items the signed-in user may see (presentation only; the backend enforces access). */
export function visibleNavItems(admin: boolean): NavItem[] {
  return NAV_ITEMS.filter((n) => !n.adminOnly || admin);
}

/** The given items that belong to `group`, in the group's display order. */
export function groupNavItems(items: NavItem[], group: NavGroupKey): NavItem[] {
  const order = NAV_GROUP_ORDER[group];
  const rank = (n: NavItem) => {
    const i = order.indexOf(n.key);
    return i < 0 ? order.length : i;
  };
  return items.filter((n) => n.group === group).sort((a, b) => rank(a) - rank(b));
}

/** True when `pathname` is `href` or below it; the dashboard also owns "/". */
export function isNavActive(pathname: string, href: string): boolean {
  if (href === "/dashboard") return pathname === "/" || pathname === "/dashboard" || pathname.startsWith("/dashboard/");
  return pathname === href || pathname.startsWith(href + "/");
}

export interface BottomNavItem {
  key: "home" | "tasks" | "stock" | "orders" | "more";
  labelKey: MessageKey;
  icon: LucideIcon;
  /** destination; absent for "More", which opens the sheet */
  href?: string;
  /** path prefixes that mark this tab current */
  activeFor?: string[];
}

/**
 * Concept B phone bottom bar (frozen showroom): Home, Tasks, Stock, Orders,
 * More. Destinations reuse existing routes (decision D5): Tasks opens the
 * Stock In task (the showroom's task target), Orders opens Picking (the
 * showroom's order-fulfilment screen). No new hub pages.
 */
export const BOTTOM_NAV: BottomNavItem[] = [
  { key: "home", labelKey: "bottom.home", href: "/dashboard", icon: LayoutGrid, activeFor: ["/dashboard"] },
  { key: "tasks", labelKey: "bottom.tasks", href: "/stock-in", icon: ScanLine, activeFor: ["/stock-in", "/stock-out"] },
  { key: "stock", labelKey: "bottom.stock", href: "/stock", icon: Layers, activeFor: ["/stock", "/stock-adjustments", "/inventory"] },
  {
    key: "orders",
    labelKey: "bottom.orders",
    href: "/picking",
    icon: ShoppingCart,
    activeFor: ["/picking", "/packing", "/shipping", "/sales", "/purchase-orders"],
  },
  { key: "more", labelKey: "bottom.more", icon: Ellipsis },
];

export function isBottomNavActive(pathname: string, item: BottomNavItem): boolean {
  return (item.activeFor ?? []).some((prefix) => isNavActive(pathname, prefix));
}
