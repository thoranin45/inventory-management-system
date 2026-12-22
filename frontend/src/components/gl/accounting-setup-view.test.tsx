import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";
import type { FiscalYear, GlAccount } from "@/lib/api/schemas/gl";

const me = vi.hoisted(() => ({ id: 1, username: "owner", role: "ADMIN", is_active: true, must_change_password: false }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me, logout: vi.fn() }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/business-date", async (original) => ({
  ...(await original<typeof import("@/lib/business-date")>()),
  businessToday: () => "2026-12-22",
}));

function account(id: number, code: string, name: string, extra: Partial<GlAccount> = {}): GlAccount {
  return {
    id,
    code,
    name_th: name,
    name_en: `${name} (en)`,
    account_type: "ASSET",
    parent_id: null,
    level: 0,
    is_group: false,
    is_active: true,
    is_money: false,
    description: null,
    has_entries: false,
    ...extra,
  };
}

// tree order, as the server sends it
const CHART = [
  account(1, "1000", "Assets", { is_group: true }),
  account(2, "1100", "Current", { is_group: true, parent_id: 1, level: 1 }),
  account(3, "1101", "Cash", { parent_id: 2, level: 2, has_entries: true }),
  account(4, "1102", "Petty", { parent_id: 2, level: 2, is_active: false }),
  account(5, "5000", "Expenses", { is_group: true, account_type: "EXPENSE" }),
];

function year(id: number, name: string, extra: Partial<FiscalYear> = {}): FiscalYear {
  return {
    id,
    name,
    start_date: `${name}-01-01`,
    end_date: `${name}-12-31`,
    has_entries: false,
    periods: [
      { id: id * 10 + 1, period_no: 1, start_date: `${name}-01-01`, end_date: `${name}-01-31`, status: "OPEN" },
      { id: id * 10 + 2, period_no: 2, start_date: `${name}-02-01`, end_date: `${name}-02-28`, status: "CLOSED" },
    ],
    ...extra,
  };
}

const accounts = vi.hoisted(() => ({ data: [] as unknown[], isLoading: false, error: null, refetch: vi.fn() }));
const years = vi.hoisted(() => ({ data: [] as unknown[], isLoading: false, error: null, refetch: vi.fn() }));
const run = vi.hoisted(() => ({
  install: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  createYear: vi.fn(),
  removeYear: vi.fn(),
}));
const mutation = (mutateAsync: unknown) => ({ mutateAsync, isPending: false });
vi.mock("@/lib/query/gl", () => ({
  useGlAccounts: () => accounts,
  useFiscalYears: () => years,
  useInstallChartTemplate: () => mutation(run.install),
  useCreateGlAccount: () => mutation(run.create),
  useUpdateGlAccount: () => mutation(run.update),
  useDeleteGlAccount: () => mutation(run.remove),
  useCreateFiscalYear: () => mutation(run.createYear),
  useDeleteFiscalYear: () => mutation(run.removeYear),
}));

import { AccountingSetupView } from "./accounting-setup-view";
import { filterChart, subtreeIds } from "./chart-of-accounts";

const refused = (message: string) => new ApiError({ kind: "conflict", status: 409, message, requestId: "req-1" });

beforeEach(() => {
  me.role = "ADMIN";
  accounts.data = CHART;
  years.data = [];
  for (const fn of [...Object.values(run), toast.success, toast.error]) fn.mockReset().mockResolvedValue({});
});

const row = (name: RegExp) => screen.getByRole("row", { name });
async function pick(rowName: RegExp, item: string) {
  await userEvent.click(within(row(rowName)).getByRole("button", { name: /^Actions for/ }));
  await userEvent.click(await screen.findByRole("menuitem", { name: item }));
}

describe("chart helpers", () => {
  it("keeps the groups above a match, and nothing else", () => {
    expect(filterChart(CHART, "all", "cash").map((a) => a.code)).toEqual(["1000", "1100", "1101"]);
    expect(filterChart(CHART, "EXPENSE", "").map((a) => a.code)).toEqual(["5000"]);
    expect(filterChart(CHART, "EXPENSE", "cash")).toEqual([]);
    expect(filterChart(CHART, "all", " ")).toHaveLength(5);
  });

  it("finds an account and everything inside it", () => {
    expect([...subtreeIds(CHART, CHART[0])]).toEqual([1, 2, 3, 4]);
    expect([...subtreeIds(CHART, CHART[2])]).toEqual([3]);
  });
});

describe("AccountingSetupView: chart of accounts", () => {
  it("is for admins", () => {
    me.role = "WAREHOUSE";
    render(<AccountingSetupView />);
    expect(screen.getByText("Admins only")).toBeInTheDocument();
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("offers the template on an empty chart and shows a refusal", async () => {
    accounts.data = [];
    run.install.mockRejectedValueOnce(refused("The chart of accounts already has accounts")).mockResolvedValueOnce(CHART);
    render(<AccountingSetupView />);
    await userEvent.click(screen.getByRole("button", { name: "Start from the template" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The chart already has accounts");
    await userEvent.click(screen.getByRole("button", { name: "Start from the template" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Chart created with 5 accounts"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("lists the tree with the accountant notice", () => {
    render(<AccountingSetupView />);
    expect(screen.getByText(/no accountant has checked it/)).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(CHART.length + 1);
    expect(row(/1102 Petty/)).toHaveTextContent("Off");
  });

  it("adds an account inside a group: the type comes from the group", async () => {
    render(<AccountingSetupView />);
    await pick(/1100 Current/, "Add an account inside");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("combobox", { name: /^Type/ })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByText("Enter a code")).toBeInTheDocument();
    expect(within(dialog).getByText("Enter the Thai name")).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText("Code"), "11A");
    await userEvent.type(within(dialog).getByLabelText("Thai name"), " เงินฝาก ");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByText("Use digits only, for example 1101 or 1101-01")).toBeInTheDocument();
    expect(run.create).not.toHaveBeenCalled();
    await userEvent.clear(within(dialog).getByLabelText("Code"));
    await userEvent.type(within(dialog).getByLabelText("Code"), "1103");
    run.create.mockRejectedValueOnce(refused("Account code already exists"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Another account already uses this code");
    await userEvent.click(screen.getByRole("switch", { name: /^Cash or bank account/ }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(run.create).toHaveBeenLastCalledWith({
      code: "1103",
      name_th: "เงินฝาก",
      name_en: null,
      description: null,
      account_type: "ASSET",
      parent_id: 2,
      is_group: false,
      is_money: true,
    });
  });

  it("locks the type and the group switch of an account in use, and keeps its status on save", async () => {
    render(<AccountingSetupView />);
    await pick(/1101 Cash/, "Edit");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("switch", { name: /^This is a group/ })).toBeDisabled();
    expect(within(dialog).getByRole("switch", { name: /^Cash or bank account/ })).toBeEnabled();
    await userEvent.type(within(dialog).getByLabelText("Thai name"), " 2");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(run.update).toHaveBeenCalled());
    expect(run.update.mock.calls[0][0]).toMatchObject({ id: 3, values: { name_th: "Cash 2", parent_id: 2, is_active: true } });
  });

  it("an account can't be moved into itself or into another type once in use", async () => {
    render(<AccountingSetupView />);
    await pick(/1100 Current/, "Edit");
    await userEvent.click(screen.getByRole("combobox", { name: /^Inside group/ }));
    const options = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(options).toEqual([expect.stringContaining("Not inside a group"), expect.stringContaining("1000")]);
  });

  it("turns an account off and on, and explains a refusal", async () => {
    render(<AccountingSetupView />);
    await pick(/1102 Petty/, "Turn on");
    expect(run.update.mock.calls[0][0]).toMatchObject({ id: 4, values: { code: "1102", is_active: true } });
    run.update.mockRejectedValueOnce(refused("Turn off the accounts inside this group first"));
    await pick(/1100 Current/, "Turn off");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Turn off the accounts inside this group first"));
  });

  it("deletes only what has no entries", async () => {
    render(<AccountingSetupView />);
    await userEvent.click(within(row(/1101 Cash/)).getByRole("button", { name: /^Actions for/ }));
    expect(await screen.findByRole("menuitem", { name: "Edit" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await pick(/1102 Petty/, "Delete");
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(run.remove).toHaveBeenCalledWith(4));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("AccountingSetupView: fiscal years", () => {
  const open = async () => {
    render(<AccountingSetupView />);
    await userEvent.click(screen.getByRole("tab", { name: "Fiscal years and periods" }));
  };

  it("adds the first year, starting this January", async () => {
    run.createYear.mockResolvedValue(year(1, "2026"));
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Add fiscal year" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/^From .*2026 to .*2026$/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Add fiscal year" }));
    await waitFor(() => expect(run.createYear).toHaveBeenCalledWith({ start_date: "2026-01-01", months: 12, name: null }));
    expect(toast.success).toHaveBeenCalledWith("Fiscal year 2026 added");
  });

  it("asks for the first day of a month", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Add fiscal year" }));
    const dialog = await screen.findByRole("dialog");
    const start = within(dialog).getByLabelText("First day");
    await userEvent.clear(start);
    await userEvent.type(start, "2026-01-15");
    await userEvent.tab();
    await userEvent.click(within(dialog).getByRole("button", { name: "Add fiscal year" }));
    expect(within(dialog).getByText("Pick the first day of a month")).toBeInTheDocument();
    expect(run.createYear).not.toHaveBeenCalled();
  });

  it("shows the periods, and lets only an unused first or last year go", async () => {
    years.data = [year(3, "2028", { has_entries: true }), year(2, "2027"), year(1, "2026")];
    await open();
    const newest = screen.getByRole("region", { name: "Fiscal year 2028" });
    expect(within(newest).getByText("Open")).toBeInTheDocument();
    expect(within(newest).getByText("Closed")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Delete fiscal year/ }).map((b) => b.textContent)).toEqual(["Delete fiscal year 2026"]);
    await userEvent.click(screen.getByRole("button", { name: "Delete fiscal year 2026" }));
    run.removeYear.mockRejectedValueOnce(refused("A fiscal year with journal entries can't be deleted"));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("This fiscal year has entries");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(run.removeYear).toHaveBeenCalledTimes(2));
  });
});
