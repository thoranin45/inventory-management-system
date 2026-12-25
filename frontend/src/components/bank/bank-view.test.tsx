import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";
import type { BankAccount, BankTransaction, Suggestion } from "@/lib/api/schemas/bank";

const nav = vi.hoisted(() => ({ search: "", replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: nav.replace, push: vi.fn() }),
  usePathname: () => "/bank",
  useSearchParams: () => new URLSearchParams(nav.search),
}));
const me = vi.hoisted(() => ({ id: 1, username: "owner", role: "ADMIN" }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me, logout: vi.fn() }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const state = vi.hoisted(() => ({ accounts: [] as unknown[], rows: [] as unknown[], detail: undefined as unknown, chart: [] as unknown[], quick: [] as unknown[] }));
const run = vi.hoisted(() => ({ list: vi.fn(), act: vi.fn(), auto: vi.fn(), account: vi.fn(), receipt: vi.fn(), voucher: vi.fn(), entry: vi.fn() }));
const query = (data: unknown) => ({ data, isLoading: false, isFetching: false, isError: false, error: null, refetch: vi.fn() });
const page = (items: unknown[]) => ({ items, pagination: { page: 1, page_size: 20, total_items: items.length, total_pages: 1 } });
const mutation = (mutateAsync: unknown) => ({ mutateAsync, isPending: false });
vi.mock("@/lib/query/bank", () => ({
  useBankAccounts: (enabled: boolean) => query(enabled ? state.accounts : undefined),
  useBankTransactions: (q: unknown) => {
    run.list(q);
    return query({ ...page(state.rows), counts: { OPEN: 4, MATCHED: 9, IGNORED: 1 } });
  },
  useBankTransaction: () => query(state.detail),
  useTransactionAction: () => mutation(run.act),
  useAutoMatch: () => mutation(run.auto),
  useSaveBankAccount: () => mutation(run.account),
}));
vi.mock("@/lib/query/gl", () => ({
  useGlAccounts: () => query(state.chart),
  useQuickEntries: () => query(state.quick),
  usePostManualEntry: () => mutation(run.entry),
}));
vi.mock("@/lib/query/attachments", () => ({ useAttachFiles: () => mutation(vi.fn()), readSlip: vi.fn() }));
const invoice = (id: number, balance: string) => ({ id, invoice_number: `INV-2026-000${id}`, balance, due_date: "2026-12-31" });
vi.mock("@/lib/query/invoices", () => ({ useInvoices: () => query(page([invoice(5, "700.00"), invoice(6, "250.00")])) }));
vi.mock("@/lib/query/sales", () => ({ useCustomerSearch: () => ({ data: [{ id: 3, customer_name: "Good Shop" }], isFetching: false }) }));
vi.mock("@/lib/query/payments", () => ({ useRecordPayment: () => ({ mutate: run.receipt, isPending: false }) }));
vi.mock("@/lib/query/payables", () => ({
  useBills: () => query(page([{ id: 4, bill_number: "BL-2026-0001", supplier_invoice_no: "X-9", balance: "535.00", due_date: "2026-12-31" }])),
  useRecordVoucher: () => ({ mutate: run.voucher, isPending: false }),
}));
vi.mock("@/lib/query/purchase-orders", () => ({ useSupplierSearch: () => ({ data: [], isFetching: false }) }));

import { BankView } from "./bank-view";

const ACCOUNT: BankAccount = {
  id: 1, name: "KBank", number_tail: "1234", gl_account_id: 1103, gl_account_code: "1103", gl_account_name_th: "Bank", gl_account_name_en: "Bank",
  is_active: true, has_layout: true, open_count: 4, transaction_count: 14, last_day: "2026-12-20",
};
const suggestion = (over: Partial<Suggestion>): Suggestion => ({
  kind: "RECEIPT", id: 9, number: "RC-2026-0001", party_id: 3, party_name: "Good Shop", amount: "950.00", date: "2026-12-20", reasons: ["NAME", "SAME_DAY"], documents: [], ...over,
});
const transaction = (over: Partial<BankTransaction> = {}): BankTransaction => ({
  id: 21, bank_account_id: 1, bank_account_name: "KBank", day: "2026-12-20", clock: "09:15:00", direction: "IN", amount: "950.00", balance: "10950.00",
  description: "Transfer from GOOD SHOP", status: "OPEN", matched: null, matched_automatically: false, ignore_reason: null, resolved_at: null, resolved_by: null,
  suggestions: [], suggestion_count: 0, ...over,
});
const TWO_INVOICES = suggestion({
  kind: "INVOICES", id: undefined, number: null, reasons: [], date: null,
  documents: [
    { id: 5, number: "INV-2026-0005", date: null, due_date: null, balance: "700.00" },
    { id: 6, number: "INV-2026-0006", date: null, due_date: null, balance: "250.00" },
  ],
});

const show = (row: BankTransaction) => {
  state.rows = [row];
  state.detail = row;
};
async function openDrawer(row: BankTransaction) {
  show(row);
  const user = userEvent.setup();
  render(<BankView />);
  await user.click(screen.getAllByText(row.description)[0]);
  return { user, drawer: await screen.findByRole("dialog", { name: "Bank transaction" }) };
}

beforeEach(() => {
  me.role = "ADMIN";
  nav.search = "";
  state.accounts = [ACCOUNT];
  state.rows = [];
  state.detail = undefined;
  state.chart = [];
  state.quick = [];
  vi.clearAllMocks();
  run.act.mockResolvedValue(transaction({ status: "MATCHED", matched: { kind: "RECEIPT", id: 9, number: "RC-2026-0001" } }));
});

describe("bank transactions list", () => {
  it("is for admins only and asks nothing for others", () => {
    me.role = "WAREHOUSE";
    render(<BankView />);
    expect(screen.getByText("Only admins can see bank transactions.")).toBeInTheDocument();
    expect(run.list).not.toHaveBeenCalled();
  });

  it("starts with an account, then a file", async () => {
    state.accounts = [];
    const user = userEvent.setup();
    const { rerender } = render(<BankView />);
    await user.click(screen.getByRole("button", { name: "Add bank account" }));
    const dialog = await screen.findByRole("dialog", { name: "Add bank account" });
    await user.type(within(dialog).getByLabelText(/^Last 3-4 digits/), "12");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByText("Enter a name")).toBeInTheDocument();
    expect(within(dialog).getByText("Enter only the last 3 or 4 digits")).toBeInTheDocument();
    expect(run.account).not.toHaveBeenCalled();
    run.account.mockResolvedValue({ ...ACCOUNT, name: "SCB" });
    await user.type(within(dialog).getByLabelText("Name"), " SCB ");
    await user.type(within(dialog).getByLabelText(/^Last 3-4 digits/), "34");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Saved SCB"));
    expect(run.account).toHaveBeenCalledWith({ id: null, values: { name: "SCB", number_tail: "1234", gl_account_id: null, is_active: true } });

    state.accounts = [{ ...ACCOUNT, transaction_count: 0 }];
    rerender(<BankView />);
    expect(screen.getByRole("link", { name: "Import statement" })).toHaveAttribute("href", "/bank/import");
    expect(run.list).not.toHaveBeenCalled();
  });

  it("opens on what still needs a document and says what each amount is probably for", () => {
    state.rows = [
      transaction({ id: 1, suggestions: [TWO_INVOICES], suggestion_count: 1 }),
      transaction({ id: 2, direction: "OUT", amount: "80.00", suggestions: [suggestion({ kind: "VOUCHER" })], suggestion_count: 3 }),
      transaction({ id: 3, amount: "1.00" }),
    ];
    render(<BankView />);
    expect(run.list).toHaveBeenLastCalledWith(expect.objectContaining({ status: "OPEN", page: 1, bank_account_id: undefined }));
    const table = screen.getByRole("table");
    expect(within(table).getByText("INV-2026-0005 and 1 more")).toBeInTheDocument();
    expect(within(table).getByText("3 with this amount; choose one")).toBeInTheDocument();
    expect(within(table).getByText("No document with this amount")).toBeInTheDocument();
    expect(within(table).getByText(/−฿80.00/)).toHaveTextContent("Money out −฿80.00");
    expect(within(table).getAllByText(/฿950.00/)[0]).toHaveTextContent("Money in +฿950.00");
  });

  it("filters by account and direction, and starts on the account of the link", async () => {
    state.accounts = [ACCOUNT, { ...ACCOUNT, id: 2, name: "SCB" }];
    nav.search = "account=2&status=MATCHED";
    state.rows = [transaction({ status: "MATCHED", matched: { kind: "VOUCHER", id: 2, number: "PV-2026-0002" }, matched_automatically: true })];
    const user = userEvent.setup();
    render(<BankView />);
    expect(run.list).toHaveBeenLastCalledWith(expect.objectContaining({ status: "MATCHED", bank_account_id: "2" }));
    expect(within(screen.getByRole("table")).getByText("automatic")).toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "Money in or out" }));
    await user.click(await screen.findByRole("option", { name: "Money out" }));
    expect(run.list).toHaveBeenLastCalledWith(expect.objectContaining({ direction: "OUT" }));
  });

  it("matches what is certain on every account in use", async () => {
    state.accounts = [ACCOUNT, { ...ACCOUNT, id: 2, name: "SCB" }, { ...ACCOUNT, id: 3, name: "Old", is_active: false }];
    run.auto.mockResolvedValueOnce({ matched: 2 }).mockResolvedValueOnce({ matched: 1 });
    const user = userEvent.setup();
    render(<BankView />);
    await user.click(screen.getByRole("button", { name: "Match automatically" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Matched 3 more"));
    expect(run.auto.mock.calls).toEqual([[1], [2]]);
    run.auto.mockResolvedValue({ matched: 0 });
    await user.click(screen.getByRole("button", { name: "Match automatically" }));
    await waitFor(() => expect(toast.info).toHaveBeenCalled());
  });
});

describe("one bank transaction", () => {
  it("matches a receipt that exists already", async () => {
    const { user, drawer } = await openDrawer(transaction({ suggestions: [suggestion({})], suggestion_count: 1 }));
    expect(within(drawer).getByText("Same name")).toBeInTheDocument();
    await user.click(within(drawer).getByRole("button", { name: "Match RC-2026-0001" }));
    expect(run.act).toHaveBeenCalledWith({ id: 21, action: "match", json: { kind: "RECEIPT", id: 9 } });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Matched with RC-2026-0001"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("explains a refusal in the user's words and keeps the drawer open", async () => {
    run.act.mockRejectedValue(new ApiError({ message: "RC-2026-0001 is already matched with another bank transaction", status: 409 }));
    const { user, drawer } = await openDrawer(transaction({ suggestions: [suggestion({})], suggestion_count: 1 }));
    await user.click(within(drawer).getByRole("button", { name: "Match RC-2026-0001" }));
    expect(await within(drawer).findByRole("alert")).toHaveTextContent("RC-2026-0001 is already matched with another bank transaction");
  });

  it("wants a reason before leaving a transaction without a document", async () => {
    const { user, drawer } = await openDrawer(transaction());
    await user.click(within(drawer).getByRole("button", { name: "No document needed" }));
    await user.click(within(drawer).getByRole("button", { name: "Confirm" }));
    expect(within(drawer).getByText("Enter a short reason")).toBeInTheDocument();
    expect(run.act).not.toHaveBeenCalled();
    await user.type(within(drawer).getByLabelText("Why?"), " in the journal ");
    await user.click(within(drawer).getByRole("button", { name: "Confirm" }));
    expect(run.act).toHaveBeenCalledWith({ id: 21, action: "ignore", json: { reason: "in the journal" } });
  });

  it("links to the matched document and can undo the match", async () => {
    nav.search = "status=MATCHED";
    const { user, drawer } = await openDrawer(
      transaction({ status: "MATCHED", matched: { kind: "RECEIPT", id: 9, number: "RC-2026-0001" }, matched_automatically: true, resolved_at: "2026-12-22T01:00:00Z", resolved_by: "owner" }),
    );
    expect(within(drawer).getByRole("link", { name: "RC-2026-0001" })).toHaveAttribute("href", "/payment-receipts/9");
    expect(within(drawer).getByText(/^Matched by the system on/)).toBeInTheDocument();
    await user.click(within(drawer).getByRole("button", { name: "Undo match" }));
    expect(run.act).toHaveBeenCalledWith({ id: 21, action: "reopen" });
  });
});

describe("recording the document from the transaction", () => {
  it("fills a receipt with the invoices, on the bank's day, and links the two", async () => {
    const { user, drawer } = await openDrawer(transaction({ suggestions: [TWO_INVOICES], suggestion_count: 1 }));
    await user.click(within(drawer).getByRole("button", { name: "Record receipt INV-2026-0005 and 1 more" }));
    const form = await screen.findByRole("dialog", { name: "Record payment" });
    expect(within(form).getByText(/^For ฿950.00 on the bank account/)).toBeInTheDocument();
    const [first, second] = within(form).getAllByLabelText(/^Amount received for INV-/);
    expect([first, second].map((i) => (i as HTMLInputElement).value)).toEqual(["700.00", "250.00"]);
    const save = within(form).getByRole("button", { name: "Record and issue receipt" });
    await user.clear(second);
    await user.type(second, "200");
    expect(within(form).getByText("The money must add up to ฿950.00. It is ฿900.00 now.")).toBeInTheDocument();
    expect(save).toBeDisabled();
    await user.clear(second);
    await user.type(second, "250");
    await user.click(save);
    await waitFor(() => expect(run.receipt).toHaveBeenCalled());
    expect(run.receipt.mock.calls[0][0]).toMatchObject({ customer_id: 3, received_date: "2026-12-20", method: "TRANSFER", bank_transaction_id: 21 });
    run.receipt.mock.calls[0][1].onSuccess({ receipt_number: "RC-2026-0002" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("pays a supplier's bill the same way", async () => {
    const bill = suggestion({ kind: "BILLS", id: undefined, number: null, party_name: "Mill", amount: "535.00", documents: [{ id: 4, number: "BL-2026-0001", date: null, due_date: null, balance: "535.00" }] });
    const { user, drawer } = await openDrawer(transaction({ direction: "OUT", amount: "535.00", suggestions: [bill], suggestion_count: 1 }));
    await user.click(within(drawer).getByRole("button", { name: "Record payment BL-2026-0001" }));
    const form = await screen.findByRole("dialog", { name: "Pay supplier bills" });
    await user.click(within(form).getByRole("button", { name: "Record and issue voucher" }));
    await waitFor(() => expect(run.voucher).toHaveBeenCalled());
    expect(run.voucher.mock.calls[0][0]).toMatchObject({ supplier_id: 3, paid_date: "2026-12-20", bank_transaction_id: 21, allocations: [{ supplier_bill_id: 4, amount: "535.00" }] });
  });

  const gl = (id: number, name: string, extra = {}) => ({
    id, code: String(id), name_th: name, name_en: name, account_type: "ASSET", parent_id: null, level: 0, is_group: false, is_active: true, is_money: true, description: null, has_entries: false, ...extra,
  });
  it("records a bank fee on the account of the statement", async () => {
    state.chart = [gl(1101, "Cash"), gl(1103, "Bank"), gl(5209, "Fees", { is_money: false, account_type: "EXPENSE" })];
    state.quick = [
      { id: 1, direction: "PAY", name_th: "Bank fee", name_en: "Bank fee", account_id: 5209, account_code: "5209", account_name_th: "Fees", account_name_en: "Fees", account_type: "EXPENSE" },
    ];
    run.entry.mockResolvedValue({ id: 5, entry_number: "JV-1" });
    const { user, drawer } = await openDrawer(transaction({ direction: "OUT", amount: "15.00", description: "FEE" }));
    await user.click(within(drawer).getByRole("button", { name: "Other cost, or money moved out" }));
    const form = await screen.findByRole("form");
    // the money side is this bank account: there is nothing to choose
    expect(within(form).queryByText("Cash")).not.toBeInTheDocument();
    expect(within(form).getByLabelText("Amount (baht)")).toHaveAttribute("readonly");
    await user.click(within(form).getByRole("combobox", { name: "What was it for?" }));
    await user.click(await screen.findByRole("option", { name: "Bank fee" }));
    await user.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(run.entry).toHaveBeenCalled());
    expect(run.entry.mock.calls[0][0].values).toMatchObject({
      entry_date: "2026-12-20", bank_transaction_id: 21, description: "Bank fee · FEE",
      lines: [{ account_id: 5209, debit: "15.00", credit: "0.00" }, { account_id: 1103, debit: "0.00", credit: "15.00" }],
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("moves money into this account from another of ours", async () => {
    state.chart = [gl(1101, "Cash"), gl(1103, "Bank")];
    state.quick = [{ id: 2, direction: "RECEIVE", name_th: "Interest", name_en: "Interest", account_id: 4201, account_code: "4201", account_name_th: "I", account_name_en: "I", account_type: "REVENUE" }];
    run.entry.mockResolvedValue({ id: 5, entry_number: "JV-1" });
    const { user, drawer } = await openDrawer(transaction({ amount: "100.00" }));
    await user.click(within(drawer).getByRole("button", { name: "Other income, or money moved in" }));
    const form = await screen.findByRole("form");
    await user.click(within(form).getByRole("tab", { name: "Move money" }));
    await user.click(within(form).getByRole("radio", { name: "Cash" }));
    await user.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(run.entry).toHaveBeenCalled());
    expect(run.entry.mock.calls[0][0].values.lines).toMatchObject([{ account_id: 1103, debit: "100.00" }, { account_id: 1101, credit: "100.00" }]);
  });
});
