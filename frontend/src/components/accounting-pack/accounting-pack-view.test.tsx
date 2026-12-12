import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { accountingPackSchema, daysBetween, previousMonth } from "@/lib/api/schemas/accounting-pack";

let role = "admin";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/accounting-pack",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role } }) }));
// keep the real date helpers (the UI pack 2 date field uses them); fix only "today"
vi.mock("@/lib/business-date", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/business-date")>()),
  businessToday: () => "2026-03-15",
}));

const pack = (unknown = "0.000") => ({
  date_from: "2026-02-01",
  date_to: "2026-02-28",
  documents: [
    { sheet: "invoices", issued: 3, void: 1, total: "1070.00", wht: null },
    { sheet: "adjustments", issued: 0, void: 0, total: "0.00", wht: null },
    { sheet: "receipts", issued: 2, void: 0, total: "970.00", wht: "30.00" },
    { sheet: "bills", issued: 1, void: 0, total: "200.00", wht: null },
    { sheet: "vouchers", issued: 1, void: 0, total: "194.00", wht: "6.00" },
  ],
  wht_withheld_by_us: "6.00",
  wht_withheld_from_us: "30.00",
  gross_profit: { revenue: "1000.00", cogs: "600.00", gross_profit: "400.00" },
  inventory_value: "12345.00",
  inventory_unknown_quantity: unknown,
});
let data = pack();
const calls: unknown[] = [];
const exportRun = vi.fn();
vi.mock("@/lib/query/accounting-pack", () => ({
  useAccountingPack: (from: string, to: string, enabled: boolean) => {
    calls.push({ from, to, enabled });
    return { data, isLoading: false, isError: false, isFetching: false, error: undefined, refetch: vi.fn() };
  },
}));
vi.mock("@/lib/query/reports", () => ({ useReportExport: () => ({ running: false, run: exportRun }) }));

import { AccountingPackView } from "./accounting-pack-view";

beforeEach(() => {
  role = "admin";
  data = pack();
  calls.length = 0;
  exportRun.mockReset();
});

describe("accounting pack", () => {
  it("parses the backend summary and computes periods", () => {
    expect(accountingPackSchema.parse(pack()).documents[2].wht).toBe("30.00");
    expect(previousMonth("2026-03-15")).toEqual(["2026-02-01", "2026-02-28"]);
    expect(previousMonth("2026-01-04")).toEqual(["2025-12-01", "2025-12-31"]);
    expect(previousMonth("2024-03-01")).toEqual(["2024-02-01", "2024-02-29"]);
    expect(daysBetween("2025-01-01", "2026-01-01")).toBe(365);
  });

  it("defaults to last month, shows counts and totals, and exports the same period", async () => {
    render(<AccountingPackView />);
    expect(calls.at(-1)).toEqual({ from: "2026-02-01", to: "2026-02-28", enabled: true });
    const table = screen.getByRole("table");
    const invoices = within(table).getByRole("row", { name: /Sales invoices/ });
    expect(within(invoices).getByText("3")).toBeInTheDocument();
    expect(within(invoices).getByText("1")).toBeInTheDocument();
    expect(screen.getByText("WHT we withheld (we file it)")).toBeInTheDocument();
    expect(screen.queryByText(/have no known cost/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Last month" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Export Excel" }));
    expect(exportRun).toHaveBeenCalledWith("/api/bff/accounting-pack/export",
      { date_from: "2026-02-01", date_to: "2026-02-28" });
  });

  it("shows phones one card per document type with its total, counts and WHT (UI-QA-1)", () => {
    render(<AccountingPackView />);
    const cards = within(screen.getByRole("list", { name: /^Documents from/ })).getAllByRole("listitem");
    expect(cards).toHaveLength(5);
    expect(cards[0]).toHaveTextContent("Sales invoices");
    expect(cards[0]).toHaveTextContent("฿1,070.00");
    expect(cards[0]).toHaveTextContent("Issued 3 · Void 1");
    expect(cards[0]).not.toHaveTextContent("WHT");
    expect(cards[2]).toHaveTextContent("Receipts");
    expect(cards[2]).toHaveTextContent("Issued 2");
    expect(cards[2]).not.toHaveTextContent("Void");
    expect(cards[2]).toHaveTextContent("WHT ฿30.00");
  });

  it("blocks a range longer than a year", () => {
    render(<AccountingPackView />);
    // UI pack 3c: one range field; a typed complete range applies at once
    fireEvent.change(screen.getByLabelText("Date range"), { target: { value: "01/01/2025 – 28/02/2026" } });
    expect(screen.getByText("Choose a range of one year or less.")).toBeInTheDocument();
    expect(calls.at(-1)).toMatchObject({ enabled: false });
    expect(screen.getByRole("button", { name: "Export Excel" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Last month" }));
    expect(calls.at(-1)).toMatchObject({ from: "2026-02-01", enabled: true });
  });

  it("warns about stock without cost and hides the page from warehouse users", () => {
    data = pack("5182.000");
    const { unmount } = render(<AccountingPackView />);
    // UAT U14: grouped like every other quantity, not the raw "5182.000"
    expect(screen.getByText(/^5,182\.000 units on hand have no known cost/)).toBeInTheDocument();
    unmount();
    role = "warehouse";
    render(<AccountingPackView />);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(calls.at(-1)).toMatchObject({ enabled: false });
  });
});
