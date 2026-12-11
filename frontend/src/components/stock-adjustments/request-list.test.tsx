import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const replace = vi.fn();
let search = "";
let role = "admin";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: replace }),
  usePathname: () => "/stock-adjustments",
  useSearchParams: () => new URLSearchParams(search),
}));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role } }) }));

const LIST_DATA = {
  items: [
    {
      id: 42, reference_number: "ADJ-000042", status: "PENDING",
      product_id: 5, warehouse_id: 1, location_id: 1,
      observed_quantity: "10.000", requested_quantity: "8.000",
      reason_code: "CYCLE_COUNT_VARIANCE", requested_by_user_id: 2,
      created_at: "2026-01-01T10:00:00Z",
    },
  ],
  pagination: { page: 1, page_size: 20, total_items: 1, total_pages: 1 },
};

const EMPTY = (total = 0) => ({
  items: [] as typeof LIST_DATA.items,
  pagination: { page: 1, page_size: 20, total_items: total, total_pages: total ? 1 : 0 },
});
// every list query (the page, the Pending count, the all-requests count) goes through here
let listFor: (q: Record<string, unknown>) => typeof LIST_DATA = () => LIST_DATA;

vi.mock("@/lib/query/stock-adjustment-requests", () => ({
  useStockAdjustmentRequests: (q: Record<string, unknown>) => ({
    data: listFor(q), isLoading: false, isFetching: false, isError: false, error: undefined, refetch: vi.fn(),
  }),
  useStockAdjustmentRequest: () => ({ data: undefined, isLoading: true, isError: false, error: undefined, refetch: vi.fn() }),
  useApproveStockAdjustmentRequest: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: undefined }),
  useRejectStockAdjustmentRequest: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: undefined }),
  useCancelStockAdjustmentRequest: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: undefined }),
}));

import { StockAdjustmentRequestList } from "./request-list";
import { LanguageProvider } from "@/lib/i18n/client";

beforeEach(() => {
  replace.mockReset();
  search = "";
  role = "admin";
  listFor = () => LIST_DATA;
  window.history.replaceState(null, "", "/stock-adjustments");
});

describe("StockAdjustmentRequestList", () => {
  it("renders a row per request with reference, observed/requested quantities and reason", () => {
    render(<StockAdjustmentRequestList />);
    expect(screen.getByText("ADJ-000042")).toBeInTheDocument();
    expect(screen.getByText("Cycle count variance")).toBeInTheDocument();
  });

  it("is one page for both roles, titled Stock Adjustments", () => {
    render(<StockAdjustmentRequestList />);
    expect(screen.getByRole("heading", { level: 1, name: "Stock Adjustments" })).toBeInTheDocument();
  });

  it("opens on the Pending tab (the approvals queue) for an admin", () => {
    render(<StockAdjustmentRequestList />);
    const tabs = screen.getByRole("tablist", { name: /status filter/i });
    const pendingTab = Array.from(tabs.querySelectorAll("button")).find((b) => b.textContent?.trim().startsWith("Pending"));
    expect(pendingTab).toHaveAttribute("aria-selected", "true");
  });

  it("opens on the All tab (their own requests) for a warehouse user", () => {
    role = "warehouse";
    render(<StockAdjustmentRequestList />);
    const tabs = screen.getByRole("tablist", { name: /status filter/i });
    const allTab = Array.from(tabs.querySelectorAll("button")).find((b) => b.textContent?.trim() === "All");
    expect(allTab).toHaveAttribute("aria-selected", "true");
  });

  it("offers a New request link regardless of role", () => {
    role = "warehouse";
    render(<StockAdjustmentRequestList />);
    expect(screen.getByRole("link", { name: /new request/i })).toBeInTheDocument();
  });
});

describe("StockAdjustmentRequestList — R4", () => {
  it("is translated: Thai filter tabs, reason and header", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    try {
      render(
        <LanguageProvider initialLocale="th">
          <StockAdjustmentRequestList />
        </LanguageProvider>,
      );
      expect(screen.getAllByText("รออนุมัติ").length).toBeGreaterThan(0);
      expect(screen.getByText("ทั้งหมด")).toBeInTheDocument();
      expect(screen.getByRole("heading", { level: 1, name: "ปรับปรุงยอดสต็อก" })).toBeInTheDocument();
      expect(screen.getAllByText("นับสต็อกไม่ตรง").length).toBeGreaterThan(0);
      expect(screen.getByRole("link", { name: "คำขอใหม่" })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows the observed → requested change with exact three-decimal quantities", () => {
    render(<StockAdjustmentRequestList />);
    expect(screen.getAllByText("10.000").length).toBeGreaterThan(0);
    expect(screen.getAllByText("8.000").length).toBeGreaterThan(0);
  });
});

describe("StockAdjustmentRequestList — one page with a Pending tab (UI pack 3)", () => {
  it("the Pending tab carries the number of requests awaiting approval", () => {
    listFor = (q) => (q.status === "PENDING" && q.page_size === 1 ? EMPTY(3) : LIST_DATA);
    render(<StockAdjustmentRequestList />);
    expect(screen.getByRole("tab", { name: "Pending 3" })).toHaveAttribute("aria-selected", "true");
    // the other tabs carry no number
    expect(screen.getByRole("tab", { name: "All" })).toBeInTheDocument();
  });

  it("a tab with nothing in it says so and offers the other requests", async () => {
    // nothing pending, five requests in all
    listFor = (q) => (q.status === "PENDING" ? EMPTY(0) : q.status === undefined && q.page_size === 1 ? EMPTY(5) : LIST_DATA);
    render(<StockAdjustmentRequestList />);
    expect(screen.getByRole("heading", { name: 'No "Pending" requests' })).toBeInTheDocument();
    expect(screen.getByText("There are 5 requests in other tabs")).toBeInTheDocument();
    screen.getByRole("button", { name: "View all" }).click();
    expect(replace).toHaveBeenCalled();
    expect(String(replace.mock.calls.at(-1)?.[0])).toContain("status=all");
  });

  it("with no requests at all, it explains the page and offers the first request", () => {
    role = "warehouse";
    listFor = () => EMPTY(0);
    render(<StockAdjustmentRequestList />);
    expect(screen.getByRole("heading", { name: "No stock adjustment requests yet" })).toBeInTheDocument();
    // one link in the header, one in the empty state
    expect(screen.getAllByRole("link", { name: /new request/i })).toHaveLength(2);
  });
});
