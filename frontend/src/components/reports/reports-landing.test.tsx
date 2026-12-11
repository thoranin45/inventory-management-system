import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
const run = vi.fn().mockResolvedValue(undefined);
vi.mock("@/lib/query/reports", () => ({ useReportExport: () => ({ running: false, run }) }));

let role = "warehouse";
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { id: 1, role } }) }));

// UI pack 3 live figures: the dashboard's own cached summaries
const q = (data: unknown, over: Record<string, unknown> = {}) => ({ data, isError: false, isFetching: false, refetch: vi.fn(), ...over });
const SUMMARY = {
  inventory: { owned_quantity: "1", operational_available_quantity: "1", reserved_quantity: "0", expired_quantity: "0", near_expiry_quantity: "0", in_transit_quantity: "0" },
  sales: { DRAFT: 1, CONFIRMED: 2, PICKING: 1, PACKING: 1, READY_TO_SHIP: 1, shipped_today: 2, attention_required: 0 },
  purchase_orders: { DRAFT: 0, CONFIRMED: 1, PARTIALLY_RECEIVED: 1, received_today: 0, pending_receiving: 2 },
  transfers: { DRAFT: 0, IN_TRANSIT: 1, PARTIALLY_RECEIVED: 0, completed_today: 0 },
  generated_at: "2026-12-10T09:05:00Z",
  as_of_date: "2026-12-10",
};
const ATTENTION = {
  low_operational_stock: 1, expired_inventory_products: 2, near_expiry_products: 0, sales_blocked_by_expiry: 0,
  sales_awaiting_picking: 0, sales_awaiting_packing: 0, sales_ready_to_ship: 0, po_partially_received: 1,
  transfers_in_transit: 1, transfers_partially_received: 0, as_of_date: "2026-12-10",
};
const AMOUNTS = { days_1_30: "0.00", days_31_60: "0.00", days_61_90: "0.00", days_over_90: "0.00" };
let summaryQ = q(SUMMARY);
let attentionQ = q(ATTENTION);
const arQ = q({ as_of: "2026-12-10", buckets: [], rows: [], totals: { ...AMOUNTS, not_due: "6000.00", days_1_30: "1603.80", total: "7603.80", invoice_count: 3 } });
const apQ = q({ as_of: "2026-12-10", buckets: [], rows: [], totals: { ...AMOUNTS, not_due: "0.00", total: "0.00", bill_count: 0 } });
const useArAging = vi.fn<(asOf: string, enabled: boolean) => typeof arQ>(() => arQ);
const useApAging = vi.fn<(asOf: string, enabled: boolean) => typeof apQ>(() => apQ);
vi.mock("@/lib/query/hooks", () => ({ useDashboardSummary: () => summaryQ, useAttentionSummary: () => attentionQ }));
vi.mock("@/lib/query/payments", () => ({ useArAging: (a: string, e: boolean) => useArAging(a, e) }));
vi.mock("@/lib/query/payables", () => ({ useApAging: (a: string, e: boolean) => useApAging(a, e) }));

import { LanguageProvider } from "@/lib/i18n/client";
import { ReportsLanding } from "./reports-landing";

beforeEach(() => {
  run.mockClear();
  role = "warehouse";
  summaryQ = q(SUMMARY);
  attentionQ = q(ATTENTION);
  useArAging.mockClear();
  useApAging.mockClear();
});

const figureOf = (title: string) => within(screen.getByText(title).closest("a") as HTMLElement).queryByTestId("report-figure");

describe("ReportsLanding", () => {
  it("groups report cards under Inventory / Orders / Exports", () => {
    render(<ReportsLanding />);
    expect(screen.getByRole("heading", { name: "Inventory" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Orders" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Exports" })).toBeInTheDocument();
  });

  it("links every report to its /reports/<slug> route", () => {
    render(<ReportsLanding />);
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    for (const href of [
      "/reports/operational-stock",
      "/reports/expired",
      "/reports/near-expiry",
      "/reports/in-transit",
      "/reports/low-stock",
      "/reports/movements",
      "/reports/sales",
      "/reports/purchase-orders",
      "/reports/transfers",
    ]) {
      expect(hrefs).toContain(href);
    }
  });

  it("shows the four export cards and downloads through the BFF export path", async () => {
    render(<ReportsLanding />);
    expect(screen.getByText("Stock workbook")).toBeInTheDocument();
    expect(screen.getByText("Expiring workbook")).toBeInTheDocument();
    const stockBtn = screen.getAllByRole("button", { name: /download .xlsx/i })[0];
    await userEvent.click(stockBtn);
    await waitFor(() => expect(run).toHaveBeenCalledWith("/api/bff/reports/export/stock", undefined));
  });

  it("passes the threshold param on the low-stock export", async () => {
    render(<ReportsLanding />);
    const card = screen.getByText("Low stock workbook").closest("div") as HTMLElement;
    const thr = screen.getByLabelText("Low stock workbook — Threshold");
    await userEvent.clear(thr);
    await userEvent.type(thr, "25");
    await userEvent.click(within(card).getByRole("button", { name: /download .xlsx/i }));
    await waitFor(() => expect(run).toHaveBeenCalledWith("/api/bff/reports/export/low-stock", { threshold: "25" }));
  });

  it("renders in Thai with the same export behaviour", async () => {
    render(
      <LanguageProvider initialLocale="th">
        <ReportsLanding />
      </LanguageProvider>,
    );
    expect(screen.getByRole("heading", { name: "รายงาน" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "สินค้าคงคลัง" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "ส่งออกไฟล์" })).toBeInTheDocument();
    expect(screen.getByText("สต็อกพร้อมใช้งาน")).toBeInTheDocument();
    expect(screen.queryByText("Stock workbook")).not.toBeInTheDocument();
    const thr = screen.getByLabelText("ไฟล์สต็อกต่ำ: เกณฑ์");
    await userEvent.clear(thr);
    await userEvent.type(thr, "7");
    const card = screen.getByText("ไฟล์สต็อกต่ำ").closest("div") as HTMLElement;
    await userEvent.click(within(card).getByRole("button", { name: "ดาวน์โหลด .xlsx" }));
    await waitFor(() => expect(run).toHaveBeenCalledWith("/api/bff/reports/export/low-stock", { threshold: "7" }));
  });

  it("UI pack 3: each card shows a live count from the dashboard summaries, never a sum of mixed units", () => {
    render(<ReportsLanding />);
    expect(screen.getByText("Card figures are live · updated 16:05")).toBeInTheDocument();
    expect(figureOf("Expired inventory")).toHaveTextContent("2productsNeeds action");
    expect(figureOf("Near expiry")).toHaveTextContent(/^0products$/);
    expect(figureOf("Sales")).toHaveTextContent("5open orders2 shipped today");
    expect(figureOf("Purchase orders")).toHaveTextContent("2awaiting receiptFollow up");
    expect(figureOf("Transaction summary")).toHaveTextContent("Pick a date range");
    // quantities of different products have different units: no single figure
    expect(figureOf("Operational stock")).toBeNull();
  });

  it("a failed summary shows no number at all (no stale or guessed figure); the cards still link", () => {
    attentionQ = q(undefined, { isError: true });
    render(<ReportsLanding />);
    expect(figureOf("Expired inventory")).toBeNull();
    expect(screen.getByText("Expired inventory").closest("a")).toHaveAttribute("href", "/reports/expired");
  });

  it("finance cards are for admins only, and the aging queries stay off for warehouse users", () => {
    render(<ReportsLanding />);
    expect(screen.queryByRole("heading", { name: /Finance/ })).not.toBeInTheDocument();
    expect(useArAging).toHaveBeenCalledWith(expect.any(String), false);
    expect(useApAging).toHaveBeenCalledWith(expect.any(String), false);
  });

  it("admins see AR / AP totals with what is overdue", () => {
    role = "admin";
    render(<ReportsLanding />);
    expect(screen.getByRole("heading", { name: /Finance/ })).toBeInTheDocument();
    expect(figureOf("AR aging")).toHaveTextContent("฿7,603.80receivable฿1,603.80 overdue");
    expect(figureOf("AP aging")).toHaveTextContent("฿0.00payableNothing overdue");
    expect(screen.getByText("AR aging").closest("a")).toHaveAttribute("href", "/ar-aging");
  });
});

