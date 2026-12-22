import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

let role = "admin";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/session-provider", () => ({
  useSession: () => ({ user: { id: 1, username: "demo", role } }),
}));

const ok = <D,>(data: D) => ({ data, isLoading: false, isFetching: false, isError: false, error: null, refetch: vi.fn() });
const failed = () => ({ data: undefined, isLoading: false, isFetching: false, isError: true, error: new Error("boom"), refetch: vi.fn() });

const SUMMARY = {
  inventory: {
    owned_quantity: "8172.000",
    operational_available_quantity: "8021.000",
    reserved_quantity: "6.000",
    expired_quantity: "140.000",
    near_expiry_quantity: "2980.000",
    in_transit_quantity: "5.000",
  },
  sales: { DRAFT: 1, CONFIRMED: 1, PICKING: 1, PACKING: 0, READY_TO_SHIP: 1, shipped_today: 2, attention_required: 0 },
  purchase_orders: { DRAFT: 1, CONFIRMED: 0, PARTIALLY_RECEIVED: 1, received_today: 2, pending_receiving: 1 },
  transfers: { DRAFT: 1, IN_TRANSIT: 1, PARTIALLY_RECEIVED: 1, completed_today: 1 },
  inventory_products: { with_stock: 6, available: 6, reserved: 2, in_transit: 1, expired: 1, near_expiry: 3 },
  generated_at: "2026-11-19T15:30:14.819963+00:00",
  as_of_date: "2026-11-19",
};
const ATTENTION = {
  low_operational_stock: 3,
  expired_inventory_products: 1,
  near_expiry_products: 3,
  sales_blocked_by_expiry: 0,
  sales_awaiting_picking: 1,
  sales_awaiting_packing: 0,
  sales_ready_to_ship: 1,
  po_partially_received: 1,
  transfers_in_transit: 1,
  transfers_partially_received: 1,
  as_of_date: "2026-11-19",
};
const batch = (days_to_expiry: number, batch_id: number, expiry_date = "2027-01-01", extra: Record<string, unknown> = {}) => ({
  batch_id, product_id: 1, lot_no: `LOT-${batch_id}`, quantity: "1.000", expiry_date, days_to_expiry, ...extra,
});
const FLOUR = { sku: "FL-1KG", product_name: "All-Purpose Flour 1kg", unit_name: "bag" };
// d30: 0 and 25 · d60: 45 · d90: 75 · later: 220
const NEAR = {
  items: [
    batch(0, 1, "2026-11-19"),
    batch(25, 2, "2026-12-14", { sku: "SALT-500", product_name: null, unit_name: null }),
    batch(45, 3, "2027-01-03"),
    batch(75, 4, "2027-02-02"),
    batch(220, 5, "2027-06-27"),
  ],
};
const EXPIRED = { items: [batch(-9, 6, "2026-11-10", { ...FLOUR, quantity: "140.000" })] };

const ledgerRow = (over: Record<string, unknown>) => ({
  id: 1, product_id: 7, batch_id: 9, warehouse_id: 1, location_id: 1,
  movement_type: "PURCHASE_RECEIPT", quantity: "120.000", balance_before: "0.000", balance_after: "120.000",
  reference_type: "PURCHASE_ORDER", reference_id: 3, reference_number: "PO-2087", remark: null,
  created_by_user_id: 1, created_at: "2026-11-19T03:42:00", occurred_at: "2026-11-19T03:42:00Z",
  timestamp_verified: true, direction: "IN", is_transit_leg: false,
  product: { id: 7, sku: "WH-COFFEE-1KG", product_name: "Arabica Coffee 1kg", is_active: true },
  batch: { id: 9, lot_no: "LOT-C2409", expiry_date: "2027-03-01" },
  warehouse: { id: 1, warehouse_code: "MAIN", warehouse_name: "Main", is_active: true },
  location: { id: 1, location_code: "A-01", location_name: null, is_active: true },
  created_by: { id: 1, username: "demo" },
  source: { type: "PURCHASE_ORDER", id: 3, number: "PO-2087", receipt_number: null },
  adjustment: null,
  remark_redacted: false,
  ...over,
});
const LEDGER = [
  ledgerRow({}),
  ledgerRow({
    id: 2, movement_type: "STOCK_OUT_FEFO", quantity: "-36.000", direction: "OUT", batch: null, batch_id: null,
    occurred_at: null, timestamp_verified: false, created_at: "2026-11-18T10:05:00",
    product: { id: 8, sku: "WH-OAT-500G", product_name: "Rolled Oats 500g", is_active: true },
    source: { type: "STOCK_TRANSACTION", id: 55, number: "ST-000482", receipt_number: null },
  }),
];

let sources: Record<string, unknown>;

vi.mock("@/lib/query/hooks", () => ({
  RECENT_ACTIVITY_LIMIT: 8,
  useDashboardSummary: () => sources.summary,
  useAttentionSummary: () => sources.attention,
  useProducts: () => sources.products,
  useRecentActivity: () => sources.ledger,
  DAILY_IN_OUT_DAYS: 14,
  useDailyInOut: () => sources.flow,
}));
vi.mock("@/lib/query/reports", () => ({
  useNearExpiryReport: () => sources.near,
  useExpiredStockReport: () => sources.expired,
}));
vi.mock("@/lib/query/stock-adjustment-requests", () => ({
  useStockAdjustmentRequests: () => sources.pending,
}));
// UI pack 3 finance strip (admin only)
const financeCalls = vi.fn();
vi.mock("@/lib/query/payments", () => ({ useArAging: () => (financeCalls("ar"), sources.ar) }));
vi.mock("@/lib/query/payables", () => ({ useApAging: () => (financeCalls("ap"), sources.ap) }));
vi.mock("@/lib/query/invoices", () => ({ useRevenueSummary: () => (financeCalls("revenue"), sources.revenue) }));
const AGING0 = { days_1_30: "0.00", days_31_60: "0.00", days_61_90: "0.00", days_over_90: "0.00" };

import { DashboardView } from "./dashboard-view";
import { DASHBOARD_QUERY_KEYS } from "./quick-actions";
import { LanguageProvider } from "@/lib/i18n/client";
import { queryKeys } from "@/lib/query/keys";

function renderDashboard(locale: "en" | "th" = "en", client = new QueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <LanguageProvider initialLocale={locale}>
        <DashboardView />
      </LanguageProvider>
    </QueryClientProvider>,
  );
}

const kpis = () => within(screen.getByRole("region", { name: "Key figures" })).getAllByRole("link");

beforeEach(() => {
  role = "admin";
  // 2026-11-19 11:00 in Bangkok; only Date is faked
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-19T04:00:00Z"));
  sources = {
    summary: ok(SUMMARY),
    attention: ok(ATTENTION),
    products: ok({ items: [], pagination: { page: 1, page_size: 1, total_items: 128, total_pages: 128 } }),
    ledger: ok(LEDGER),
    flow: ok({ from_date: "2026-11-19", to_date: "2026-11-19", days: [{ date: "2026-11-19", lines_in: 4, lines_out: 2, quantity_in: null, quantity_out: null }] }),
    near: ok(NEAR),
    expired: ok(EXPIRED),
    pending: ok({ items: [], pagination: { page: 1, page_size: 1, total_items: 4, total_pages: 4 } }),
    ar: ok({ as_of: "2026-11-19", buckets: [], rows: [], totals: { ...AGING0, not_due: "6000.00", days_1_30: "1603.80", total: "7603.80", invoice_count: 3 } }),
    ap: ok({ as_of: "2026-11-19", buckets: [], rows: [], totals: { ...AGING0, not_due: "4465.12", total: "4465.12", bill_count: 1 } }),
    revenue: ok({ year: 2026, invoiced_total: "13643.75", adjusted_total: "0.00", net_revenue: "13643.75", received_total: "6995.01",
      vat_threshold: "1800000.00", threshold_percent: "0.76", level: "ok" }),
  };
  financeCalls.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("DashboardView — KPI groups (UI pack 3c, board 17)", () => {
  it("admin sees eight counts in two groups, in order, each linking to the list it counts", () => {
    renderDashboard();
    const region = screen.getByRole("region", { name: "Key figures" });
    expect(within(region).getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Work waiting",
      "Stock health",
    ]);
    expect(kpis().map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Awaiting approval 4 Review now →", "/stock-adjustments?status=PENDING"],
      ["Orders to pick 2 Start picking →", "/picking"],
      ["POs awaiting receipt 1 Receive →", "/purchase-orders"],
      ["Transfers to receive 2 See transfers →", "/transfers"],
      ["Below reorder point 3 Reorder →", "/reports/low-stock"],
      ["Expired lots on hand 1 Needs action →", "/reports/expired"],
      ["Lots expiring in 90 days 4 See lots →", "/reports/near-expiry?days=90"],
      ["Active SKUs 128 See products →", "/products"],
    ]);
  });

  it("warehouse sees its own open requests in place of approvals", () => {
    role = "warehouse";
    renderDashboard();
    expect(kpis().map((a) => a.textContent)[0]).toBe("My open requests 4 See requests →");
    expect(kpis()).toHaveLength(8);
    expect(screen.queryByText(/Awaiting approval/)).toBeNull();
  });

  it("UI pack 3: a non-zero count takes its urgency colour; a zero is calm and says nothing is waiting", () => {
    sources.pending = ok({ items: [], pagination: { page: 1, page_size: 1, total_items: 0, total_pages: 0 } });
    renderDashboard();
    const tiles = kpis();
    expect(tiles.map((a) => a.getAttribute("data-tone"))).toEqual([
      "neutral", "accent", "accent", "accent", "warning", "danger", "warning", "success",
    ]);
    expect(tiles[0]).toHaveTextContent("Awaiting approval 0 Nothing waiting");
    // with nothing to review the header button no longer shouts
    expect(screen.getByRole("link", { name: "Review approvals · 0" })).not.toHaveClass("bg-[var(--accent)]");
  });

  it("a failed source shows a dash with a spoken reason; the other tiles still show", () => {
    sources.pending = failed();
    renderDashboard();
    expect(kpis()[0]).toHaveTextContent("Awaiting approval —This figure could not be loaded");
    expect(kpis()[4]).toHaveTextContent("Below reorder point 3");
  });

  it("each count shows once: the old attention, queue and today cards are gone", () => {
    renderDashboard();
    expect(screen.queryByRole("heading", { name: "Needs attention" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Queues" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Today" })).toBeNull();
  });
});

describe("DashboardView — UI-1 quick actions", () => {
  it("admin: Stock in, Stock out and Review approvals with the pending count", () => {
    renderDashboard();
    expect(screen.getAllByRole("link", { name: /Stock In/ }).map((a) => a.getAttribute("href"))).toEqual(["/stock-in", "/stock-in"]);
    expect(screen.getAllByRole("link", { name: /Stock Out/ }).map((a) => a.getAttribute("href"))).toEqual(["/stock-out", "/stock-out"]);
    expect(screen.getByRole("link", { name: "Review approvals · 4" })).toHaveAttribute("href", "/stock-adjustments?status=PENDING");
    expect(screen.queryByRole("link", { name: /Pick orders/ })).toBeNull();
  });

  it("warehouse: the primary action is the picking queue with its count", () => {
    role = "warehouse";
    renderDashboard();
    expect(screen.getByRole("link", { name: "Pick orders · 2" })).toHaveAttribute("href", "/picking");
    expect(screen.queryByRole("link", { name: /Review approvals/ })).toBeNull();
  });

  it("shows when the figures were taken, on the Bangkok clock", () => {
    renderDashboard();
    expect(screen.getByText("Updated 22:30")).toBeInTheDocument();
  });

  it("Refresh re-fetches every dashboard source", () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    renderDashboard("en", client);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(spy.mock.calls.map(([f]) => (f as { queryKey: unknown }).queryKey)).toEqual([...DASHBOARD_QUERY_KEYS]);
    expect(DASHBOARD_QUERY_KEYS).toContain(queryKeys.recentActivity);
  });
});

describe("DashboardView — expiry card (UI pack 3c)", () => {
  it("counts lots per bucket and in total", () => {
    renderDashboard();
    const list = screen.getByRole("list", { name: "Expiry horizon" });
    const counts = within(list).getAllByRole("listitem").map((li) => li.textContent);
    expect(counts).toEqual([
      "1Expired",
      "2≤ 30 daysWithin 30 days",
      "131–6031–60 days",
      "161–9061–90 days",
      "1> 90 daysOver 90 days",
    ]);
    expect(within(list).getAllByRole("listitem").map((li) => li.getAttribute("data-tone"))).toEqual([
      "danger", "warning", "warning", "info", "success",
    ]);
    expect(screen.getByText("6 lots with stock")).toBeInTheDocument();
  });

  it("lists the lots to act on first: expired, then the soonest, with product and unit", () => {
    renderDashboard();
    const list = screen.getByRole("list", { name: "Act on these first" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((li) => li.getAttribute("data-lot"))).toEqual(["6", "1", "2"]);
    expect(rows[0]).toHaveTextContent("All-Purpose Flour 1kgLOT-6 · expired 10 Nov 2026140.000 bag");
    expect(within(rows[0]).getByRole("link")).toHaveAttribute("href", "/reports/expired");
    expect(rows[1]).toHaveTextContent("LOT-1 · expires today");
    // no product name: the SKU stands in; no unit: the quantity alone
    expect(rows[2]).toHaveTextContent("SALT-500LOT-2 · 25 days left1.000");
    expect(within(rows[2]).getByRole("link")).toHaveAttribute("href", "/reports/near-expiry?days=90");
  });

  it("says so when no lot needs action", () => {
    sources.near = ok({ items: [batch(220, 5, "2027-06-27")] });
    sources.expired = ok({ items: [] });
    renderDashboard();
    expect(screen.getByText("No lot is expired or expires within 90 days.")).toBeInTheDocument();
  });

  it("a failed report shows the error instead of zeros", () => {
    sources.near = failed();
    renderDashboard();
    expect(screen.queryByRole("list", { name: "Expiry horizon" })).toBeNull();
    expect(screen.getAllByRole("button", { name: /try again/i }).length).toBeGreaterThan(0);
  });
});

describe("DashboardView — stock condition in products (UI pack 3c)", () => {
  it("counts products per state, never adds quantities of different units", () => {
    renderDashboard();
    const list = screen.getByRole("list", { name: "Inventory condition" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Available to sell6 products",
      "With reserved stock2 products",
      "With stock in transit1 products",
      "With expired lots1 products",
      "With lots expiring within 90 days3 products",
    ]);
    expect(screen.getByText("6 products with stock")).toBeInTheDocument();
    expect(screen.queryByText(/8,172\.000/)).toBeNull();
    expect(screen.getByRole("link", { name: /See quantities per product/ })).toHaveAttribute("href", "/reports/operational-stock");
  });

  it("an empty stock says so", () => {
    sources.summary = ok({ ...SUMMARY, inventory_products: { with_stock: 0, available: 0, reserved: 0, in_transit: 0, expired: 0, near_expiry: 0 } });
    renderDashboard();
    expect(screen.getByText("No stock on record.")).toBeInTheDocument();
  });
});

describe("DashboardView — sales today (UI pack 3c)", () => {
  it("shows the day's sales rows that are not counted elsewhere", () => {
    renderDashboard();
    expect(screen.getByText("3 orders in progress")).toBeInTheDocument();
    const rows = document.querySelectorAll("[data-row]");
    expect([...rows].map((r) => r.textContent)).toEqual([
      "Confirmed, waiting to pick1",
      "In picking1",
      "PO received today2",
      "Blocked sales0 · normal",
    ]);
  });
});

describe("DashboardView — stock in and out", () => {
  it("counts the movements of all products, and an error stays inside its card", () => {
    renderDashboard();
    const card = within(screen.getByText("Stock in and out, last 14 days").closest("section")!);
    expect(card.getByRole("slider")).toHaveAttribute("aria-valuetext", "19 Nov 2026: in 4, out 2");
    cleanup();
    sources.flow = failed();
    renderDashboard();
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
    expect(screen.getAllByText("PO-2087", { exact: false })).not.toHaveLength(0);
  });
});

describe("DashboardView — UI-1 recent activity", () => {
  it("lists ledger rows with time, movement, product, lot, signed quantity and source", () => {
    renderDashboard();
    const table = within(screen.getByText("Recent activity").closest("section")!).getByRole("table");
    const [, first, second] = within(table).getAllByRole("row");
    // verified, today in Bangkok → time only
    expect(within(first).getByText("10:42")).toBeInTheDocument();
    expect(within(first).getByText("PO receipt")).toBeInTheDocument();
    expect(within(first).getByText("Arabica Coffee 1kg")).toBeInTheDocument();
    expect(within(first).getByText("LOT-C2409")).toBeInTheDocument();
    expect(within(first).getByText("+120.000")).toBeInTheDocument();
    expect(within(first).getByRole("link", { name: "PO-2087" })).toHaveAttribute("href", "/purchase-orders?search=PO-2087");
    // unverified → stored wall clock, dated and labelled, never converted
    expect(within(second).getByText("10:05")).toBeInTheDocument();
    expect(within(second).getByText("18 Nov 2026")).toBeInTheDocument();
    expect(within(second).getByText("zone unverified")).toBeInTheDocument();
    expect(within(second).getByText("−36.000")).toBeInTheDocument();
    expect(within(second).getByText("ST-000482")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open ledger/ })).toHaveAttribute("href", "/inventory/ledger");
  });

  it("no longer shows the old English relative day labels", () => {
    renderDashboard("th");
    expect(screen.queryByText("today")).toBeNull();
    expect(screen.queryByText(/\dd ago/)).toBeNull();
  });
});

describe("DashboardView — UI-1 Thai", () => {
  it("is translated, with the as-of date in the Buddhist era", () => {
    renderDashboard("th");
    // UI pack 3: a greeting (11:00 in Bangkok = morning) that still reads "Dashboard" first
    expect(screen.getByRole("heading", { level: 1, name: "แดชบอร์ด · สวัสดีตอนเช้า คุณ demo" })).toBeInTheDocument();
    expect(screen.getByText("พฤหัสบดี 19 พฤศจิกายน 2569 · เวลาทำการ UTC+7")).toBeInTheDocument();
    expect(screen.getByText("อัปเดต 22:30")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "ตรวจคำขออนุมัติ · 4" })).toBeInTheDocument();
    const thaiKpis = within(screen.getByRole("region", { name: "ตัวเลขสำคัญ" })).getAllByRole("link");
    expect(thaiKpis[6]).toHaveTextContent("ใกล้หมด 90 วัน 4");
    expect(thaiKpis[2]).toHaveTextContent("รอรับเข้า PO 1");
    expect(screen.getByRole("heading", { name: "งานที่รอทำ" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "สุขภาพสต็อก" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "ช่วงวันหมดอายุ" })).toBeInTheDocument();
    expect(screen.getByText("LOT-6 · หมดเมื่อ 10 พ.ย. 2569")).toBeInTheDocument();
    expect(screen.getByText("18 พ.ย. 2569")).toBeInTheDocument();
    expect(screen.getAllByText("รับจากใบสั่งซื้อ").length).toBeGreaterThan(0);
  });
});

describe("DashboardView — UI pack 3 board 6", () => {
  it("outbound work reads as one flow: awaiting pick › packing › ready › shipped today", () => {
    renderDashboard();
    const flow = screen.getByRole("list", { name: "Outbound today" });
    expect(within(flow).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Awaiting pick 2", "/picking"],
      ["Packing 0", "/packing"],
      ["Ready to ship 1", "/shipping"],
      ["Shipped today 2", "/sales"],
    ]);
  });

  it("admins see money owed both ways and this year's revenue; warehouse users fetch none of it", () => {
    renderDashboard();
    const money = within(screen.getByRole("region", { name: "Money" })).getAllByRole("link");
    expect(money.map((a) => a.getAttribute("href"))).toEqual(["/ar-aging", "/ap-aging", "/invoices"]);
    expect(money[0]).toHaveTextContent("Owed by customers ฿7,603.80 3 invoices · ฿1,603.80 overdue");
    expect(money[0]).toHaveAttribute("data-tone", "warning");
    expect(money[1]).toHaveTextContent("Owed to suppliers ฿4,465.12 1 bills · nothing overdue");
    expect(money[2]).toHaveTextContent("Revenue this year (before VAT) ฿13,643.75 Received ฿6,995.01");
    cleanup();
    financeCalls.mockClear();
    role = "warehouse";
    renderDashboard();
    expect(screen.queryByRole("region", { name: "Money" })).toBeNull();
    expect(financeCalls).not.toHaveBeenCalled();
  });
});

