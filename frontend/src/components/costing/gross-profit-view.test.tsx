import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { grossProfitSchema } from "@/lib/api/schemas/costing";
import { invoiceDetailSchema } from "@/lib/api/schemas/invoices";

let role = "admin";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/gross-profit",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role } }) }));

const report = (group: string, missing = "0.000") => ({
  date_from: "2026-01-01",
  date_to: "2026-12-02",
  group_by: group,
  rows: [
    { key: "12", label: "INV-2026-0001", issue_date: "2026-12-01", customer_name: "ร้านดี", invoice_count: 1,
      quantity: "5.000", revenue: "250.00", cogs: "112.00", gross_profit: "138.00", margin_percent: "55.20",
      cost_missing_quantity: missing },
    { key: "13", label: "INV-2026-0002", issue_date: "2026-12-02", customer_name: "ร้านดี", invoice_count: 1,
      quantity: "1.000", revenue: "10.00", cogs: "15.00", gross_profit: "-5.00", margin_percent: "-50.00",
      cost_missing_quantity: "0.000" },
  ],
  totals: { invoice_count: 2, revenue: "260.00", cogs: "127.00", gross_profit: "133.00", margin_percent: "51.15",
    cost_missing_quantity: missing },
});
let data = report("month");
const calls: unknown[] = [];
const exportRun = vi.fn();
vi.mock("@/lib/query/costing", () => ({
  useGrossProfit: (query: unknown, enabled: boolean) => {
    calls.push({ query, enabled });
    return { data, isLoading: false, isError: false, isFetching: false, error: undefined, refetch: vi.fn() };
  },
}));
vi.mock("@/lib/query/reports", () => ({ useReportExport: () => ({ running: false, run: exportRun }) }));

import { GrossProfitView, startOfYear } from "./gross-profit-view";

beforeEach(() => {
  role = "admin";
  data = report("month");
  calls.length = 0;
  exportRun.mockReset();
});

describe("gross profit", () => {
  it("parses the backend report and the invoice cost summary", () => {
    expect(grossProfitSchema.parse(report("invoice")).rows[1].gross_profit).toBe("-5.00");
    const cost = { revenue: "250.00", cogs: "112.00", gross_profit: "138.00", margin_percent: null,
      cost_missing_quantity: "2.000", cost_complete: false };
    expect(invoiceDetailSchema.shape.cost_summary.parse(cost)).toEqual(cost);
    expect(startOfYear("2026-12-02")).toBe("2026-01-01");
  });

  it("shows rows, totals, negative profit, switches grouping and exports the same query", async () => {
    render(<GrossProfitView />);
    const table = screen.getByRole("table");
    expect(within(table).getByText("INV-2026-0001")).toBeInTheDocument();
    expect(within(table).getByText("55.20%")).toBeInTheDocument();
    expect(within(table).getByText("-50.00%")).toHaveClass("text-[var(--danger)]");
    expect(within(table).getByText("51.15%")).toBeInTheDocument();
    expect(screen.queryByText(/have no known cost/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: "Product" }));
    expect(calls.at(-1)).toMatchObject({ query: { group_by: "product", date_from: expect.stringMatching(/-01-01$/) },
      enabled: true });
    await userEvent.click(screen.getByRole("button", { name: "Export Excel" }));
    expect(exportRun).toHaveBeenCalledWith("/api/bff/invoices/gross-profit/export",
      expect.objectContaining({ group_by: "product" }));
  });

  it("names delivery and service lines, which belong to no product", async () => {
    data = { ...report("product"), rows: [
      { ...report("product").rows[0], key: "SHIPPING", label: null as unknown as string },
      { ...report("product").rows[1], key: "SERVICE", label: null as unknown as string },
    ] };
    render(<GrossProfitView />);
    await userEvent.click(screen.getByRole("tab", { name: "Product" }));
    const table = screen.getByRole("table");
    expect(within(table).getByText("Delivery charge")).toBeInTheDocument();
    expect(within(table).getByText("Service")).toBeInTheDocument();
    expect(within(table).queryByText(/^#/)).not.toBeInTheDocument();
  });

  it("warns when some sold quantity has no cost", () => {
    data = report("month", "2.000");
    render(<GrossProfitView />);
    expect(screen.getByText(/2.000 units sold have no known cost/)).toBeInTheDocument();
  });

  it("is admin only", () => {
    role = "warehouse";
    render(<GrossProfitView />);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(calls.at(-1)).toMatchObject({ enabled: false });
  });
});
