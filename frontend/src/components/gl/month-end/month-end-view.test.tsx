import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/errors";
import type { CloseCheck, FiscalYear } from "@/lib/api/schemas/gl";

const session = vi.hoisted(() => ({ role: "ADMIN" }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: session, logout: vi.fn() }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/business-date", async (original) => ({
  ...(await original<typeof import("@/lib/business-date")>()),
  businessToday: () => "2027-03-10",
}));
const state = vi.hoisted(() => ({ years: [] as unknown[], check: undefined as unknown }));
const run = vi.hoisted(() => ({ close: vi.fn(), recheck: vi.fn(), sheet: vi.fn() }));
const query = (data: unknown, refetch = vi.fn()) => ({ data, isLoading: false, isFetching: false, error: null, refetch });
vi.mock("@/lib/query/gl", () => ({
  useFiscalYears: () => query(state.years),
  useCloseCheck: () => query(state.check, run.recheck),
  useClosePeriod: () => ({ mutateAsync: run.close, isPending: false }),
  useGlAccounts: () => query([{ id: 2, code: "1103", name_th: "Bank", name_en: "Bank", is_money: true, is_active: true }]),
}));
vi.mock("@/lib/query/gl-reports", () => ({
  useBalanceSheet: (params: unknown) => {
    run.sheet(params);
    return query({ asset: { rows: [{ id: 2, amount: "1500.25" }] } });
  },
}));

import { MonthEndView } from "./month-end-view";

const JANUARY = { id: 1, start_date: "2027-01-01", end_date: "2027-01-31" };
const FEBRUARY = { id: 2, start_date: "2027-02-01", end_date: "2027-02-28" };
const MARCH = { id: 3, start_date: "2027-03-01", end_date: "2027-03-31" };
const months = (...status: ("OPEN" | "CLOSED")[]) => [{
  id: 1, name: "2027", start_date: "2027-01-01", end_date: "2027-12-31", has_entries: true,
  periods: [JANUARY, FEBRUARY, MARCH].map((p, i) => ({ ...p, period_no: i + 1, status: status[i] })),
}] as unknown as FiscalYear[];
const clean = (...periods: CloseCheck["periods"]): CloseCheck => ({ periods, problems: [], warnings: [] });

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  session.role = "ADMIN";
  state.years = months("OPEN", "OPEN", "OPEN");
  state.check = clean(JANUARY);
});

const step = (name: RegExp) => within(screen.getByRole("heading", { level: 3, name }).closest("li")!);
const closeButton = () => screen.getByRole("button", { name: "Close periods" });

describe("Month-end steps", () => {
  it("shows what the system found and keeps the button off while something must be fixed", async () => {
    state.check = {
      periods: [JANUARY, FEBRUARY],
      problems: [{ code: "WAITING", count: 2 }],
      warnings: [{ code: "NO_OPENING_BALANCES", count: 1 }, { code: "COST_MISSING", count: 3 }],
    } satisfies CloseCheck;
    render(<MonthEndView />);
    const documents = step(/Every document/);
    expect(documents.getByText("Fix before closing")).toBeInTheDocument();
    expect(documents.getByText("Documents that could not be posted: 2. Fix them first.")).toBeInTheDocument();
    expect(documents.getByRole("link")).toHaveAttribute("href", "/journal?tab=waiting");
    expect(step(/Opening balances/).getByRole("link")).toHaveAttribute("href", "/accounting-setup?tab=opening");
    expect(step(/cost of goods/).getByText(/unknown cost: 3/)).toBeInTheDocument();
    expect(screen.getByText("Periods to close: 2 (January 2027 – February 2027)")).toBeInTheDocument();
    expect(closeButton()).toBeDisabled();
    // only months that have ended can be chosen
    await userEvent.click(screen.getByRole("combobox"));
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual(["January 2027", "February 2027"]);
  });

  it("warns, without stopping, when posting is off", () => {
    state.check = { ...clean(JANUARY), warnings: [{ code: "POSTING_OFF", count: 1 }] };
    render(<MonthEndView />);
    expect(step(/Every document/).getByText("Worth a look")).toBeInTheDocument();
    expect(step(/Every document/).getByRole("link")).toHaveAttribute("href", "/accounting-setup?tab=posting");
    expect(closeButton()).toBeEnabled();
  });

  it("opens the reports of that month and shows the money at its end", () => {
    render(<MonthEndView />);
    expect(run.sheet).toHaveBeenCalledWith({ as_of: "2027-01-31" });
    expect(step(/money matches/).getByText("฿1,500.25")).toBeInTheDocument();
    expect(step(/Taxes/).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/accounting-reports?tab=vat&from=2027-01-01&to=2027-01-31",
      "/accounting-reports?tab=wht&from=2027-01-01&to=2027-01-31",
    ]);
  });

  it("remembers the ticks of each month in this browser and forgets them once it is closed", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<MonthEndView />);
    await user.click(screen.getByRole("checkbox", { name: "Checked: The money matches" }));
    unmount();
    render(<MonthEndView />);
    expect(screen.getByRole("checkbox", { name: "Checked: The money matches" })).toBeChecked();
    expect(screen.getByText(/^1 of 5 checked/)).toBeInTheDocument();
    expect(screen.getByText(/^Not checked yet: 4/)).toBeInTheDocument();

    // February has its own
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "February 2027" }));
    expect(screen.getByText(/^0 of 5 checked/)).toBeInTheDocument();
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "January 2027" }));

    run.close.mockImplementation(() => {
      state.years = months("CLOSED", "OPEN", "OPEN");
      return Promise.resolve({ periods: [JANUARY] });
    });
    await user.click(closeButton());
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Closed: January 2027"));
    expect(run.close).toHaveBeenCalledWith(1);
    expect(window.localStorage.getItem("akk_month_end")).toBe("{}");
  });

  it("says why closing was refused and looks again", async () => {
    run.close.mockRejectedValue(new ApiError({ kind: "conflict", status: 409, message: "The period can't be closed yet: WAITING (1)" }));
    render(<MonthEndView />);
    await userEvent.click(closeButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("The periods can't be closed yet.");
    expect(run.recheck).toHaveBeenCalled();
  });

  it("says when the next month can be closed, or that a year is needed first", () => {
    state.years = months("CLOSED", "CLOSED", "OPEN");
    const { unmount } = render(<MonthEndView />);
    expect(screen.getByText("March 2027 can be closed after 31/03/2027.")).toBeInTheDocument();
    unmount();
    state.years = [];
    render(<MonthEndView />);
    expect(screen.getByText("No fiscal year yet")).toBeInTheDocument();
  });

  it("is for admins", () => {
    session.role = "WAREHOUSE_STAFF";
    render(<MonthEndView />);
    expect(screen.getByText("Only an admin can close a month.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
