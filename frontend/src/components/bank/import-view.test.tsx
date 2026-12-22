import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api/errors";
import type { BankAccount, StatementLayout, StatementPreview, StatementResult } from "@/lib/api/schemas/bank";

const nav = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(nav.search) }));
const me = vi.hoisted(() => ({ id: 1, username: "owner", role: "ADMIN" }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me, logout: vi.fn() }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const state = vi.hoisted(() => ({ accounts: [] as unknown[], files: [] as unknown[] }));
const run = vi.hoisted(() => ({ preview: vi.fn(), save: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/query/bank", async () => {
  const { useMutation } = await import("@tanstack/react-query");
  const query = (data: unknown) => ({ data, isLoading: false, error: null, refetch: vi.fn() });
  return {
    useBankAccounts: (enabled: boolean) => query(enabled ? state.accounts : undefined),
    useBankStatements: () => query(state.files),
    usePreviewStatement: () => useMutation({ mutationFn: run.preview }),
    useImportStatement: () => useMutation({ mutationFn: run.save }),
    useRemoveStatement: () => ({ mutateAsync: run.remove, isPending: false }),
    useSaveBankAccount: () => ({ mutateAsync: vi.fn(), isPending: false }),
  };
});
vi.mock("@/lib/query/gl", () => ({ useGlAccounts: () => ({ data: [] }) }));

import { StatementImportView } from "./import-view";

const ACCOUNT: BankAccount = {
  id: 1, name: "KBank", number_tail: "1234", gl_account_id: null, gl_account_code: null, gl_account_name_th: null, gl_account_name_en: null,
  is_active: true, has_layout: false, open_count: 0, transaction_count: 0, last_day: null,
};
// the bank left two empty columns to the right
const HEAD = [["Statement"], ["Date", "Details", "Out", "In", "Balance"], ["20/12/2026", "FEE", "15.00", "", "985.00"]].map((row) => [...row, ...Array<string>(7 - row.length).fill("")]);
const LAYOUT: StatementLayout = { header_row: 2, date: 0, time: null, money_in: 3, money_out: 2, amount: null, side: null, balance: 4, description: [1] };
const RESULT: StatementResult = {
  rows_new: 2, rows_known: 1, count_in: 1, total_in: "950.00", count_out: 1, total_out: "15.00", first_date: "2026-12-19", last_date: "2026-12-20",
  sample: [
    { row: 3, day: "2026-12-20", clock: "09:15:00", direction: "OUT", amount: "15.00", balance: "985.00", description: "FEE" },
    { row: 4, day: "2026-12-19", clock: null, direction: "IN", amount: "950.00", balance: "1000.00", description: "" },
  ],
  problem_count: 0, problems: [], skipped_count: 1, skipped: [{ row: 9, text: "Total" }],
  balance_check: { checked: 1, breaks: 0, rows: [], newest_first: true },
};
const preview = (result: Partial<StatementResult> | null = {}, over: Partial<StatementPreview> = {}): StatementPreview => ({
  error: null, row_count: 9, head: HEAD, layout: LAYOUT, layout_source: "GUESSED", columns: [], result: result && { ...RESULT, ...result }, ...over,
});
const failed = (code: string): StatementPreview => ({ error: { code, message: code }, row_count: 0, head: [], layout: null, layout_source: null, columns: [], result: null });

const show = () => {
  const user = userEvent.setup();
  render(<QueryClientProvider client={new QueryClient()}><StatementImportView /></QueryClientProvider>);
  return user;
};
const FILE = new File(["x"], "dec.csv", { type: "text/csv" });
const choose = (user: ReturnType<typeof userEvent.setup>) => user.upload(screen.getByLabelText(/^(Choose statement file|Choose another file)/), FILE);
const importButton = (name = "Import 2 transactions") => screen.findByRole("button", { name });
const pick = async (user: ReturnType<typeof userEvent.setup>, name: string, option: string | RegExp) => {
  await user.click(screen.getByRole("combobox", { name }));
  await user.click(await screen.findByRole("option", { name: option }));
};

beforeEach(() => {
  me.role = "ADMIN";
  nav.search = "";
  state.accounts = [ACCOUNT];
  state.files = [];
  vi.resetAllMocks();
  run.preview.mockResolvedValue(preview());
  run.save.mockResolvedValue({ statement_id: 7, rows_new: 2, rows_known: 1, matched: 1 });
});

describe("importing a bank statement", () => {
  it("is for admins only", () => {
    me.role = "WAREHOUSE";
    show();
    expect(screen.getByText("Only admins can see bank transactions.")).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Choose statement file/)).not.toBeInTheDocument();
  });

  it("shows what was read, then imports with the same columns", async () => {
    const user = show();
    await choose(user);
    const button = await importButton();
    expect(run.preview.mock.calls[0][0]).toEqual({ accountId: 1, file: FILE, layout: null });
    const sample = screen.getByRole("table", { name: "The first transactions in the file" });
    expect(within(sample).getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell").map((c) => c.textContent?.trim()))).toEqual([
      ["20/12/2026 09:15", "FEE", "", "15.00", "985.00"],
      ["19/12/2026", "(no text)", "950.00", "", "1,000.00"],
    ]);
    expect(screen.getByText("2 new · 1 already here")).toBeInTheDocument();
    expect(screen.getByText(/^Every balance follows/)).toBeInTheDocument();
    expect(screen.getByText("Row 9: Total")).toBeInTheDocument();
    // the columns were found, so they stay out of the way
    expect(screen.queryByRole("combobox", { name: "Date" })).not.toBeInTheDocument();
    await user.click(button);
    expect(await screen.findByText("Imported 2 transactions")).toBeInTheDocument();
    expect(run.save.mock.calls[0][0]).toEqual({ accountId: 1, file: FILE, layout: LAYOUT });
    expect(screen.getByText("1 were matched with documents you already have.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See what is left to match" })).toHaveAttribute("href", "/bank?account=1");
    await user.click(screen.getByRole("button", { name: "Import another file" }));
    expect(screen.getByLabelText(/^Choose statement file/)).toBeInTheDocument();
  });

  it("asks for the columns when it can't find them, and reads again once there is enough", async () => {
    run.preview.mockResolvedValueOnce(preview(null, { layout: null, layout_source: null }));
    const user = show();
    await choose(user);
    expect(await screen.findByText(/^The column names were not found/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import statement" })).toBeDisabled();
    await pick(user, "Row with the column names", /Date · Details/);
    await pick(user, "Date", /Date/);
    expect(run.preview).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("radio", { name: "All in one column" }));
    await pick(user, "Amount", /Out/);
    await importButton();
    expect(run.preview.mock.calls[1][0].layout).toEqual({ ...LAYOUT, money_in: null, money_out: null, amount: 2, balance: null, description: [] });
    expect(screen.getAllByRole("checkbox")).toHaveLength(5);
    await user.click(screen.getByRole("checkbox", { name: /Details/ }));
    await waitFor(() => expect(run.preview).toHaveBeenCalledTimes(3));
    expect(run.preview.mock.calls[2][0].layout.description).toEqual([1]);
  });

  it("keeps the columns on screen when a choice doesn't work", async () => {
    const user = show();
    await choose(user);
    await importButton();
    await user.click(screen.getByRole("button", { name: "Change columns" }));
    run.preview.mockResolvedValueOnce(failed("bad_layout"));
    await pick(user, "Money in", /Out/);
    expect(await screen.findByText(/^These columns don't work together/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import statement" })).toBeDisabled();
    await pick(user, "Money in", /In/);
    expect(await importButton()).toBeEnabled();
  });

  it("wants a look when the balance doesn't follow", async () => {
    run.preview.mockResolvedValue(preview({ balance_check: { checked: 5, breaks: 2, rows: [4, 7], newest_first: false } }));
    const user = show();
    await choose(user);
    const button = await importButton();
    expect(screen.getByText("The balance does not follow at 2 of 5 places")).toBeInTheDocument();
    expect(button).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "I have checked; import it like this" }));
    expect(button).toBeEnabled();
  });

  it("imports nothing while a row can't be read", async () => {
    run.preview.mockResolvedValue(preview({ problem_count: 21, problems: [{ row: 6, code: "bad_amount", text: "1,2,3" }] }));
    const user = show();
    await choose(user);
    expect(await importButton()).toBeDisabled();
    expect(screen.getByText("Row 6: Unclear amount (1,2,3)")).toBeInTheDocument();
    expect(screen.getByText("and 20 more")).toBeInTheDocument();
  });

  it("says when everything is already here, and when the balance can't be checked", async () => {
    run.preview.mockResolvedValue(preview({ rows_new: 0, rows_known: 3, balance_check: null }));
    const user = show();
    await choose(user);
    expect(await screen.findByText(/^Everything in this file is already here/)).toBeInTheDocument();
    expect(screen.getByText("The balance can't be checked")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import statement" })).toBeDisabled();
  });

  it("tells a PDF from a broken file", async () => {
    run.preview.mockResolvedValue(failed("is_pdf"));
    const user = show();
    await choose(user);
    expect(await screen.findByText(/^This is a PDF/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Import statement" })).not.toBeInTheDocument();
  });

  it("explains a refused import and lets the user try again", async () => {
    run.save.mockRejectedValue(new ApiError({ message: "This bank account is turned off", status: 409 }));
    const user = show();
    await choose(user);
    await user.click(await importButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("This bank account is turned off");
    expect(await importButton()).toBeEnabled();
  });

  it("starts on the account of the link and leaves out accounts that are off", async () => {
    state.accounts = [ACCOUNT, { ...ACCOUNT, id: 2, name: "SCB", number_tail: null }, { ...ACCOUNT, id: 3, name: "Old", is_active: false }];
    nav.search = "account=2";
    const user = show();
    const select = screen.getByRole("combobox", { name: "Bank account" });
    expect(select).toHaveTextContent("SCB");
    await user.click(select);
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual(["KBank …1234", "SCB"]);
  });

  it("removes what a wrong file brought in, and says when it can't", async () => {
    state.files = [{ id: 7, file_name: "dec.csv", rows_new: 2, rows_known: 0, first_date: "2026-12-19", last_date: "2026-12-20", created_at: "2026-12-22T01:00:00Z", created_by: "owner", resolved_count: 1 }];
    run.remove.mockRejectedValueOnce(new ApiError({ message: "1 of its transactions are matched or ignored. Reopen them first", status: 409 }));
    const user = show();
    await user.click(screen.getByRole("button", { name: "Remove the transactions of dec.csv" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("1 transactions of this file are matched or dealt with");
    run.remove.mockResolvedValue({ id: 7, removed: 2 });
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Removed"));
  });
});
