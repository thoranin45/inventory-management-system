import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";
import type { AccountType, GlAccount, QuickEntry } from "@/lib/api/schemas/gl";

const me = vi.hoisted(() => ({ id: 1, username: "owner", role: "ADMIN", is_active: true, must_change_password: false }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me, logout: vi.fn() }) }));
const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/money",
  useRouter: () => ({ replace: vi.fn(), push: nav.push }),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/business-date", async (original) => ({
  ...(await original<typeof import("@/lib/business-date")>()),
  businessToday: () => "2026-12-22",
}));

const state = vi.hoisted(() => ({ chart: [] as unknown[], entries: [] as unknown[], recent: [] as unknown[], suggested: false }));
const run = vi.hoisted(() => ({ attach: vi.fn(), post: vi.fn(), save: vi.fn(), remove: vi.fn(), suggest: vi.fn(), journal: vi.fn() }));
const query = (data: unknown) => ({ data, isLoading: false, isFetching: false, error: null, refetch: vi.fn() });
const mutation = (mutateAsync: unknown) => ({ mutateAsync, isPending: false });
vi.mock("@/lib/query/attachments", () => ({
  useAttachFiles: () => mutation(run.attach),
  readSlip: async () => ({ slip: null, also_on: [] }),
}));
vi.mock("@/lib/query/gl", () => ({
  useGlAccounts: () => query(state.chart),
  useQuickEntries: () => query(state.entries),
  useJournalEntries: (q: unknown) => {
    run.journal(q);
    return query({ items: state.recent, pagination: { page: 1, page_size: 10, total_items: state.recent.length, total_pages: 1 } });
  },
  usePostManualEntry: () => mutation(run.post),
  useSaveQuickEntry: () => mutation(run.save),
  useDeleteQuickEntry: () => mutation(run.remove),
  useAddSuggestedQuickEntries: () => ({ mutate: run.suggest, mutateAsync: run.suggest, isPending: false, isSuccess: state.suggested, error: null }),
}));

import { QuickEntries } from "../quick-entries";
import { MoneyView } from "./money-view";
import { entriesOf, linesFor } from "./quick-entry-model";

function account(id: number, code: string, name: string, extra: Partial<GlAccount> = {}): GlAccount {
  return {
    id, code, name_th: name, name_en: name, account_type: "ASSET", parent_id: null, level: 0, is_group: false,
    is_active: true, is_money: false, description: null, has_entries: false, ...extra,
  };
}
const quick = (id: number, direction: QuickEntry["direction"], name: string, code: string, type: AccountType): QuickEntry => ({
  id, direction, name_th: name, name_en: name, account_id: Number(code), account_code: code, account_name_th: `Account ${code}`,
  account_name_en: `Account ${code}`, account_type: type,
});
const CASH = account(1101, "1101", "Cash", { is_money: true });
const BANK = account(1103, "1103", "Bank", { is_money: true });
const RENT = account(5203, "5203", "Rent", { account_type: "EXPENSE" });
const QUICK = [
  quick(1, "PAY", "Buy a vehicle", "1205", "ASSET"),
  quick(2, "PAY", "Pay rent", "5203", "EXPENSE"),
  quick(3, "RECEIVE", "Receive interest", "4201", "REVENUE"),
];

beforeEach(() => {
  me.role = "ADMIN";
  state.chart = [CASH, BANK, account(1104, "1104", "Closed bank", { is_money: true, is_active: false }), RENT, account(4201, "4201", "Interest", { account_type: "REVENUE" })];
  state.entries = QUICK;
  state.recent = [];
  state.suggested = false;
  vi.clearAllMocks();
  run.post.mockResolvedValue({ id: 9, entry_number: "JV-2026-0022" });
  run.save.mockResolvedValue(QUICK);
  run.remove.mockResolvedValue([]);
});

async function choose(user: ReturnType<typeof userEvent.setup>, name: RegExp | string, option: string) {
  await user.click(screen.getByRole("combobox", { name }));
  await user.click(await screen.findByRole("option", { name: option }));
}
const save = () => screen.getByRole("button", { name: "Save" });
const posted = (call = 0) => run.post.mock.calls[call][0] as { key: string; values: { description: string; entry_date: string; lines: { account_id: number; debit: string; credit: string }[] } };
const sides = (call = 0) => posted(call).values.lines.map((l) => [l.account_id, l.debit, l.credit]);

describe("quick entry model", () => {
  it("debits what the money went to and credits where it came from", () => {
    const pairs = (tab: "PAY" | "RECEIVE" | "MOVE") => linesFor(tab, 1, 2, "5.00").map((l) => [l.account_id, l.debit, l.credit]);
    expect(pairs("PAY")).toEqual([[2, "5.00", "0.00"], [1, "0.00", "5.00"]]);
    expect(pairs("RECEIVE")).toEqual([[1, "5.00", "0.00"], [2, "0.00", "5.00"]]);
    expect(pairs("MOVE")).toEqual([[2, "5.00", "0.00"], [1, "0.00", "5.00"]]);
  });

  it("lists costs before loans and equipment", () => {
    expect(entriesOf(QUICK, "PAY").map((e) => e.name_th)).toEqual(["Pay rent", "Buy a vehicle"]);
  });
});

describe("Money in and out", () => {
  it("pays rent from the bank without asking for debit and credit", async () => {
    const user = userEvent.setup();
    render(<MoneyView />);
    expect(screen.queryByText("Closed bank")).not.toBeInTheDocument();
    await choose(user, "What was it for?", "Pay rent");
    await user.type(screen.getByLabelText("Amount (baht)"), "12,500.5");
    await user.click(screen.getByRole("radio", { name: "Bank" }));
    await user.type(screen.getByLabelText("Note (optional)"), " December ");
    const summary = screen.getByTestId("money-summary");
    expect(summary).toHaveTextContent("Pay rent: ฿12,500.50 from Bank on 22/12/2026");
    expect(within(summary).getAllByRole("listitem", { hidden: true }).map((li) => li.textContent)).toEqual([
      "Debit 5203 Rent12,500.50",
      "Credit 1103 Bank12,500.50",
    ]);
    await user.click(save());
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Saved: Pay rent, ฿12,500.50"));
    expect(posted().values).toMatchObject({ entry_date: "2026-12-22", description: "Pay rent · December" });
    expect(sides()).toEqual([[5203, "12500.50", "0.00"], [1103, "0.00", "12500.50"]]);
    // ready for the next one: same account and date, another key
    expect(screen.getByLabelText("Amount (baht)")).toHaveValue("");
    expect(screen.getByRole("radio", { name: "Bank" })).toBeChecked();
    await choose(user, "What was it for?", "Buy a vehicle");
    await user.type(screen.getByLabelText("Amount (baht)"), "1");
    await user.click(save());
    await waitFor(() => expect(run.post).toHaveBeenCalledTimes(2));
    expect(posted(1).key).not.toBe(posted(0).key);
  });

  it("attaches the photo of the bill to the saved entry; a refused file does not undo the entry", async () => {
    const user = userEvent.setup();
    const photo = new File(["x"], "electricity.jpg", { type: "image/jpeg" });
    const wrong = new File(["x"], "other.jpg", { type: "image/jpeg" });
    run.attach.mockResolvedValueOnce({ added: [], refused: [{ name: "electricity.jpg", error: new ApiError({ status: 422, message: "The photo has too many pixels" }) }] });
    render(<MoneyView />);
    const files = screen.getByRole("group", { name: "Photo or file of the bill (optional)" });
    await user.upload(within(files).getByLabelText(/Drop files here/), [wrong, photo]);
    await user.click(within(files).getByRole("button", { name: "Leave out other.jpg" }));
    await choose(user, "What was it for?", "Pay rent");
    await user.type(screen.getByLabelText("Amount (baht)"), "100");
    await user.click(screen.getByRole("radio", { name: "Bank" }));
    await user.click(save());
    await waitFor(() => expect(run.attach).toHaveBeenCalledWith({ type: "JOURNAL_ENTRY", id: 9, files: [photo] }));
    expect(toast.success).toHaveBeenCalledWith("Saved: Pay rent, ฿100.00");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Saved, but a file was not attached", expect.objectContaining({
      description: "electricity.jpg: The photo has too many pixels. Take it again or make it smaller first. Open the document and attach it again.",
    })));
    expect(screen.getByLabelText("Amount (baht)")).toHaveValue("");
    expect(within(files).queryByText("electricity.jpg")).not.toBeInTheDocument();
  });

  it("receives money, and moves it between two different accounts", async () => {
    const user = userEvent.setup();
    render(<MoneyView />);
    await user.click(screen.getByRole("tab", { name: "Money in" }));
    await choose(user, "Where did it come from?", "Receive interest");
    await user.type(screen.getByLabelText("Amount (baht)"), "20");
    await user.click(within(screen.getByRole("group", { name: "Paid into" })).getByRole("radio", { name: "Bank" }));
    await user.click(save());
    await waitFor(() => expect(sides()).toEqual([[1103, "20.00", "0.00"], [4201, "0.00", "20.00"]]));

    await user.click(screen.getByRole("tab", { name: "Move money" }));
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Amount (baht)"), "300");
    const to = screen.getByRole("group", { name: "Move to" });
    await user.click(within(to).getByRole("radio", { name: "Bank" }));
    await user.click(save());
    expect(await screen.findByText("Choose a different account from the first one")).toBeInTheDocument();
    expect(run.post).toHaveBeenCalledTimes(1);
    await user.click(within(to).getByRole("radio", { name: "Cash" }));
    await user.click(save());
    await waitFor(() => expect(sides(1)).toEqual([[1101, "300.00", "0.00"], [1103, "0.00", "300.00"]]));
    expect(posted(1).values.description).toBe("Move money");
  });

  it("says what is missing, and why the server refused; a retry keeps its key", async () => {
    const user = userEvent.setup();
    run.post.mockRejectedValueOnce(new ApiError({ kind: "conflict", status: 409, message: "The accounting period 2026-11 is closed" }));
    render(<MoneyView />);
    await user.click(save());
    for (const text of ["Choose what it was for", "Enter the amount", "Choose an account"]) expect(screen.getByText(text)).toBeInTheDocument();
    expect(run.post).not.toHaveBeenCalled();
    await choose(user, "What was it for?", "Pay rent");
    await user.type(screen.getByLabelText("Amount (baht)"), "1.234");
    expect(screen.getByText(/amount is not valid|2 decimals|decimal/i)).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Amount (baht)"));
    await user.type(screen.getByLabelText("Amount (baht)"), "10");
    await user.click(screen.getByRole("radio", { name: "Cash" }));
    await user.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent(/period/i);
    expect(screen.getByLabelText("Amount (baht)")).toHaveValue("10");
    await user.click(save());
    await waitFor(() => expect(run.post).toHaveBeenCalledTimes(2));
    expect(posted(1).key).toBe(posted(0).key);
  });

  it("points to the documents that already record the money", async () => {
    const user = userEvent.setup();
    render(<MoneyView />);
    expect(screen.getByRole("link", { name: "Supplier bills" })).toHaveAttribute("href", "/supplier-bills");
    expect(screen.getByRole("link", { name: "Payment vouchers" })).toHaveAttribute("href", "/payment-vouchers");
    await user.click(screen.getByRole("tab", { name: "Money in" }));
    expect(screen.getByRole("link", { name: "Receipts" })).toHaveAttribute("href", "/payment-receipts");
  });

  it("offers the suggested entries first, then the setup page", async () => {
    const user = userEvent.setup();
    state.chart = [RENT];
    const { rerender } = render(<MoneyView />);
    await user.click(screen.getByRole("button", { name: "Add suggested entries" }));
    expect(run.suggest).toHaveBeenCalledTimes(1);
    state.suggested = true;
    rerender(<MoneyView />);
    expect(screen.getByRole("link", { name: "Go to the list" })).toHaveAttribute("href", "/accounting-setup?tab=everyday");
    state.chart = [];
    rerender(<MoneyView />);
    expect(screen.getByRole("link", { name: "Go to the chart of accounts" })).toHaveAttribute("href", "/accounting-setup");
  });

  it("is for admins only", () => {
    me.role = "WAREHOUSE";
    render(<MoneyView />);
    expect(screen.getByText("Only admins can record money in and out.")).toBeInTheDocument();
    expect(run.journal).not.toHaveBeenCalled();
  });
});

describe("the list behind it", () => {
  it("adds, changes and deletes a line", async () => {
    const user = userEvent.setup();
    render(<QuickEntries />);
    expect(screen.getByText("1101 Cash, 1103 Bank")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add an entry" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(run.save).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText("Name (Thai)"), "จ่ายค่าประกันภัย");
    await user.click(within(dialog).getByRole("combobox", { name: "Account" }));
    expect(screen.queryByRole("option", { name: /Cash/ })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("option", { name: /Rent/ }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(run.save).toHaveBeenCalledWith({
      id: null, values: { direction: "PAY", name_th: "จ่ายค่าประกันภัย", name_en: null, account_id: 5203 },
    }));

    await user.click(screen.getAllByRole("button", { name: "Edit Pay rent" })[0]);
    const edit = await screen.findByRole("dialog");
    await user.clear(within(edit).getByLabelText("Name (English)"));
    await user.click(within(edit).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(run.save).toHaveBeenLastCalledWith({
      id: 2, values: { direction: "PAY", name_th: "Pay rent", name_en: null, account_id: 5203 },
    }));

    await user.click(screen.getAllByRole("button", { name: "Delete Pay rent" })[0]);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(run.remove).toHaveBeenCalledWith(2));
  });

  it("says how many suggestions were added", async () => {
    const user = userEvent.setup();
    run.suggest.mockResolvedValueOnce([...QUICK, quick(4, "PAY", "x", "5204", "EXPENSE")]).mockResolvedValueOnce(QUICK);
    render(<QuickEntries />);
    const button = screen.getByRole("button", { name: "Add suggested entries" });
    await user.click(button);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("1 entries added"));
    await user.click(button);
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith("All suggested entries are already here"));
  });
});
