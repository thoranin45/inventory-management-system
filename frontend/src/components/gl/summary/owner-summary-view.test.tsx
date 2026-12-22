import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/errors";

const session = vi.hoisted(() => ({ role: "ADMIN" }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: session, logout: vi.fn() }) }));
vi.mock("@/lib/business-date", async (original) => ({
  ...(await original<typeof import("@/lib/business-date")>()),
  businessToday: () => "2027-01-10",
}));
const state = vi.hoisted(() => ({}) as Record<string, unknown>);
const asked = vi.hoisted(() => vi.fn());
const refetch = vi.hoisted(() => vi.fn());
const query = (name: string) => {
  const value = state[name];
  const error = value instanceof Error ? value : null;
  return { data: error ? undefined : value, isLoading: value === undefined, isFetching: false, error, refetch: () => refetch(name) };
};
vi.mock("@/lib/query/gl-reports", () => ({
  useProfitAndLoss: (params: { date_from: string; date_to: string }) => {
    asked("profit", params.date_from, params.date_to);
    return query(params.date_from === "2027-01-01" ? "month" : "lastMonth");
  },
  useBalanceSheet: (params: { as_of: string }) => {
    asked("balance", params.as_of);
    return query("balance");
  },
}));
vi.mock("@/lib/query/gl", () => ({ useGlAccounts: () => query("chart") }));
vi.mock("@/lib/query/payments", () => ({ useArAging: () => query("ar") }));
vi.mock("@/lib/query/payables", () => ({ useApAging: () => query("ap") }));

import { OwnerSummaryView } from "./owner-summary-view";

const BASIS = { posting_enabled: true, opening_balances: true, missing_documents: 0 };
const profit = (income: string, costs: string, net: string, year = net, basis = BASIS) => ({
  year_start: "2027-01-01", basis, net_profit: { period: net, year },
  revenue: { rows: [], total: { period: income, year: income } }, expense: { rows: [], total: { period: costs, year: costs } },
});
const account = (id: number, name: string, extra = {}) => ({ id, code: String(id), name_th: name, name_en: name, is_money: true, is_active: true, ...extra });
const balance = (amounts: Record<number, string>, basis = BASIS) => ({
  basis, asset: { rows: Object.entries(amounts).map(([id, amount]) => ({ id: Number(id), amount })), total: "0.00" },
});
const owed = (id: number, name: string, total: string, not_due: string, oldest: string | null) => ({
  customer_id: id, customer_name: name, supplier_id: id, supplier_name: name, total, not_due, oldest_due_date: oldest,
});
const aging = (total: string, not_due: string, n: number, rows: unknown[]) => ({ rows, totals: { total, not_due, invoice_count: n, bill_count: n } });

beforeEach(() => {
  session.role = "ADMIN";
  vi.clearAllMocks();
  Object.assign(state, {
    month: profit("1000.00", "1250.50", "-250.50", "-250.50"),
    lastMonth: profit("5000.00", "4000.00", "1000.00"),
    chart: [account(1, "Cash"), account(2, "Bank"), account(3, "Old bank", { is_active: false }), account(4, "Old bank with money", { is_active: false }), account(5, "Goods", { is_money: false })],
    balance: balance({ 1: "-20.00", 2: "1500.25", 4: "10.00", 5: "99999.00" }),
    ar: aging("700.00", "500.00", 3, [owed(7, "A & B", "600.00", "400.00", "2026-12-01"), owed(8, "Cee", "100.00", "100.00", "2027-02-01")]),
    ap: aging("0.00", "0.00", 0, []),
  });
});

const card = (name: string) => within(screen.getByRole("region", { name }));
const PROFIT = "How much profit did we make this month?";
const MONEY = "How much money is left?";

describe("Owner summary", () => {
  it("says loss in words, with last month in full and the year so far", () => {
    render(<OwnerSummaryView />);
    const profitCard = card(PROFIT);
    expect(profitCard.getByText("From 01/01/2027 to 10/01/2027")).toBeInTheDocument();
    expect(profitCard.getAllByText("Loss ฿250.50")).toHaveLength(2); // the answer and the year
    expect(profitCard.getByText("Profit ฿1,000.00")).toBeInTheDocument();
    expect(profitCard.getByText("฿1,250.50")).toBeInTheDocument();
    expect(asked).toHaveBeenCalledWith("profit", "2026-12-01", "2026-12-31");
    expect(asked).toHaveBeenCalledWith("balance", "2027-01-10");
    expect(screen.queryByText("These figures are not complete yet")).not.toBeInTheDocument();
  });

  it("adds up cash and bank accounts only, and points out one below zero", () => {
    render(<OwnerSummaryView />);
    const moneyCard = card(MONEY);
    expect(moneyCard.getByText("฿1,490.25")).toBeInTheDocument();
    expect(moneyCard.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Cash-฿20.00Below zero: money received or the opening balance may be missing.",
      "Bank฿1,500.25",
      "Old bank with money฿10.00",
    ]);
    expect(moneyCard.getByRole("link", { name: "Bank" })).toHaveAttribute("href", "/accounting-reports?tab=ledger&account=2");
  });

  it("names who owes us and what is late, and says when we owe nothing", () => {
    render(<OwnerSummaryView />);
    const ar = card("Who owes us?");
    expect(ar.getByText("฿700.00")).toBeInTheDocument();
    expect(ar.getByText("฿200.00 overdue")).toBeInTheDocument();
    expect(ar.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["A & B฿600.00฿200.00 overdue since 01/12/2026", "Cee฿100.00"]);
    expect(ar.getByRole("link", { name: "A & B" })).toHaveAttribute("href", "/invoices?status=OPEN&search=A%20%26%20B");
    expect(card("Whom do we owe?").getByText("We owe no supplier money.")).toBeInTheDocument();
  });

  it("names the five largest and counts the rest", () => {
    state.ap = aging("70.00", "70.00", 7, Array.from({ length: 7 }, (_, i) => owed(i + 1, `S${i + 1}`, "10.00", "10.00", null)));
    render(<OwnerSummaryView />);
    const items = card("Whom do we owe?").getAllByRole("listitem");
    expect(items).toHaveLength(6);
    expect(items[5]).toHaveTextContent("and 2 more");
    expect(card("Whom do we owe?").getByText(/7 bills · nothing overdue/)).toBeInTheDocument();
  });

  it("doesn't call an empty ledger zero profit or zero money", () => {
    const off = { posting_enabled: false, opening_balances: false, missing_documents: 0 };
    state.month = profit("0.00", "0.00", "0.00", "0.00", off);
    state.balance = balance({}, off);
    render(<OwnerSummaryView />);
    for (const name of [PROFIT, MONEY]) {
      expect(card(name).getByText("We can't tell yet, because nothing has been posted.")).toBeInTheDocument();
      expect(card(name).queryByText(/฿0\.00/)).not.toBeInTheDocument();
    }
    expect(screen.getByRole("link", { name: "Open accounting setup" })).toHaveAttribute("href", "/accounting-setup?tab=posting");
  });

  it("sends you to set up the cash and bank accounts when none is marked", () => {
    state.chart = [];
    render(<OwnerSummaryView />);
    expect(card(MONEY).getByText("No account is marked as cash or bank yet.")).toBeInTheDocument();
    expect(card(MONEY).getByRole("link")).toHaveAttribute("href", "/money");
  });

  it("keeps the other cards when one report fails, and retries only that one", async () => {
    state.balance = new ApiError({ status: 500, kind: "server", message: "Boom" });
    render(<OwnerSummaryView />);
    await userEvent.setup().click(card(MONEY).getByRole("button"));
    expect(refetch.mock.calls).toEqual([["balance"]]);
    expect(card("Who owes us?").getByText("฿700.00")).toBeInTheDocument();
  });

  it("is for admins and asks for nothing otherwise", () => {
    session.role = "WAREHOUSE_STAFF";
    render(<OwnerSummaryView />);
    expect(screen.getByText("Only an admin can see this page.")).toBeInTheDocument();
    expect(asked).not.toHaveBeenCalled();
  });
});
