import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";
import {
  POSTING_ROLES,
  SOURCE_TYPES,
  type GlAccount,
  type GlPosting,
  type JournalEntryDetail,
  type PostingSetup,
} from "@/lib/api/schemas/gl";
import { translate, DICTIONARIES } from "@/lib/i18n/translate";

const me = vi.hoisted(() => ({ id: 1, username: "owner", role: "ADMIN", is_active: true, must_change_password: false }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me, logout: vi.fn() }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/business-date", async (original) => ({
  ...(await original<typeof import("@/lib/business-date")>()),
  businessToday: () => "2026-12-22",
}));
const nav = vi.hoisted(() => ({ search: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  usePathname: () => "/journal",
  useRouter: () => ({ replace: vi.fn(), push: nav.push }),
}));

const state = vi.hoisted(() => ({
  setup: undefined as unknown,
  chart: [] as unknown[],
  status: undefined as unknown,
  entries: [] as unknown[],
  postings: [] as unknown[],
  entry: undefined as unknown,
  document: undefined as unknown,
  journalQuery: undefined as unknown,
}));
const run = vi.hoisted(() => ({ settings: vi.fn(), rule: vi.fn(), fill: vi.fn(), post: vi.fn() }));
const query = (data: unknown) => ({ data, isLoading: false, isFetching: false, error: null, refetch: vi.fn() });
const page = (items: unknown[]) =>
  query({ items, pagination: { page: 1, page_size: 20, total_items: items.length, total_pages: 1 } });
const mutation = (mutateAsync: unknown) => ({ mutateAsync, isPending: false });
vi.mock("@/lib/query/gl", () => ({
  usePostingSetup: () => query(state.setup),
  useGlAccounts: () => query(state.chart),
  useSavePostingSettings: () => mutation(run.settings),
  useSetPostingRule: () => mutation(run.rule),
  useFillDefaultRules: () => mutation(run.fill),
  usePostingStatus: () => query(state.status),
  usePostings: () => page(state.postings),
  useRunPostings: () => mutation(run.post),
  useJournalEntries: (q: unknown) => {
    state.journalQuery = q;
    return page(state.entries);
  },
  useJournalEntry: () => query(state.entry),
  useDocumentPostings: () => query(state.document),
  useFiscalYears: () => query([]),
  useMovePosting: () => mutation(vi.fn()),
  usePostManualEntry: () => mutation(vi.fn()),
  useReverseManualEntry: () => mutation(vi.fn()),
}));

import { JournalView } from "./journal-view";
import { entryText, problemText, sourceHref, sourceLabel } from "./ledger-copy";
import { LedgerSection } from "./ledger-section";
import { PostingRules } from "./posting-rules";
import type { T } from "./parts";

const t: T = (key, vars) => translate(DICTIONARIES.en, key, vars);

function account(id: number, code: string, name: string, extra: Partial<GlAccount> = {}): GlAccount {
  return {
    id, code, name_th: name, name_en: `${name} (en)`, account_type: "ASSET", parent_id: null, level: 0, is_group: false,
    is_active: true, is_money: false, description: null, has_entries: false, ...extra,
  };
}

const setup = (extra: Partial<PostingSetup> = {}): PostingSetup => ({
  enabled: false,
  start_date: null,
  start_date_lock: null,
  rules: [
    { role: "TRADE_RECEIVABLE", group: "SALES", account_types: ["ASSET"], account_id: 1 },
    { role: "SALES", group: "SALES", account_types: ["REVENUE"], account_id: 3 },
    { role: "CASH", group: "MONEY", account_types: ["ASSET"], account_id: 2 },
  ],
  ...extra,
});

const posting = (extra: Partial<GlPosting> = {}): GlPosting => ({
  id: 9, source_type: "INVOICE", source_id: 5, document_number: "INV-2026-0005", description: "INV-2026-0005 · Acme",
  entry_date: "2026-12-22", total: "107.00", status: "POSTED", problem: null, problem_detail: null, cost_note: null,
  journal_entry_id: 71, entry_number: "JV-2026-0071", reversal_entry_id: null, reversal_entry_number: null, ...extra,
});

const noParty = { customer_id: null, customer_name: null, supplier_id: null, supplier_name: null };

const ENTRY: JournalEntryDetail = {
  id: 71, entry_number: "JV-2026-0071", entry_date: "2026-12-22", source_type: "INVOICE", source_id: 5,
  document_number: "INV-2026-0005", description: "INV-2026-0005 · Acme", total: "107.00", reverses_entry_number: null,
  reversed_by_entry_number: null, posted_at: "2026-12-22T03:00:00Z",
  lines: [
    { line_no: 1, account_id: 1, account_code: "1110", account_name_th: "ลูกหนี้", account_name_en: "Receivables", debit: "107.00", credit: "0.00", description: null, ...noParty, customer_id: 8, customer_name: "Acme" },
    { line_no: 2, account_id: 3, account_code: "4101", account_name_th: "รายได้", account_name_en: "Sales", debit: "0.00", credit: "107.00", description: "note", ...noParty },
  ],
};

const status = (extra = {}) => ({ enabled: true, start_date: "2026-12-01", waiting: 0, not_recorded: 0, cost_missing: 0, ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  nav.search = "";
  window.history.replaceState(null, "", "/journal");
  me.role = "ADMIN";
  Object.assign(state, {
    setup: setup(),
    chart: [
      account(1, "1110", "Receivable"),
      account(2, "1101", "Cash"),
      account(3, "4101", "Sales", { account_type: "REVENUE" }),
      account(4, "1000", "Assets", { is_group: true }),
      account(5, "1102", "Old cash", { is_active: false }),
    ],
    status: status(),
    entries: [ENTRY],
    postings: [],
    entry: ENTRY,
    document: undefined,
  });
});

describe("posting text", () => {
  it("has words for every role and document in both languages", () => {
    for (const dict of Object.values(DICTIONARIES)) {
      const table = dict.posting as Record<string, string>;
      for (const role of POSTING_ROLES) expect(table[`role_${role}`] && table[`hint_${role}`], role).toBeTruthy();
      for (const type of SOURCE_TYPES) expect(table[`src_${type}`], type).toBeTruthy();
    }
  });

  it("names a voided document from before the start date and links to its page", () => {
    expect(sourceLabel(t, "INVOICE_VOID")).toBe("Invoice (void)");
    expect(sourceLabel(t, "SOMETHING_NEW")).toBe("SOMETHING_NEW");
    expect(sourceHref("INVOICE_VOID", 5, "INV-1")).toBe("/invoices/5");
    expect(sourceHref("SHIPMENT", 5, "SO-000005")).toBe("/sales/5"); // a shipment is recorded under its order
    expect(sourceHref("STOCK_ADJUSTMENT", 5, "ADJ-000005")).toBe("/stock-adjustments/5");
    expect(sourceHref("GOODS_RECEIPT", 5, "PO-1")).toBe("/purchase-orders?search=PO-1"); // the receipt's own id, not the order's
    expect(sourceHref("STOCK_IN", 5, "SKU")).toBeNull();
  });

  it("explains a problem in words, not codes", () => {
    const waiting = { status: "WAITING", journal_entry_id: null } as const;
    expect(problemText(t, posting({ ...waiting, problem: "RULE_MISSING", problem_detail: "SALES" }), "en")).toBe(
      "No account is chosen for “Sales”",
    );
    expect(problemText(t, posting({ ...waiting, problem: "NO_FISCAL_YEAR", problem_detail: "2027-01-05" }), "en")).toBe(
      "No fiscal year covers 05/01/2027",
    );
  });

  it("writes a reversal in the page's language, with the reason typed by the user", () => {
    const reversal = { ...ENTRY, reverses_entry_number: "JV-2026-0070", description: "Reversal of JV-2026-0070: ออกผิด" };
    expect(entryText(t, reversal)).toBe("Reverses JV-2026-0070: ออกผิด");
    expect(entryText(t, { ...reversal, description: "Reversal of JV-2026-0070: no reason given" })).toBe("Reverses JV-2026-0070");
  });
});

describe("posting rules", () => {
  it("offers only accounts the rule can use and saves the choice at once", async () => {
    run.rule.mockResolvedValue(setup());
    render(<PostingRules onGoToChart={vi.fn()} />);
    await userEvent.click(screen.getByRole("combobox", { name: "Cash" }));
    const options = within(screen.getByRole("listbox")).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      expect.stringContaining("1110"),
      expect.stringContaining("1101"),
    ]);
    await userEvent.click(options[0]);
    expect(run.rule).toHaveBeenCalledWith({ role: "CASH", account_id: 1 });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it("turns posting on from a chosen date and shows why the server refused", async () => {
    run.settings.mockRejectedValueOnce(
      new ApiError({ kind: "conflict", status: 409, message: "No fiscal year covers 2026-12-22; add it first" }),
    );
    run.settings.mockResolvedValueOnce(setup({ enabled: true }));
    render(<PostingRules onGoToChart={vi.fn()} />);
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    await userEvent.click(screen.getByRole("switch", { name: /Post documents automatically/ }));
    await userEvent.click(save);
    expect(run.settings).toHaveBeenCalledWith({ enabled: true, start_date: "2026-12-22" });
    expect(await screen.findByRole("alert")).toHaveTextContent("No fiscal year covers this date");
    await userEvent.click(save);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Automatic posting is on"));
  });

  it("locks the start date once documents have been posted", () => {
    state.setup = setup({ enabled: true, start_date: "2026-12-01", start_date_lock: "DOCUMENTS" });
    render(<PostingRules onGoToChart={vi.fn()} />);
    expect(screen.getByLabelText("Start from")).toBeDisabled();
    expect(screen.getByText("Can't change once documents have been posted.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the journal" })).toHaveAttribute("href", "/journal");
  });

  it("locks the start date while there are opening balances", () => {
    state.setup = setup({ start_date: "2026-12-01", start_date_lock: "OPENING_BALANCES" });
    render(<PostingRules onGoToChart={vi.fn()} />);
    expect(screen.getByLabelText("Start from")).toBeDisabled();
    expect(screen.getByText("Can't change while there are opening balances. Remove them first.")).toBeInTheDocument();
  });

  it("fills missing rules from the template and says when it can't", async () => {
    const empty = setup();
    empty.rules[0].account_id = null;
    state.setup = empty;
    run.fill.mockResolvedValueOnce(empty).mockResolvedValueOnce(setup());
    render(<PostingRules onGoToChart={vi.fn()} />);
    expect(screen.getByText("Rules with no account yet: 1")).toBeInTheDocument();
    const fill = screen.getByRole("button", { name: "Use the template's accounts" });
    await userEvent.click(fill);
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await userEvent.click(fill);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Rules filled in: 1"));
  });

  it("asks for a chart of accounts first", async () => {
    state.chart = [];
    const go = vi.fn();
    render(<PostingRules onGoToChart={go} />);
    await userEvent.click(screen.getByRole("button", { name: "Go to the chart of accounts" }));
    expect(go).toHaveBeenCalled();
  });
});

describe("journal", () => {
  it("is for admins only", () => {
    me.role = "WAREHOUSE";
    render(<JournalView />);
    expect(screen.getByText("Admins only")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("lists entries, filters by document and opens the page of one", async () => {
    render(<JournalView />);
    expect(screen.getByRole("link", { name: "INV-2026-0005" })).toHaveAttribute("href", "/invoices/5");
    await userEvent.click(screen.getByRole("combobox", { name: "Source" }));
    await userEvent.click(screen.getByRole("option", { name: "Supplier bill" }));
    expect(new URLSearchParams(window.location.search).get("source")).toBe("SUPPLIER_BILL"); // the list follows the address, see below

    await userEvent.click(screen.getByText("JV-2026-0071"));
    expect(nav.push).toHaveBeenCalledExactlyOnceWith("/journal/71");
  });

  it("keeps the source and the days in the address, to find them again when coming back", () => {
    nav.search = "source=INVOICE&from=2026-12-01&to=2026-12-31&page=2";
    render(<JournalView />);
    expect(screen.getByRole("combobox", { name: "Source" })).toHaveTextContent("Invoice");
    expect(state.journalQuery).toMatchObject({ source_type: "INVOICE", date_from: "2026-12-01", date_to: "2026-12-31", page: 2 });
  });

  it("says when posting is off and links to the setting", () => {
    state.status = status({ enabled: false });
    render(<JournalView />);
    expect(screen.getByRole("link", { name: "Open accounting setup" })).toHaveAttribute("href", "/accounting-setup?tab=posting");
    expect(screen.queryByRole("button", { name: "Post now" })).not.toBeInTheDocument();
  });

  it("posts missed documents step by step until none remain", async () => {
    state.status = status({ not_recorded: 150, waiting: 1 });
    run.post
      .mockResolvedValueOnce({ started_at: "2026-12-22T03:00:00Z", processed: 100, remaining: 51 })
      .mockResolvedValueOnce({ started_at: "2026-12-22T03:00:00Z", processed: 51, remaining: 0 });
    render(<JournalView />);
    await userEvent.click(screen.getByRole("button", { name: "Post now" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Documents handled: 151"));
    expect(run.post.mock.calls).toEqual([[null], ["2026-12-22T03:00:00Z"]]);
    expect(screen.getByRole("button", { name: "Post now" })).toBeEnabled();
  });

  it("stops and shows the reason when a step fails", async () => {
    state.status = status({ waiting: 2 });
    run.post.mockRejectedValue(new ApiError({ kind: "conflict", status: 409, message: "Posting is turned off" }));
    render(<JournalView />);
    await userEvent.click(screen.getByRole("button", { name: "Post again" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Automatic posting is off");
    expect(run.post).toHaveBeenCalledTimes(1);
  });

  it("shows why a document waits", () => {
    nav.search = "tab=waiting";
    state.status = status({ waiting: 1 });
    state.postings = [posting({ status: "REVERSE_WAITING", problem: "PERIOD_CLOSED", problem_detail: "2026-12-22" })];
    render(<JournalView />);
    const table = screen.getByRole("table");
    expect(table).toHaveTextContent("Void not reversed yet");
    expect(table).toHaveTextContent("The period of 22/12/2026 is closed");
  });
});

describe("ledger section of a document", () => {
  const show = () => render(<LedgerSection type="INVOICE" id={5} status="ISSUED" />);

  it("stays out of the way while posting is off", () => {
    state.document = { state: "OFF", postings: [] };
    expect(show().container).toBeEmptyDOMElement();
  });

  it("links to the entry and its reversal", () => {
    state.document = {
      state: "RECORDED",
      postings: [posting({ status: "REVERSED", reversal_entry_id: 72, reversal_entry_number: "JV-2026-0072" })],
    };
    show();
    expect(screen.getByRole("link", { name: "JV-2026-0071" })).toHaveAttribute("href", "/journal/71");
    expect(screen.getByRole("link", { name: "JV-2026-0072" })).toHaveAttribute("href", "/journal/72");
  });

  it("explains a document with no entry", () => {
    state.document = { state: "BEFORE_START", postings: [] };
    show();
    expect(screen.getByText(/Dated before automatic posting starts/)).toBeInTheDocument();
  });
});
