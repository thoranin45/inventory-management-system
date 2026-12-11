import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";

let role = "admin";
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role } }) }));

const useAuditLogs = vi.fn();
vi.mock("@/lib/query/audit", () => ({ useAuditLogs: (...a: unknown[]) => useAuditLogs(...a) }));

import { AuditView } from "./audit-view";

const ROWS = [
  { id: 3, username: "wc_admin", action: "SHIP_SALES_ORDER", table_name: "sales_orders", record_id: 63, description: "SO-000063 shipped", created_at: "2026-09-09T10:00:00" },
  { id: 2, username: "wc_wh", action: "SCAN_PICK", table_name: "sales_orders", record_id: 62, description: "Allocation 12; increment 1", created_at: "2026-09-09T09:00:00" },
  { id: 1, username: "wc_admin", action: "CREATE_PRODUCT", table_name: "products", record_id: 5, description: "Create Product: WH-X", created_at: "2026-09-08T08:00:00" },
];

beforeEach(() => {
  role = "admin";
  useAuditLogs.mockReset().mockReturnValue({ data: ROWS, isLoading: false, isFetching: false, isError: false, refetch: vi.fn() });
});

describe("AuditView", () => {
  it("shows Bangkok time for stamped rows and the labelled stored time for older rows (P11 B1)", () => {
    useAuditLogs.mockReturnValue({
      data: [
        { ...ROWS[0], recorded_at_utc: "2026-11-19T01:05:00Z" },
        { ...ROWS[1], recorded_at_utc: null },
      ],
      isLoading: false, isFetching: false, isError: false, refetch: vi.fn(),
    });
    render(<AuditView />);
    // the stamped row is grouped on its Bangkok day at 08:05; the older row keeps its stored clock
    const days = screen.getAllByTestId("audit-day");
    expect(within(days[0]).getByRole("heading", { level: 2 })).toHaveTextContent("Thursday 19 Nov 2026");
    expect(within(days[0]).getByText("08:05")).toBeInTheDocument();
    expect(within(days[1]).getByRole("heading", { level: 2 })).toHaveTextContent("Wednesday 09 Sep 2026");
    expect(within(days[1]).getByText("09:00")).toBeInTheDocument();
    expect(within(days[1]).getByText("(stored time)")).toBeInTheDocument();
  });

  it("renders the real (unpaginated) contract for an admin and says so", () => {
    render(<AuditView />);
    expect(screen.getByRole("heading", { name: "Audit log" })).toBeInTheDocument();
    expect(screen.getByText(/no server paging/i)).toBeInTheDocument();
    expect(screen.getByText("Ship sales order")).toBeInTheDocument();
    expect(screen.getByText("SO-000063 shipped")).toBeInTheDocument();
    expect(useAuditLogs).toHaveBeenCalledWith(true);
  });

  it("shows only non-sensitive fields — no password/token/JWT/authorization anywhere", () => {
    render(<AuditView />);
    expect(screen.queryByText(/password|hash|bearer|jwt|authorization|secret/i)).not.toBeInTheDocument();
  });

  it("hides everything from a warehouse user and does not call the endpoint", () => {
    role = "warehouse";
    render(<AuditView />);
    expect(screen.getByText(/admins only/i)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByTestId("audit-day")).not.toBeInTheDocument();
    expect(useAuditLogs).toHaveBeenCalledWith(false); // query disabled
  });

  it("surfaces an error with its Request ID and a retry", async () => {
    const refetch = vi.fn();
    useAuditLogs.mockReturnValue({
      data: undefined, isLoading: false, isFetching: false, isError: true,
      error: new ApiError({ status: 500, message: "boom", requestId: "req-audit-500" }), refetch,
    });
    render(<AuditView />);
    expect(screen.getByText("req-audit-500")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(refetch).toHaveBeenCalled();
  });

  it("shows adjustment reasons in descriptions as labels, not raw codes (UI-QA-1)", () => {
    useAuditLogs.mockReturnValue({
      data: [
        { id: 9, username: "wc_admin", action: "STOCK_ADJUST", table_name: "stock_transactions", record_id: 40,
          description: "Product 11; actor_id=1; before=10.000; after=7.500; reason=ADJ-000001: CYCLE_COUNT_VARIANCE", created_at: "2026-09-09T10:00:00" },
      ],
      isLoading: false, isFetching: false, isError: false, refetch: vi.fn(),
    });
    render(<AuditView />);
    expect(screen.getAllByText(/reason=ADJ-000001: Cycle count variance/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/CYCLE_COUNT_VARIANCE/)).not.toBeInTheDocument();
  });

  it("filters rows page-locally by the search box", async () => {
    render(<AuditView />);
    await userEvent.type(screen.getByLabelText(/search audit log/i), "product");
    await waitFor(() => expect(screen.queryByText("Ship sales order")).not.toBeInTheDocument());
    expect(screen.getByText("Create product")).toBeInTheDocument();
  });

  it("UI pack 3: groups events by day (today / yesterday named) with a colour group per kind", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T08:00:00Z")); // 15:00 in Bangkok
    try {
      useAuditLogs.mockReturnValue({
        data: [
          { id: 14, username: "system", action: "PASSWORD_SET_ON_SERVER", table_name: "users", record_id: 1, description: null, created_at: null, recorded_at_utc: "2026-12-10T08:44:00Z" },
          { id: 13, username: "wc_admin", action: "ISSUE_INVOICE", table_name: "invoices", record_id: 4, description: null, created_at: null, recorded_at_utc: "2026-12-09T20:27:00Z" },
          { id: 12, username: "wc_admin", action: "VOID_RECEIPT", table_name: "payment_receipts", record_id: 2, description: null, created_at: null, recorded_at_utc: "2026-12-08T17:30:00Z" },
          { id: 11, username: "wc_wh", action: "STOCK_IN", table_name: "stock_transactions", record_id: 9, description: null, created_at: null, recorded_at_utc: "2026-12-08T03:00:00Z" },
        ],
        isLoading: false, isFetching: false, isError: false, refetch: vi.fn(),
      });
      render(<AuditView />);
      const days = screen.getAllByTestId("audit-day");
      // 20:27Z on the 9th is 03:27 on the 10th in Bangkok, so "today" holds two events;
      // 17:30Z on the 8th is 00:30 on the 9th, so it falls on "yesterday"
      expect(days.map((d) => within(d).getByRole("heading", { level: 2 }).textContent)).toEqual([
        "Today · Thursday 10 Dec 20262 events",
        "Yesterday · Wednesday 09 Dec 20261 events",
        "Tuesday 08 Dec 20261 events",
      ]);
      expect(within(days[0]).getAllByRole("listitem").map((li) => li.getAttribute("data-kind"))).toEqual(["user", "issue"]);
      expect(within(days[1]).getByRole("listitem")).toHaveAttribute("data-kind", "void");
      expect(within(days[2]).getByRole("listitem")).toHaveAttribute("data-kind", "make");
      expect(within(days[0]).getAllByRole("listitem")[1]).toHaveTextContent("03:27");
    } finally {
      vi.useRealTimers();
    }
  });

  it("UI pack 3: the entry-type tabs narrow the timeline and show counts", async () => {
    useAuditLogs.mockReturnValue({
      data: [
        { id: 13, username: "wc_admin", action: "ISSUE_INVOICE", table_name: "invoices", record_id: 4, description: null, created_at: "2026-12-09T10:00:00" },
        { id: 12, username: "wc_admin", action: "VOID_RECEIPT", table_name: "payment_receipts", record_id: 2, description: null, created_at: "2026-12-09T09:00:00" },
        ...ROWS,
      ],
      isLoading: false, isFetching: false, isError: false, refetch: vi.fn(),
    });
    render(<AuditView />);
    const strip = screen.getByRole("tablist", { name: "Entry type" });
    expect(within(strip).getByRole("tab", { name: "All 5" })).toHaveAttribute("aria-selected", "true");
    await userEvent.click(within(strip).getByRole("tab", { name: "Void / delete 1" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByRole("listitem")).toHaveAttribute("data-kind", "void");
  });
});
