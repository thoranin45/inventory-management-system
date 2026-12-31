import type { LucideIcon } from "lucide-react";
import {
  Award,
  BadgePercent,
  Banknote,
  CalendarCheck,
  FileMinus,
  FileSpreadsheet,
  Files,
  FolderTree,
  NotebookText,
  Hourglass,
  IdCard,
  Landmark,
  TrendingUp,
  FileCheck2,
  FileInput,
  HandCoins,
  CalendarClock,
  WalletCards,
  Wallet,
  ReceiptText,
  ArrowLeftRight,
  Building2,
  BookOpen,
  Boxes,
  ClipboardCheck,
  ClipboardList,
  Coins,
  CreditCard,
  Ellipsis,
  Factory,
  FileText,
  FileUp,
  LayoutGrid,
  MessageSquareText,
  Layers,
  PackageMinus,
  PackagePlus,
  PackageSearch,
  Percent,
  Scale,
  ScanBarcode,
  ScanLine,
  ScrollText,
  Stamp,
  Ruler,
  Send,
  ShoppingCart,
  SlidersHorizontal,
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
 * Two menus (the Owner's draft, approved 2026-12-25): the main one, for the
 * work of the day, and the settings one, for what is set once and changed when
 * needed. The sidebar shows one at a time and swaps them. Within the main menu
 * the money that comes in has a group of its own, apart from selling.
 */
export type MainGroupKey = "overview" | "sales" | "receivables" | "purchasing" | "tasks" | "inventory" | "accounting" | "people" | "reports";
export type SettingsGroupKey = "business" | "catalog" | "selling" | "finance" | "system";
export type NavGroupKey = MainGroupKey | SettingsGroupKey;

export interface NavGroup<K extends NavGroupKey = NavGroupKey> {
  key: K;
  labelKey: MessageKey;
  /** the items' keys, in the order they are shown */
  items: string[];
}

export const NAV_GROUPS: NavGroup<MainGroupKey>[] = [
  { key: "overview", labelKey: "groups.overview", items: ["dashboard"] },
  { key: "sales", labelKey: "groups.sales", items: ["counter", "counter-shifts", "chat-orders", "quotations", "sales", "customers"] },
  { key: "receivables", labelKey: "groups.receivables", items: ["invoices", "billing", "payment-notices", "receipts", "adjustments", "ar-aging"] },
  { key: "purchasing", labelKey: "groups.purchasing", items: ["purchase-orders", "supplier-bills", "payment-vouchers", "suppliers", "ap-aging"] },
  { key: "tasks", labelKey: "groups.tasks", items: ["stock-in", "stock-out", "picking", "packing", "shipping"] },
  { key: "inventory", labelKey: "groups.inventory", items: ["products", "stock", "transfers", "stock-adjustments", "inventory-ledger"] },
  { key: "accounting", labelKey: "groups.accounting", items: ["money", "bank", "journal", "accounting-reports", "month-end", "accounting-pack"] },
  { key: "people", labelKey: "groups.people", items: ["employees", "pay-runs", "pay-forms", "pay-rates"] },
  { key: "reports", labelKey: "groups.reports", items: ["owner-summary", "gross-profit", "reports"] },
];

export const SETTINGS_GROUPS: NavGroup<SettingsGroupKey>[] = [
  { key: "business", labelKey: "groups.business", items: ["company-profile", "users"] },
  { key: "catalog", labelKey: "groups.catalog", items: ["categories", "units", "brands", "warehouses"] },
  { key: "selling", labelKey: "groups.selling", items: ["discount-limit"] },
  { key: "finance", labelKey: "groups.finance", items: ["bank-accounts", "accounting-setup"] },
  { key: "system", labelKey: "groups.system", items: ["imports", "integrations", "audit"] },
];

export interface NavItem {
  key: string;
  /** R2: translated label (see lib/i18n/dictionaries). */
  labelKey: MessageKey;
  href: string;
  icon: LucideIcon;
  /** the section it is shown in; presentation only */
  group: NavGroupKey;
  /** hide unless the signed-in user is an admin (backend still enforces) */
  adminOnly?: boolean;
}

/** The page that lists every setting; the settings menu opens with it. */
export const SETTINGS_HOME: Omit<NavItem, "group"> = {
  key: "settings",
  labelKey: "nav.settings",
  href: "/settings",
  icon: SlidersHorizontal,
  adminOnly: true,
};

/**
 * Every page of both menus. The array order is the command palette's; the
 * sidebar, iPad rail and phone More sheet show the items by group.
 */
export const NAV_ITEMS: NavItem[] = [
  { key: "dashboard", labelKey: "nav.dashboard", href: "/dashboard", icon: LayoutGrid, group: "overview" },
  { key: "products", labelKey: "nav.products", href: "/products", icon: Boxes, group: "inventory" },
  // Only an admin can change these four (the backend is require_admin), so the settings menu is for admins alone.
  { key: "categories", labelKey: "nav.categories", href: "/categories", icon: Tags, group: "catalog", adminOnly: true },
  { key: "units", labelKey: "nav.units", href: "/units", icon: Ruler, group: "catalog", adminOnly: true },
  { key: "brands", labelKey: "nav.brands", href: "/brands", icon: Award, group: "catalog", adminOnly: true },
  { key: "stock", labelKey: "nav.stock", href: "/stock", icon: Layers, group: "inventory" },
  { key: "warehouses", labelKey: "nav.warehouses", href: "/warehouses", icon: Warehouse, group: "catalog", adminOnly: true },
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
  { key: "invoices", labelKey: "nav.invoices", href: "/invoices", icon: ReceiptText, group: "receivables", adminOnly: true },
  { key: "adjustments", labelKey: "nav.adjustments", href: "/adjustment-notes", icon: FileMinus, group: "receivables", adminOnly: true },
  { key: "payment-notices", labelKey: "nav.paymentNotices", href: "/payment-notices", icon: FileCheck2, group: "receivables", adminOnly: true },
  { key: "receipts", labelKey: "nav.receipts", href: "/payment-receipts", icon: Wallet, group: "receivables", adminOnly: true },
  { key: "billing", labelKey: "nav.billing", href: "/billing-notes", icon: Files, group: "receivables", adminOnly: true },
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
  { key: "company-profile", labelKey: "nav.companyProfile", href: "/company-profile", icon: Building2, group: "business", adminOnly: true },
  // GL0: chart of accounts and fiscal years (the backend is require_admin).
  { key: "accounting-setup", labelKey: "nav.accountingSetup", href: "/accounting-setup", icon: FolderTree, group: "finance", adminOnly: true },
  // Both used to be a button inside another page: the shifts at the counter, and the bank transactions.
  { key: "discount-limit", labelKey: "nav.discountLimit", href: "/settings/discount-limit", icon: BadgePercent, group: "selling", adminOnly: true },
  { key: "bank-accounts", labelKey: "nav.bankAccounts", href: "/settings/bank-accounts", icon: CreditCard, group: "finance", adminOnly: true },
  // Go-live G2: accounts, roles and password resets (the backend is require_admin).
  { key: "users", labelKey: "nav.users", href: "/users", icon: UserCog, group: "business", adminOnly: true },
  // Excel import of products, customers, suppliers and opening stock (the backend is require_admin).
  { key: "imports", labelKey: "nav.imports", href: "/imports", icon: FileUp, group: "system", adminOnly: true },
  // I0: webhooks and the outbound message log (the backend is require_admin).
  { key: "integrations", labelKey: "nav.integrations", href: "/integrations", icon: Webhook, group: "system", adminOnly: true },
  { key: "reports", labelKey: "nav.reports", href: "/reports", icon: ClipboardCheck, group: "reports" },
  { key: "ar-aging", labelKey: "nav.arAging", href: "/ar-aging", icon: Hourglass, group: "receivables", adminOnly: true },
  { key: "ap-aging", labelKey: "nav.apAging", href: "/ap-aging", icon: CalendarClock, group: "purchasing", adminOnly: true },
  { key: "gross-profit", labelKey: "nav.grossProfit", href: "/gross-profit", icon: TrendingUp, group: "reports", adminOnly: true },
  // Profit, money left, who owes us and whom we owe (read from the reports, all require_admin).
  { key: "owner-summary", labelKey: "nav.ownerSummary", href: "/owner-summary", icon: Store, group: "reports", adminOnly: true },
  // Money in and out in plain words, posted as a manual entry (the backend is require_admin).
  { key: "money", labelKey: "nav.money", href: "/money", icon: Banknote, group: "accounting", adminOnly: true },
  // I6: bank statements matched with receipts, vouchers and entries (the backend is require_admin).
  { key: "bank", labelKey: "nav.bank", href: "/bank", icon: Landmark, group: "accounting", adminOnly: true },
  // GL3: trial balance, profit and loss, balance sheet, account ledger, VAT and withholding tax (the backend is require_admin).
  { key: "accounting-reports", labelKey: "nav.accountingReports", href: "/accounting-reports", icon: Scale, group: "accounting", adminOnly: true },
  // GL1: entries posted from documents (the backend is require_admin).
  { key: "journal", labelKey: "nav.journal", href: "/journal", icon: NotebookText, group: "accounting", adminOnly: true },
  // The steps of closing a month (the backend is require_admin).
  { key: "month-end", labelKey: "nav.monthEnd", href: "/month-end", icon: CalendarCheck, group: "accounting", adminOnly: true },
  // F5: one workbook per period for the accountant.
  { key: "accounting-pack", labelKey: "nav.accountingPack", href: "/accounting-pack", icon: FileSpreadsheet, group: "accounting", adminOnly: true },
  // What people earn: also needs the right to see pay (the backend is require_pay_access).
  { key: "employees", labelKey: "nav.employees", href: "/employees", icon: IdCard, group: "people", adminOnly: true },
  { key: "pay-runs", labelKey: "nav.payRuns", href: "/payroll", icon: WalletCards, group: "people", adminOnly: true },
  { key: "pay-forms", labelKey: "nav.payForms", href: "/payroll/filings", icon: Stamp, group: "people", adminOnly: true },
  { key: "pay-rates", labelKey: "nav.payRates", href: "/payroll/rates", icon: Percent, group: "people", adminOnly: true },
  { key: "audit", labelKey: "nav.audit", href: "/audit", icon: ScrollText, group: "system", adminOnly: true },
];

/** Items the signed-in user may see (presentation only; the backend enforces access). */
export function visibleNavItems(admin: boolean): NavItem[] {
  return NAV_ITEMS.filter((n) => !n.adminOnly || admin);
}

/** The given items that belong to `group`, in the group's display order. */
export function groupNavItems(items: NavItem[], group: NavGroup): NavItem[] {
  return group.items.flatMap((key) => items.find((n) => n.key === key && n.group === group.key) ?? []);
}

export function isSettingsGroup(group: NavGroupKey): group is SettingsGroupKey {
  return SETTINGS_GROUPS.some((g) => g.key === group);
}

/** Which of the two menus `pathname` is in. */
export function menuOf(pathname: string): "main" | "settings" {
  if (isNavActive(pathname, SETTINGS_HOME.href)) return "settings";
  return NAV_ITEMS.some((n) => isSettingsGroup(n.group) && isNavActive(pathname, n.href)) ? "settings" : "main";
}

/** True when `pathname` is `href` or below it; the dashboard also owns "/". */
export function isNavActive(pathname: string, href: string): boolean {
  if (href === "/dashboard") return pathname === "/" || pathname === "/dashboard" || pathname.startsWith("/dashboard/");
  const under = (page: string) => pathname === page || pathname.startsWith(page + "/");
  // /payroll/rates has its own item, so /payroll is not lit too
  return under(href) && !(NAV_ITEMS.some((n) => n.href === href) && NAV_ITEMS.some((n) => n.href.startsWith(href + "/") && under(n.href)));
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
