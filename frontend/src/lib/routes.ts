import type { MessageKey } from "@/lib/i18n/translate";
import { NAV_ITEMS, SETTINGS_HOME, type NavGroupKey, type NavItem } from "@/lib/nav";

/**
 * Central route registry for breadcrumbs (Concept B R2). Each app route maps
 * to its navigation entry; the section comes from that entry's group, so the
 * trail can never disagree with the sidebar. Nested routes add a leaf below a
 * linked parent page. Purely presentational — never fetches data.
 */
export interface RouteTrail {
  /** null for the list of settings, which is above the settings groups */
  group: NavGroupKey | null;
  page: Omit<NavItem, "group">;
  /** set for detail/sub routes: the page above becomes a link */
  leaf?: MessageKey;
  /** the page shows its own way back to the list, document by document */
  ownTrail?: true;
}

const NAV = new Map(NAV_ITEMS.map((n) => [n.key, n]));

const REPORT_LEAF: Record<string, MessageKey> = {
  "operational-stock": "routes.operationalStock",
  expired: "routes.expired",
  "near-expiry": "routes.nearExpiry",
  "in-transit": "routes.inTransit",
  "low-stock": "routes.lowStock",
  movements: "routes.movements",
  sales: "routes.salesReport",
  "purchase-orders": "routes.purchaseOrdersReport",
  transfers: "routes.transfersReport",
};

type Leaf = MessageKey | ((m: RegExpMatchArray) => MessageKey | undefined);

/** [pattern, nav key, leaf] — first match wins; ids are matched, never displayed. */
const OWN_TRAIL = Symbol("own trail");
const RULES: [RegExp, string, (Leaf | typeof OWN_TRAIL)?][] = [
  [/^\/(dashboard)?$/, "dashboard"],
  [/^\/products$/, "products"],
  [/^\/categories$/, "categories"],
  [/^\/units$/, "units"],
  [/^\/brands$/, "brands"],
  [/^\/customers$/, "customers"],
  [/^\/suppliers$/, "suppliers"],
  [/^\/company-profile$/, "company-profile"],
  [/^\/accounting-setup$/, "accounting-setup"],
  [/^\/journal$/, "journal"],
  [/^\/journal\/[^/]+$/, "journal", OWN_TRAIL],
  [/^\/owner-summary$/, "owner-summary"],
  [/^\/money$/, "money"],
  [/^\/bank$/, "bank"],
  [/^\/bank\/import$/, "bank", "routes.bankImport"],
  [/^\/month-end$/, "month-end"],
  [/^\/accounting-reports$/, "accounting-reports"],
  [/^\/settings\/discount-limit$/, "discount-limit"],
  [/^\/settings\/bank-accounts$/, "bank-accounts"],
  [/^\/users$/, "users"],
  [/^\/employees$/, "employees"],
  [/^\/employees\/[^/]+$/, "employees", OWN_TRAIL],
  [/^\/payroll$/, "pay-runs"],
  [/^\/payroll\/filings$/, "pay-forms"],
  [/^\/payroll\/rates$/, "pay-rates"],
  [/^\/payroll\/[^/]+$/, "pay-runs", OWN_TRAIL],
  [/^\/imports$/, "imports"],
  [/^\/integrations$/, "integrations"],
  [/^\/stock$/, "stock"],
  [/^\/warehouses$/, "warehouses"],
  [/^\/inventory\/ledger$/, "inventory-ledger"],
  [/^\/stock-in$/, "stock-in"],
  [/^\/stock-out$/, "stock-out"],
  [/^\/stock-adjustments$/, "stock-adjustments"],
  [/^\/stock-adjustments\/new$/, "stock-adjustments", "routes.newRequest"],
  [/^\/stock-adjustments\/[^/]+$/, "stock-adjustments", OWN_TRAIL],
  [/^\/counter$/, "counter"],
  [/^\/counter-shifts$/, "counter-shifts"],
  [/^\/chat-orders$/, "chat-orders"],
  [/^\/sales$/, "sales"],
  [/^\/sales\/[^/]+$/, "sales", OWN_TRAIL],
  [/^\/quotations$/, "quotations"],
  [/^\/quotations\/[^/]+$/, "quotations", OWN_TRAIL],
  [/^\/invoices$/, "invoices"],
  [/^\/invoices\/[^/]+$/, "invoices", OWN_TRAIL],
  [/^\/adjustment-notes$/, "adjustments"],
  [/^\/adjustment-notes\/[^/]+$/, "adjustments", OWN_TRAIL],
  [/^\/payment-notices$/, "payment-notices"],
  [/^\/payment-receipts$/, "receipts"],
  [/^\/payment-receipts\/[^/]+$/, "receipts", OWN_TRAIL],
  [/^\/billing-notes$/, "billing"],
  [/^\/billing-notes\/[^/]+$/, "billing", OWN_TRAIL],
  [/^\/ar-aging$/, "ar-aging"],
  [/^\/gross-profit$/, "gross-profit"],
  [/^\/accounting-pack$/, "accounting-pack"],
  [/^\/picking$/, "picking"],
  [/^\/picking\/[^/]+$/, "picking", "routes.pick"],
  [/^\/packing$/, "packing"],
  [/^\/packing\/[^/]+$/, "packing", "routes.pack"],
  [/^\/shipping$/, "shipping"],
  [/^\/purchase-orders$/, "purchase-orders"],
  [/^\/purchase-orders\/[^/]+$/, "purchase-orders", OWN_TRAIL],
  [/^\/supplier-bills$/, "supplier-bills"],
  [/^\/supplier-bills\/[^/]+$/, "supplier-bills", OWN_TRAIL],
  [/^\/payment-vouchers$/, "payment-vouchers"],
  [/^\/payment-vouchers\/[^/]+$/, "payment-vouchers", OWN_TRAIL],
  [/^\/ap-aging$/, "ap-aging"],
  [/^\/purchase-orders\/[^/]+\/receive$/, "purchase-orders", "routes.receive"],
  [/^\/transfers$/, "transfers"],
  [/^\/transfers\/[^/]+$/, "transfers", OWN_TRAIL],
  [/^\/transfers\/[^/]+\/receive$/, "transfers", "routes.receive"],
  [/^\/reports$/, "reports"],
  [/^\/reports\/([^/]+)$/, "reports", (m) => REPORT_LEAF[m[1]]],
  [/^\/audit$/, "audit"],
];

/** Trail for a pathname, or null for routes outside the registry. */
export function resolveRoute(pathname: string): RouteTrail | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (path === SETTINGS_HOME.href) return { group: null, page: SETTINGS_HOME };
  for (const [pattern, navKey, leaf] of RULES) {
    const match = path.match(pattern);
    if (!match) continue;
    const page = NAV.get(navKey);
    if (!page) return null;
    if (leaf === OWN_TRAIL) return { group: page.group, page, ownTrail: true };
    const leafKey = typeof leaf === "function" ? leaf(match) : leaf;
    if (typeof leaf === "function" && !leafKey) return { group: page.group, page };
    return { group: page.group, page, ...(leafKey ? { leaf: leafKey } : {}) };
  }
  return null;
}

/** Every concrete route the registry covers (used by tests). */
export const REGISTERED_ROUTE_EXAMPLES = [
  "/", "/dashboard", "/products", "/categories", "/units", "/brands", "/customers", "/suppliers", "/company-profile", "/imports", "/settings", "/settings/discount-limit", "/settings/bank-accounts", "/stock", "/warehouses", "/inventory/ledger",
  "/stock-in", "/stock-out", "/stock-adjustments", "/stock-adjustments/new", "/stock-adjustments/7",
  "/counter", "/counter-shifts", "/sales", "/sales/7", "/quotations", "/quotations/7", "/invoices", "/invoices/7", "/adjustment-notes", "/adjustment-notes/7", "/payment-receipts", "/payment-receipts/7", "/billing-notes", "/billing-notes/7", "/ar-aging", "/ap-aging", "/gross-profit", "/owner-summary", "/money", "/bank", "/bank/import", "/accounting-reports", "/journal", "/journal/7", "/month-end", "/accounting-pack", "/picking", "/picking/12", "/packing", "/packing/12", "/shipping", "/purchase-orders", "/purchase-orders/7",
  "/purchase-orders/7/receive", "/supplier-bills", "/supplier-bills/7", "/payment-vouchers", "/payment-vouchers/7", "/transfers", "/transfers/3", "/transfers/3/receive", "/reports", "/audit", "/employees", "/employees/7", "/payroll", "/payroll/7", "/payroll/filings", "/payroll/rates",
  ...Object.keys(REPORT_LEAF).map((slug) => `/reports/${slug}`),
];
