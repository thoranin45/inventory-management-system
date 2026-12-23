import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AccountLedger, BalanceSheet, ProfitAndLoss, TrialBalance, VatReport, WhtReport } from "@/lib/api/schemas/gl-reports";

const session = vi.hoisted(() => ({ role: "ADMIN" }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: session, logout: vi.fn() }) }));
vi.mock("@/lib/business-date", async (original) => ({
  ...(await original<typeof import("@/lib/business-date")>()),
  businessToday: () => "2027-03-10",
}));
const nav = vi.hoisted(() => ({ search: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  usePathname: () => "/accounting-reports",
  useRouter: () => ({ replace: vi.fn(), push: nav.push }),
}));
const asked = vi.hoisted(() => vi.fn());
const answers = vi.hoisted(() => ({}) as Record<string, unknown>);
const query = (data: unknown) => ({ data, isLoading: false, isFetching: false, error: null, refetch: vi.fn() });
vi.mock("@/lib/query/gl-reports", () => {
  const report = (name: string) => (params: unknown) => {
    asked(name, params);
    return query(answers[name]);
  };
  return {
    useTrialBalance: report("trial"), useProfitAndLoss: report("profit"), useBalanceSheet: report("balance"),
    useAccountLedger: report("ledger"), useVatReport: report("vat"), useWhtReport: report("wht"),
  };
});
vi.mock("@/lib/query/gl", () => ({
  useFiscalYears: () => query([
    { id: 1, name: "2026", start_date: "2026-01-01", end_date: "2026-12-31", has_entries: true, periods: [] },
    { id: 2, name: "2027", start_date: "2027-01-01", end_date: "2027-12-31", has_entries: true, periods: [] },
  ]),
  useGlAccounts: () => query([
    { id: 1, code: "1100", name_th: "เงิน", name_en: "Money", is_group: true },
    { id: 2, code: "1103", name_th: "ธนาคาร", name_en: "Bank", is_group: false },
  ]),
}));
const exporter = vi.hoisted(() => ({ running: false, run: vi.fn() }));
vi.mock("@/lib/query/reports", () => ({ useReportExport: () => exporter }));
vi.mock("../journal-entry-drawer", () => ({ JournalEntryDrawer: ({ id }: { id: number | null }) => (id ? <p>Entry {id}</p> : null) }));
vi.mock("../manual-entry-drawer", () => ({ ManualEntryDrawer: () => null }));

import { AccountingReportsView } from "./accounting-reports-view";

const DATES = { date_from: "2027-03-01", date_to: "2027-03-10" };
const BASIS = { posting_enabled: true, opening_balances: true, missing_documents: 0 };
const account = (id: number, code: string, name: string, extra = {}) => ({
  id, code, name_th: name, name_en: name, account_type: "REVENUE" as const, level: 1, is_group: false, ...extra,
});
const profit = (basis = BASIS): ProfitAndLoss => ({
  ...DATES, year_start: "2027-01-01",
  revenue: {
    rows: [
      { ...account(10, "4100", "Sales group", { level: 0, is_group: true }), period: "100.00", year: "600.00" },
      { ...account(11, "4101", "Sales"), period: "100.00", year: "600.00" },
    ],
    total: { period: "100.00", year: "600.00" },
  },
  expense: { rows: [{ ...account(12, "5203", "Rent"), period: "130.00", year: "375.00" }], total: { period: "130.00", year: "375.00" } },
  gross_profit: { sales_code: "4100", cost_code: "5100", period: "40.00", year: "240.00" },
  net_profit: { period: "-30.00", year: "225.00" }, basis,
});
const trial: TrialBalance = {
  ...DATES,
  rows: [
    { ...account(2, "1103", "Bank"), brought_debit: "900.00", brought_credit: "0.00", debit: "0.00", credit: "15.00", closing_debit: "885.00", closing_credit: "0.00" },
    { ...account(3, "3001", "Capital"), brought_debit: "0.00", brought_credit: "700.00", debit: "15.00", credit: "0.00", closing_debit: "0.00", closing_credit: "685.00" },
  ],
  earlier_profit: { brought_debit: "0.00", brought_credit: "200.00", debit: "0.00", credit: "0.00", closing_debit: "0.00", closing_credit: "200.00" },
  totals: { brought_debit: "900.00", brought_credit: "900.00", debit: "15.00", credit: "15.00", closing_debit: "885.00", closing_credit: "885.00" },
  basis: BASIS,
};
const section = (total: string) => ({ rows: [], total });
const balance: BalanceSheet = {
  as_of: "2027-03-10", year_start: "2027-01-01", asset: section("1000.00"), liability: section("70.00"), equity: section("930.00"),
  earlier_profit: "0.00", current_profit: "225.00", liabilities_and_equity: "1000.00", basis: BASIS,
};
const ledger: AccountLedger = {
  account: account(2, "1103", "Bank"), ...DATES, brought: "10.00", debit: "0.00", credit: "15.00", closing: "-5.00",
  items: [{
    entry_id: 7, line_no: 2, entry_number: "JV-2027-0007", entry_date: "2027-03-05", source_type: "MANUAL", source_id: null,
    document_number: null, description: "March rent", reverses_entry_number: null, note: "shop", party: null, debit: "0.00", credit: "15.00", balance: "-5.00",
  }],
  pagination: { page: 1, page_size: 50, total_items: 1, total_pages: 1 },
};
const taxRow = { party: "Shop", tax_id: "0105536092641", branch: "00000", status: "ISSUED" as const };
const vat = (extra: Partial<VatReport> = {}): VatReport => ({
  ...DATES,
  sales: {
    rows: [
      { ...taxRow, date: "2027-03-02", kind: "INVOICE", id: 5, number: "INV-2027-0005", base: "100.00", vat: "7.00", refers_to: null },
      { ...taxRow, date: "2027-03-03", kind: "INVOICE", id: 4, number: "INV-2027-0004", base: "-50.00", vat: "-3.50", refers_to: null, status: "VOID_LATER" },
    ],
    total: { base: "50.00", vat: "3.50" }, in_ledger: { documents: "3.50", other: "0.00" },
  },
  purchases: { rows: [], total: { base: "0.00", vat: "0.00" }, in_ledger: null },
  not_claimable: { count: 2, vat: "14.00" }, payable: "3.50", ...extra,
});
const wht: WhtReport = {
  ...DATES,
  paid: {
    rows: [{ ...taxRow, date: "2027-03-02", id: 9, number: "PV-2027-0009", form: "PND53", document: "SB-1", base: "100.00", wht: "3.00", certificate: "C-1" }],
    total: { base: "100.00", wht: "3.00" },
    forms: { PND3: { base: "0.00", wht: "0.00" }, PND53: { base: "100.00", wht: "3.00" }, UNKNOWN: { base: "0.00", wht: "0.00" } },
  },
  received: { rows: [], total: { base: "0.00", wht: "0.00" } },
};

beforeEach(() => {
  vi.clearAllMocks();
  session.role = "ADMIN";
  nav.search = "";
  window.history.replaceState(null, "", "/accounting-reports");
  Object.assign(answers, { profit: profit(), trial, balance, ledger, vat: vat(), wht });
});
const lastUrl = (go: typeof nav.push) => new URL(go.mock.lastCall![0], "http://x").searchParams;
const row = (name: RegExp) => within(screen.getByRole("row", { name }));

describe("Accounting reports", () => {
  it("is for admins only", () => {
    session.role = "WAREHOUSE";
    render(<AccountingReportsView />);
    expect(screen.getByText("Only an admin can see the accounting reports.")).toBeInTheDocument();
    expect(asked).not.toHaveBeenCalled();
  });

  it("opens on this month's profit and loss and asks for that report only", async () => {
    render(<AccountingReportsView />);
    expect(asked.mock.calls.every(([name]) => name === "profit")).toBe(true);
    expect(asked).toHaveBeenLastCalledWith("profit", { date_from: "2027-03-01", date_to: "2027-03-10" });
    expect(row(/^Net profit/).getByText("-30.00")).toBeInTheDocument();
    expect(row(/^Gross profit/).getByText("Group 4100 less group 5100")).toBeInTheDocument();
    expect(screen.queryByText("These figures are not complete yet")).toBeNull();
    expect(screen.getByText(/have not been checked by an accountant/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Sales group/ })).toBeNull(); // a group has no ledger
    await userEvent.click(screen.getByRole("button", { name: "4101 Sales" }));
    expect(Object.fromEntries(lastUrl(nav.push))).toEqual({ tab: "ledger", account: "11" });
  });

  it("says what the figures are missing", () => {
    answers.profit = profit({ posting_enabled: false, opening_balances: false, missing_documents: 3 });
    render(<AccountingReportsView />);
    const note = within(screen.getByRole("status"));
    expect(note.getByText(/3 documents are not in the ledger yet/)).toBeInTheDocument();
    expect(note.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/accounting-setup?tab=posting", "/journal?tab=waiting", "/accounting-setup?tab=opening"]);
  });

  it("keeps the period in the address and exports it", async () => {
    nav.search = "tab=vat&from=2027-02-01&to=2027-02-28&page=3";
    render(<AccountingReportsView />);
    expect(asked).toHaveBeenLastCalledWith("vat", { date_from: "2027-02-01", date_to: "2027-02-28" });
    expect(screen.getByRole("button", { name: "Last month" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Export Excel" }));
    expect(exporter.run).toHaveBeenCalledWith("/api/bff/gl/reports/export", { date_from: "2027-02-01", date_to: "2027-02-28" });
    await userEvent.click(screen.getByRole("button", { name: "This fiscal year" }));
    expect(Object.fromEntries(new URLSearchParams(window.location.search))).toEqual({ tab: "vat", from: "2027-01-01", to: "2027-03-10" });
  });

  it("asks for one fiscal year at a time, except for the tax reports", () => {
    nav.search = "from=2026-12-01&to=2027-01-31";
    const { unmount } = render(<AccountingReportsView />);
    expect(screen.getByText("Choose a period inside one fiscal year")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export Excel" })).toBeDisabled();
    expect(asked).not.toHaveBeenCalled();
    unmount();
    nav.search += "&tab=wht";
    render(<AccountingReportsView />);
    expect(asked).toHaveBeenLastCalledWith("wht", { date_from: "2026-12-01", date_to: "2027-01-31" });
  });

  it("shows the trial balance with earlier profit and equal totals", () => {
    nav.search = "tab=trial";
    render(<AccountingReportsView />);
    const cells = (name: RegExp) => row(name).getAllByRole("cell").map((c) => c.textContent);
    expect(cells(/^1103 Bank/)).toEqual(["1103 Bank", "900.00", "", "", "15.00", "885.00", ""]);
    expect(cells(/^Profit of earlier years/)).toEqual(["Profit of earlier years", "", "200.00", "", "", "", "200.00"]);
    expect(cells(/^Total/)).toEqual(["900.00", "900.00", "15.00", "15.00", "885.00", "885.00"]);
    expect(screen.getByText("Debit and credit are the same.")).toBeInTheDocument();
    // the cards for a phone show one balance and its side
    expect(within(screen.getByRole("list", { name: /Trial balance/ })).getAllByRole("listitem")[1]).toHaveTextContent("685.00Cr");
  });

  it("shows the balance sheet at the end of the period", () => {
    nav.search = "tab=balance&from=2027-03-01&to=2027-03-10";
    render(<AccountingReportsView />);
    expect(asked).toHaveBeenLastCalledWith("balance", { as_of: "2027-03-10" });
    expect(row(/^Total assets/).getByText("1,000.00")).toBeInTheDocument();
    expect(row(/^Liabilities and equity/).getByText("1,000.00")).toBeInTheDocument();
    expect(row(/^Profit since/).getByText("225.00")).toBeInTheDocument();
    expect(screen.queryByText("Profit of earlier years")).toBeNull();
  });

  it("asks for an account, then shows its lines and opens an entry", async () => {
    nav.search = "tab=ledger";
    const { unmount } = render(<AccountingReportsView />);
    expect(screen.getByText(/^Pick one above/)).toBeInTheDocument();
    expect(asked).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("combobox", { name: "Account" }));
    expect(screen.queryByRole("option", { name: /Money/ })).toBeNull();
    await userEvent.click(screen.getByRole("option", { name: "1103 Bank" }));
    expect(new URLSearchParams(window.location.search).get("account")).toBe("2");
    unmount();

    nav.search = "tab=ledger&account=2&page=2";
    render(<AccountingReportsView />);
    expect(asked).toHaveBeenLastCalledWith("ledger", { account_id: 2, ...DATES, page: 2 });
    expect(screen.getAllByText("5.00").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Cr").length).toBeGreaterThan(0); // below zero is a credit balance
    await userEvent.click(screen.getByText("JV-2027-0007"));
    expect(screen.getByText("Entry 7")).toBeInTheDocument();
  });

  it("lists VAT documents, and says when the ledger holds something else", () => {
    nav.search = "tab=vat";
    const { unmount } = render(<AccountingReportsView />);
    expect(screen.getByRole("link", { name: "INV-2027-0005" })).toHaveAttribute("href", "/invoices?open=5");
    expect(screen.getAllByText("Voided later").length).toBeGreaterThan(0);
    expect(screen.getByText("VAT to pay")).toBeInTheDocument();
    expect(screen.getByText(/2 supplier bills with ฿14.00 VAT are not listed/)).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
    unmount();

    const report = vat({ payable: "-3.50" });
    report.sales.in_ledger = { documents: "0.00", other: "0.00" };
    report.purchases.in_ledger = { documents: "0.00", other: "9.00" };
    answers.vat = report;
    render(<AccountingReportsView />);
    expect(screen.getByText("VAT to claim back")).toBeInTheDocument();
    expect(screen.getByText("Sales VAT: documents say ฿3.50, the ledger says ฿0.00")).toBeInTheDocument();
    expect(screen.getByText("Purchase VAT: entries made by hand add ฿9.00")).toBeInTheDocument();
  });

  it("lists withholding tax by form", () => {
    nav.search = "tab=wht";
    render(<AccountingReportsView />);
    expect(screen.getByText("To remit, PND 53 (companies)")).toBeInTheDocument();
    expect(screen.queryByText("To remit, supplier has no tax ID")).toBeNull();
    expect(screen.getByRole("link", { name: "PV-2027-0009" })).toHaveAttribute("href", "/payment-vouchers?open=9");
    expect(screen.getAllByText("Certificate C-1").length).toBeGreaterThan(0);
    expect(screen.getByText("No tax withheld by customers in this period")).toBeInTheDocument();
  });
});
