import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/errors";
import type { CloseCheck, FiscalYear, GlAccount, GlPosting, JournalEntryDetail, PostingSetup } from "@/lib/api/schemas/gl";

vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role: "ADMIN" }, logout: vi.fn() }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/business-date", async (original) => ({
  ...(await original<typeof import("@/lib/business-date")>()),
  businessToday: () => "2027-03-10",
}));
const nav = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  usePathname: () => "/journal",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
const state = vi.hoisted(() => ({
  setup: undefined as unknown,
  years: [] as unknown[],
  entries: {} as Record<number, unknown>,
  postings: [] as unknown[],
  opening: undefined as unknown,
  suggestion: undefined as unknown,
  check: undefined as unknown,
}));
const run = vi.hoisted(() => ({
  post: vi.fn(), reverse: vi.fn(), save: vi.fn(), suggest: vi.fn(), remove: vi.fn(), close: vi.fn(), reopen: vi.fn(), move: vi.fn(),
}));
const query = (data: unknown) => ({ data, isLoading: false, isFetching: false, error: null, refetch: vi.fn() });
const page = (items: unknown[]) =>
  query({ items, pagination: { page: 1, page_size: 20, total_items: items.length, total_pages: 1 } });
const mutation = (mutateAsync: unknown) => ({ mutateAsync, isPending: false });
vi.mock("@/lib/query/gl", () => ({
  usePostingSetup: () => query(state.setup),
  useGlAccounts: () => query(CHART),
  useFiscalYears: () => query(state.years),
  useCreateFiscalYear: () => mutation(vi.fn()),
  useDeleteFiscalYear: () => mutation(vi.fn()),
  usePostingStatus: () => query({ enabled: true, start_date: "2027-01-01", waiting: 0, not_recorded: 0, cost_missing: 0 }),
  usePostings: () => page(state.postings),
  useRunPostings: () => mutation(vi.fn()),
  useJournalEntries: () => page(Object.values(state.entries)),
  useJournalEntry: (id: number) => query(state.entries[id]),
  usePostManualEntry: () => mutation(run.post),
  useReverseManualEntry: () => mutation(run.reverse),
  useOpeningBalances: () => query(state.opening),
  useSuggestOpeningBalances: () => ({ ...mutation(run.suggest), data: state.suggestion }),
  useSaveOpeningBalances: () => mutation(run.save),
  useRemoveOpeningBalances: () => mutation(run.remove),
  useCloseCheck: () => query(state.check),
  useClosePeriod: () => mutation(run.close),
  useReopenPeriod: () => mutation(run.reopen),
  useMovePosting: () => mutation(run.move),
}));
vi.mock("@/components/payments/payment-parts", () => ({
  CustomerPicker: ({ value }: { value: { label: string } | null }) => <span>Customer: {value?.label ?? "none"}</span>,
}));
vi.mock("@/components/payables/payables-parts", () => ({
  SupplierPicker: ({ value }: { value: { label: string } | null }) => <span>Supplier: {value?.label ?? "none"}</span>,
}));

const account = (id: number, code: string, name: string, extra: Partial<GlAccount> = {}): GlAccount => ({
  id, code, name_th: name, name_en: name, account_type: "ASSET", parent_id: null, level: 0, is_group: false, is_active: true, is_money: false,
  description: null, has_entries: false, ...extra,
});
const CHART = [
  account(1, "1100", "Money", { is_group: true }),
  account(2, "1103", "Bank"),
  account(3, "5203", "Rent"),
  account(4, "1110", "Receivable"),
  account(5, "3101", "Opening"),
  account(6, "1199", "Old bank", { is_active: false }),
];

import { FiscalYears } from "./fiscal-years";
import { JournalView } from "./journal-view";
import { OpeningBalances } from "./opening-balances";

const refused = (message: string) => new ApiError({ kind: "conflict", status: 409, message });
const line = (line_no: number, id: number, debit: string, credit: string, extra = {}) => {
  const a = CHART.find((x) => x.id === id)!;
  return {
    line_no, account_id: id, account_code: a.code, account_name_th: a.name_th, account_name_en: a.name_en, debit, credit,
    description: null, customer_id: null, customer_name: null, supplier_id: null, supplier_name: null, ...extra,
  };
};
const entry = (extra: Partial<JournalEntryDetail> = {}): JournalEntryDetail => ({
  id: 7, entry_number: "JV-2027-0007", entry_date: "2027-03-01", source_type: "MANUAL", source_id: null, document_number: null,
  description: "March rent", total: "15000.00", reverses_entry_number: null, reversed_by_entry_number: null,
  posted_at: "2027-03-01T03:00:00Z", lines: [line(1, 3, "15000.00", "0.00"), line(2, 2, "0.00", "15000.00")], ...extra,
});
const months = (...status: ("OPEN" | "CLOSED")[]): FiscalYear[] => [{
  id: 1, name: "2027", start_date: "2027-01-01", end_date: "2027-12-31", has_entries: true,
  periods: status.map((s, i) => ({
    id: i + 1, period_no: i + 1, start_date: `2027-0${i + 1}-01`, end_date: `2027-0${i + 1}-28`, status: s,
  })),
} as unknown as FiscalYear];

beforeEach(() => {
  vi.clearAllMocks();
  nav.search = "";
  Object.assign(state, {
    setup: {
      enabled: true, start_date: "2027-01-01", start_date_lock: null,
      rules: [
        { role: "TRADE_RECEIVABLE", group: "SALES", account_types: ["ASSET"], account_id: 4 },
        { role: "OPENING_STOCK", group: "STOCK", account_types: ["EQUITY"], account_id: 5 },
      ],
    } satisfies PostingSetup,
    years: months("OPEN", "OPEN", "OPEN"),
    entries: { 7: entry() },
    postings: [],
    opening: { start_date: "2027-01-01", entry: null },
    suggestion: undefined,
    check: { periods: [], problems: [], warnings: [] } satisfies CloseCheck,
  });
});

async function choose(field: string, option: RegExp) {
  await userEvent.click(screen.getByRole("combobox", { name: field }));
  await userEvent.click(await screen.findByRole("option", { name: option }));
}

describe("entries made by hand", () => {
  it("checks the lines, posts once per form and opens the new entry", async () => {
    render(<JournalView />);
    await userEvent.click(screen.getByRole("button", { name: "New entry" }));
    const form = await screen.findByRole("form", { name: "New journal entry" });
    const post = within(form).getByRole("button", { name: "Post" });
    await userEvent.click(post);
    expect(within(form).getByText("Enter a description")).toBeInTheDocument();
    expect(within(form).getByRole("alert")).toHaveTextContent("An entry needs at least 2 lines");

    await userEvent.type(screen.getByLabelText("Description"), "March rent");
    await choose("Account, line 1", /Rent/);
    await userEvent.type(screen.getByLabelText("Debit, line 1"), "15,000");
    await userEvent.click(within(form).getByRole("button", { name: "Add the difference as a line" }));
    expect(screen.getByLabelText("Credit, line 3")).toHaveValue("15000.00");
    await userEvent.click(within(form).getByRole("button", { name: "Remove line 2" }));
    await userEvent.click(post);
    expect(screen.getByRole("combobox", { name: "Account, line 2" })).toHaveAccessibleDescription("Choose an account");
    expect(run.post).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("combobox", { name: "Account, line 2" }));
    const offered = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(offered.join()).not.toMatch(/Money|Old bank/);
    await userEvent.click(screen.getByRole("option", { name: /1103/ }));
    run.post.mockRejectedValueOnce(refused("The accounting period 2027-03 is closed")).mockResolvedValueOnce(entry());
    await userEvent.click(post);
    expect(await within(form).findByRole("alert")).toHaveTextContent("The period of this date is closed.");
    await userEvent.click(post);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Entry JV-2027-0007 posted"));
    const [first, second] = run.post.mock.calls.map(([input]) => input);
    expect(second.key).toBe(first.key);
    expect(second.values).toEqual({
      entry_date: "2027-03-10",
      description: "March rent",
      lines: [
        { account_id: 3, debit: "15000.00", credit: "0.00", description: null, customer_id: null, supplier_id: null },
        { account_id: 2, debit: "0.00", credit: "15000.00", description: null, customer_id: null, supplier_id: null },
      ],
    });
    expect(await screen.findByRole("dialog", { name: "Journal entry" })).toHaveTextContent("JV-2027-0007");
  });

  it("empties the other side and asks whose balance a receivable is", async () => {
    render(<JournalView />);
    await userEvent.click(screen.getByRole("button", { name: "New entry" }));
    await userEvent.type(await screen.findByLabelText("Debit, line 1"), "5");
    await userEvent.type(screen.getByLabelText("Credit, line 1"), "7");
    expect(screen.getByLabelText("Debit, line 1")).toHaveValue("");
    expect(screen.queryByText("Customer: none")).toBeNull();
    await choose("Account, line 1", /Receivable/);
    expect(screen.getByText("Customer: none")).toBeInTheDocument();
  });

  it("reverses an entry with a reason, or starts a new one from it", async () => {
    nav.search = "open=7";
    state.entries = { ...state.entries, 8: entry({ id: 8, entry_number: "JV-2027-0008", reverses_entry_number: "JV-2027-0007" }) };
    run.reverse.mockResolvedValueOnce({ id: 8, entry_number: "JV-2027-0008" });
    render(<JournalView />);
    await userEvent.click(await screen.findByRole("button", { name: "Reverse" }));
    const dialog = await screen.findByRole("dialog", { name: "Reverse JV-2027-0007" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Reverse" }));
    expect(within(dialog).getByText("Enter a reason")).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText("Reason"), "wrong month");
    await userEvent.click(within(dialog).getByRole("button", { name: "Reverse" }));
    expect(run.reverse).toHaveBeenCalledWith({ id: 7, entry_date: "2027-03-10", reason: "wrong month" });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("JV-2027-0007 reversed by JV-2027-0008"));
    // The reversal opens; it can't be reversed or copied itself.
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Journal entry" })).toHaveTextContent("JV-2027-0008"));
    expect(screen.queryByRole("button", { name: "Reverse" })).toBeNull();
  });

  it("copies an entry into a new form, dated today", async () => {
    nav.search = "open=7";
    render(<JournalView />);
    await userEvent.click(await screen.findByRole("button", { name: "Copy to a new entry" }));
    await screen.findByRole("form", { name: "New journal entry" });
    expect(screen.getByLabelText("Description")).toHaveValue("March rent");
    expect(screen.getByLabelText("Debit, line 1")).toHaveValue("15000.00");
    expect(screen.getByLabelText("Credit, line 2")).toHaveValue("15000.00");
  });
});

describe("opening balances", () => {
  it("needs the start date first", async () => {
    state.opening = { start_date: null, entry: null };
    const go = vi.fn();
    render(<OpeningBalances onGoToPosting={go} />);
    await userEvent.click(screen.getByRole("button", { name: "Set the start date" }));
    expect(go).toHaveBeenCalled();
  });

  it("fills in from documents, parks the rest and saves", async () => {
    const suggestion = {
      start_date: "2027-01-01", started: true, inventory_exact: false, unknown_cost_quantity: "0.000",
      lines: [line(1, 4, "107.00", "0.00", { customer_id: 4, customer_name: "Acme" })],
    };
    run.suggest.mockResolvedValue(suggestion);
    state.suggestion = suggestion;
    run.save.mockRejectedValueOnce(refused("JV-2026-0001 is dated before the opening balances (2027-01-01); reverse it first"))
      .mockResolvedValueOnce({ start_date: "2027-01-01", entry: entry({ id: 9, entry_number: "JV-2027-0009", source_type: "OPENING_BALANCE" }) });
    render(<OpeningBalances onGoToPosting={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Enter opening balances" }));
    await userEvent.click(screen.getByRole("button", { name: "Work out from documents" }));
    expect(await screen.findByText("Customer: Acme")).toBeInTheDocument();
    expect(screen.getByText(/The inventory value may be off/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Add the difference as a line" }));
    expect(screen.getByRole("combobox", { name: "Account, line 2" })).toHaveTextContent("Opening");
    await userEvent.click(screen.getByRole("button", { name: "Save opening balances" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("JV-2026-0001 is dated before the opening balances. Reverse it first.");
    await userEvent.click(screen.getByRole("button", { name: "Save opening balances" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Opening balances saved as entry JV-2027-0009"));
    expect(run.save.mock.calls[1][0]).toMatchObject({
      replaces_entry_id: null,
      lines: [{ account_id: 4, debit: "107.00", customer_id: 4 }, { account_id: 5, credit: "107.00" }],
    });
  });

  it("shows what is saved, changes it as a whole and removes it", async () => {
    state.opening = { start_date: "2027-01-01", entry: entry({ id: 9, source_type: "OPENING_BALANCE", entry_number: "JV-2027-0009" }) };
    run.save.mockResolvedValue(state.opening);
    run.remove.mockResolvedValue({});
    render(<OpeningBalances onGoToPosting={vi.fn()} />);
    expect(screen.getByRole("link", { name: "JV-2027-0009" })).toHaveAttribute("href", "/journal?open=9");
    await userEvent.click(screen.getByRole("button", { name: "Change opening balances" }));
    await userEvent.click(screen.getByRole("button", { name: "Save opening balances" }));
    await waitFor(() => expect(run.save).toHaveBeenCalledWith(expect.objectContaining({ replaces_entry_id: 9 })));
    await userEvent.click(await screen.findByRole("button", { name: "Remove opening balances" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("This reverses entry JV-2027-0009");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Opening balances removed"));
    expect(run.remove).toHaveBeenCalledWith(9);
  });
});

describe("closing periods", () => {
  it("offers only periods that have ended and says what keeps them open", async () => {
    state.check = {
      periods: [{ id: 1, start_date: "2027-01-01", end_date: "2027-01-31" }, { id: 2, start_date: "2027-02-01", end_date: "2027-02-28" }],
      problems: [{ code: "WAITING", count: 2 }],
      warnings: [{ code: "NO_OPENING_BALANCES", count: 1 }],
    };
    render(<FiscalYears />);
    await userEvent.click(screen.getByRole("button", { name: "Close periods" }));
    const dialog = await screen.findByRole("dialog", { name: "Close accounting periods" });
    expect(dialog).toHaveTextContent("Periods to close: 2 (January 2027 – February 2027)");
    expect(dialog).toHaveTextContent("Documents that could not be posted: 2");
    expect(dialog).toHaveTextContent("There are no opening balances yet");
    expect(within(dialog).getByRole("link")).toHaveAttribute("href", "/journal?tab=waiting");
    expect(within(dialog).getByRole("button", { name: "Close periods" })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("combobox"));
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual(["January 2027", "February 2027"]);
  });

  it("closes when nothing is left", async () => {
    const january = { id: 1, start_date: "2027-01-01", end_date: "2027-01-31" };
    state.check = { periods: [january], problems: [], warnings: [] };
    run.close.mockResolvedValue({ periods: [january] });
    render(<FiscalYears />);
    await userEvent.click(screen.getByRole("button", { name: "Close periods" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Every document in these periods is posted.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Close periods" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Closed: January 2027"));
    expect(run.close).toHaveBeenCalledWith(1);
  });

  it("reopens the chosen period and those after it, with a reason", async () => {
    state.years = months("CLOSED", "CLOSED", "OPEN");
    run.reopen.mockResolvedValue({ periods: [{ id: 1, start_date: "2027-01-01", end_date: "2027-01-31" }, { id: 2, start_date: "2027-02-01", end_date: "2027-02-28" }] });
    render(<FiscalYears />);
    await userEvent.click(screen.getByRole("button", { name: "Reopen periods" }));
    const dialog = await screen.findByRole("dialog", { name: "Reopen closed periods" });
    expect(dialog).toHaveTextContent("Periods to reopen: 1 (February 2027)");
    await userEvent.click(within(dialog).getByRole("combobox"));
    await userEvent.click(await screen.findByRole("option", { name: "January 2027" }));
    expect(dialog).toHaveTextContent("Periods to reopen: 2 (January 2027 – February 2027)");
    const reopen = within(dialog).getByRole("button", { name: "Reopen periods" });
    await userEvent.click(reopen);
    expect(run.reopen).not.toHaveBeenCalled();
    await userEvent.type(within(dialog).getByLabelText("Reason"), "missed bill");
    await userEvent.click(reopen);
    expect(run.reopen).toHaveBeenCalledWith({ id: 1, reason: "missed bill" });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Reopened: January 2027 – February 2027"));
  });
});

describe("a document whose period is closed", () => {
  it("is posted in the next open period", async () => {
    nav.search = "tab=waiting";
    state.years = months("CLOSED", "OPEN", "OPEN");
    state.postings = [{
      id: 12, source_type: "PAYMENT_RECEIPT", source_id: 5, document_number: "RC-2027-0005", description: "RC-2027-0005 · Acme",
      entry_date: "2027-01-20", total: "107.00", status: "WAITING", problem: "PERIOD_CLOSED", problem_detail: "2027-01-20",
      cost_note: null, journal_entry_id: null, entry_number: null, reversal_entry_id: null, reversal_entry_number: null,
    } satisfies GlPosting];
    run.move.mockRejectedValueOnce(refused("Choose a date after the document's own date and not after today")).mockResolvedValueOnce({});
    render(<JournalView />);
    await userEvent.click(screen.getAllByRole("button", { name: "Post in an open period" })[0]);
    const dialog = await screen.findByRole("dialog", { name: "Post on another date" });
    const post = within(dialog).getByRole("button", { name: "Post" });
    await userEvent.click(post);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Choose a date after the document's own date");
    await userEvent.click(post);
    expect(run.move).toHaveBeenLastCalledWith({ id: 12, entry_date: "2027-02-01" });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("RC-2027-0005 posted on 01/02/2027"));
  });
});
