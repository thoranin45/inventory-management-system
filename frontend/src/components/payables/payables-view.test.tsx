import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { resetTrail } from "@/lib/doc-trail";

let search = "";
const push = vi.fn();
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push }),
  usePathname: () => "/supplier-bills",
  useSearchParams: () => new URLSearchParams(search),
}));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role: "admin" } }) }));

const billRow = {
  id: 4, bill_number: "BL-2026-0001", status: "ISSUED", is_overdue: false, payment_status: "UNPAID",
  supplier_id: 2, supplier_name: "โรงงานผ้า", purchase_order_id: 7, po_number: "PO-000007",
  supplier_invoice_no: "INV-99", supplier_invoice_date: "2026-12-01", bill_date: "2026-12-01", due_date: "2026-12-31",
  credit_days: 30, vat_amount: "35.00", grand_total: "535.00", paid_total: "0.00", balance: "535.00", created_at: null, updated_at: null,
};
const billDetail = (over: Record<string, unknown> = {}) => ({
  ...billRow, notes: null, supplier_snapshot: { name: "โรงงานผ้า" }, subtotal: "500.00", discount_amount: "0.00",
  void_reason: null, issued_at: null, voided_at: null,
  items: [{ id: 1, line_no: 1, purchase_order_item_id: 70, product_id: 8, description: "ผ้า", quantity: "5.000",
    unit_price: "100.00", line_total: "500.00" }],
  payments: [],
  ...over,
});
let bill: Record<string, unknown> = billDetail();
let openBills: object[] = [billRow];
/** the answer for another supplier is still shown while the one asked for is on its way */
let stillOther = false;
const voucher = {
  id: 9, voucher_number: "PV-2026-0001", status: "ISSUED", supplier_id: 2, supplier_name: "โรงงานผ้า",
  paid_date: "2026-12-02", method: "TRANSFER", reference: null, amount_total: "530.00", wht_total: "5.00",
  settled_total: "535.00", created_at: null, notes: null, supplier_snapshot: null, seller_snapshot: null,
  void_reason: null, voided_at: null,
  allocations: [{ id: 1, line_no: 1, supplier_bill_id: 4, bill_number: "BL-2026-0001", supplier_invoice_no: "INV-99",
    bill_total: "535.00", amount: "530.00", wht_amount: "5.00", wht_certificate_no: null }],
};
const poLines = {
  purchase_order_id: 7, po_number: "PO-000007", status: "RECEIVED", supplier_id: 2, supplier_name: "โรงงานผ้า",
  credit_term_days: 45,
  lines: [
    { purchase_order_item_id: 70, product_id: 8, sku: "CL-1", description: "ผ้า", ordered_quantity: "10.000",
      received_quantity: "5.000", billed_quantity: "0.000", billable_quantity: "5.000", unit_price: "100.00" },
    { purchase_order_item_id: 71, product_id: 9, sku: "CL-2", description: "ด้าย", ordered_quantity: "3.000",
      received_quantity: "3.000", billed_quantity: "3.000", billable_quantity: "0.000", unit_price: "20.00" },
  ],
};

const expenseList = () => ({
  items: [
    { id: 53, code: "5203", name_th: "ค่าเช่า", name_en: "Rent", account_type: "EXPENSE" },
    { id: 65, code: "5215", name_th: "เบ็ดเตล็ด", name_en: "Miscellaneous", account_type: "EXPENSE" },
    { id: 12, code: "1203", name_th: "อุปกรณ์คลังสินค้า", name_en: "Warehouse equipment", account_type: "ASSET" },
  ],
  default_account: { id: 65, code: "5215", name_th: "เบ็ดเตล็ด", name_en: "Miscellaneous", account_type: "EXPENSE" },
  last_used_id: null as number | null,
});
let expenses = expenseList();

const page = <T,>(items: T[]) => ({
  data: { items, pagination: { page: 1, page_size: 20, total_items: items.length, total_pages: 1 } },
  isLoading: false, isFetching: false, isError: false, error: undefined, refetch: vi.fn(),
});
const mut = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false, isError: false, error: undefined });
const saveMut = mut();
const actionMut = mut();
const recordMut = mut();
const removeMut = mut();
const voidMut = mut();
const exportRun = vi.fn();
const billsQuery = vi.fn();

vi.mock("@/components/documents/attachments", () => ({
  AttachmentsSection: ({ type, id, status }: { type: string; id: number; status: string }) => <div data-testid="files">{`${type} ${id} ${status}`}</div>,
  FileCount: ({ n }: { n?: number }) => (n ? <span>{`${n} files`}</span> : null),
}));
vi.mock("@/lib/query/payables", () => ({
  useBills: (q: Record<string, unknown>) => {
    billsQuery(q);
    return { ...page(openBills), isPlaceholderData: stillOther };
  },
  useBill: () => ({ data: bill, isLoading: false, isError: false, refetch: vi.fn() }),
  useBillablePos: () => ({
    data: { items: [{ id: 7, po_number: "PO-000007", status: "RECEIVED", created_at: null, billable_amount: "500.00" }] },
    isLoading: false, isError: false, refetch: vi.fn(),
  }),
  useExpenseAccounts: () => ({ data: expenses, isLoading: false, isError: false, refetch: vi.fn() }),
  usePoLines: (id: number | null) => ({ data: id ? poLines : undefined, isLoading: false, isError: false, refetch: vi.fn() }),
  useSaveBillDraft: () => saveMut,
  useDeleteBillDraft: () => removeMut,
  useBillAction: () => actionMut,
  useVouchers: () => page([voucher]),
  useVoucher: () => ({ data: voucher, isLoading: false, isError: false, refetch: vi.fn() }),
  useRecordVoucher: () => recordMut,
  useVoidVoucher: () => voidMut,
  useApAging: () => ({
    data: {
      as_of: "2026-12-02",
      buckets: ["not_due", "days_1_30", "days_31_60", "days_61_90", "days_over_90"],
      rows: [{ supplier_id: 2, supplier_name: "โรงงานผ้า", oldest_due_date: "2026-12-31", not_due: "535.00",
        days_1_30: "0.00", days_31_60: "0.00", days_61_90: "0.00", days_over_90: "0.00", total: "535.00", bill_count: 1 }],
      totals: { not_due: "535.00", days_1_30: "0.00", days_31_60: "0.00", days_61_90: "0.00", days_over_90: "0.00",
        total: "535.00", bill_count: 1 },
    },
    isLoading: false, isError: false, isFetching: false, refetch: vi.fn(),
  }),
}));
vi.mock("@/lib/query/document-trail", () => ({
  useDocumentTrail: () => ({ data: { links: [], history: [] }, isLoading: false, isError: false }),
  useAddNote: () => mut(),
}));
const toastSuccess = vi.fn();
vi.mock("sonner", () => ({ toast: { success: (...a: unknown[]) => toastSuccess(...a), error: vi.fn() } }));
vi.mock("@/lib/query/purchase-orders", () => ({
  useSupplierSearch: () => ({ data: [{ id: 2, supplier_name: "โรงงานผ้า", contact_name: null, phone: null }], isFetching: false }),
}));
vi.mock("@/lib/query/reports", () => ({ useReportExport: () => ({ running: false, run: exportRun }) }));

import { ApAgingView } from "./ap-aging-view";
import { BillPage } from "./bill-page";
import { BillsView } from "./bills-view";
import { VoucherPage } from "./voucher-page";
import { VouchersView } from "./vouchers-view";

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  search = "";
  openBills = [billRow];
  stillOther = false;
  resetTrail();
  bill = billDetail();
  expenses = expenseList();
  for (const m of [saveMut, actionMut, recordMut, removeMut, voidMut]) {
    m.mutate.mockReset();
    m.mutateAsync.mockReset();
  }
  for (const f of [push, replace, toastSuccess]) f.mockReset();
  exportRun.mockReset();
  billsQuery.mockReset();
});

describe("supplier bills", () => {
  it("lists bills and maps the Open tab to the payment filter", async () => {
    search = "status=OPEN";
    wrap(<BillsView />);
    expect(screen.getByText("BL-2026-0001")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Unpaid" })).toHaveAttribute("aria-selected", "true");
    expect(billsQuery).toHaveBeenLastCalledWith(expect.objectContaining({ payment: "open" }));
    expect(billsQuery.mock.lastCall?.[0]).not.toHaveProperty("status");
  });

  it("new bill from a PO: prefills only what is left to bill and sends lines, not totals", async () => {
    wrap(<BillsView />);
    await userEvent.click(screen.getByRole("button", { name: "New bill" }));
    const form = await screen.findByRole("dialog", { name: "New supplier bill" });
    await userEvent.click(within(form).getByRole("combobox", { name: "Search suppliers" }));
    await userEvent.click(within(await screen.findByRole("option", { name: /โรงงานผ้า/ })).getByRole("button"));
    // UI pack 2 select: open the list, then pick the option.
    await userEvent.click(within(form).getByLabelText(/^Purchase order/));
    await userEvent.click(await screen.findByRole("option", { name: /^PO-000007/ }));

    expect(within(form).getAllByLabelText("Quantity")).toHaveLength(1);
    expect(within(form).getByText("Left to bill 5.000")).toBeInTheDocument();
    await userEvent.type(within(form).getByLabelText(/^VAT/), "35");
    await userEvent.type(within(form).getByLabelText(/^Their invoice number/), " INV-99 ");
    expect(within(form).getByRole("region", { name: "Total (preview)" })).toHaveTextContent("535.00");
    await userEvent.click(within(form).getByRole("button", { name: "Save draft" }));

    await waitFor(() => expect(saveMut.mutate).toHaveBeenCalledTimes(1));
    expect(saveMut.mutate.mock.calls[0][0]).toEqual({
      id: null,
      payload: {
        supplier_id: 2, purchase_order_id: 7, supplier_invoice_no: "INV-99", supplier_invoice_date: null, credit_days: null,
        discount_amount: "0", vat_amount: "35", notes: null,
        items: [{ purchase_order_item_id: 70, product_id: 8, expense_account_id: null, description: "ผ้า", quantity: "5.000", unit_price: "100.00" }],
      },
    });
    // Goods go to stock, so a purchase order line has no expense category.
    expect(within(form).queryByLabelText(/^Expense category/)).toBeNull();
  });

  it("each line without a product names its expense, starting from what this supplier's last bill was for", async () => {
    expenses = { ...expenses, last_used_id: 53 };
    wrap(<BillsView />);
    await userEvent.click(screen.getByRole("button", { name: "New bill" }));
    const form = await screen.findByRole("dialog", { name: "New supplier bill" });
    await userEvent.click(within(form).getByRole("combobox", { name: "Search suppliers" }));
    await userEvent.click(within(await screen.findByRole("option", { name: /โรงงานผ้า/ })).getByRole("button"));

    expect(within(form).getByLabelText(/^Expense category/)).toHaveTextContent("Rent");
    await userEvent.type(within(form).getByLabelText("Description"), "Shop rent");
    await userEvent.type(within(form).getByLabelText("Unit price"), "1000");
    await userEvent.click(within(form).getByRole("button", { name: "Add line" }));
    await userEvent.type(within(form).getAllByLabelText("Description")[1], "Shelf");
    await userEvent.type(within(form).getAllByLabelText("Unit price")[1], "500");
    const second = within(form).getAllByLabelText(/^Expense category/)[1];
    await userEvent.click(second);
    expect(await screen.findByRole("option", { name: /Not chosen \(goes to Miscellaneous\)/ })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("option", { name: /Warehouse equipment \(asset\)/ }));
    await userEvent.click(within(form).getByRole("button", { name: "Save draft" }));

    await waitFor(() => expect(saveMut.mutate).toHaveBeenCalledTimes(1));
    expect(saveMut.mutate.mock.calls[0][0].payload.items.map((i: { expense_account_id: number }) => i.expense_account_id)).toEqual([53, 12]);
  });

  it("a draft keeps a category that was turned off since, and says to choose another", async () => {
    const gone = { id: 99, code: "5299", name_th: "ค่าเก่า", name_en: "Old cost", account_type: "EXPENSE" };
    bill = billDetail({ status: "DRAFT", bill_number: null, purchase_order_id: null, po_number: null, items: [
      { id: 1, line_no: 1, purchase_order_item_id: null, product_id: null, expense_account: gone, description: "x",
        quantity: "1.000", unit_price: "1.00", line_total: "1.00" }] });
    wrap(<BillPage id={4} />);
    expect(within(screen.getByRole("region", { name: "Lines" })).getByText("Old cost")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const form = await screen.findByRole("dialog", { name: /^Edit/ });
    expect(within(form).getByLabelText(/^Expense category/)).toHaveTextContent("Old cost");
    expect(within(form).getByText("This category is turned off. Choose another one")).toBeInTheDocument();
  });

  it("refuses more than was received before calling the server", async () => {
    wrap(<BillsView />);
    await userEvent.click(screen.getByRole("button", { name: "New bill" }));
    const form = await screen.findByRole("dialog", { name: "New supplier bill" });
    await userEvent.click(within(form).getByRole("combobox", { name: "Search suppliers" }));
    await userEvent.click(within(await screen.findByRole("option", { name: /โรงงานผ้า/ })).getByRole("button"));
    // UI pack 2 select: open the list, then pick the option.
    await userEvent.click(within(form).getByLabelText(/^Purchase order/));
    await userEvent.click(await screen.findByRole("option", { name: /^PO-000007/ }));
    const qty = within(form).getByLabelText("Quantity");
    await userEvent.clear(qty);
    await userEvent.type(qty, "6");
    await userEvent.click(within(form).getByRole("button", { name: "Save draft" }));
    expect(await within(form).findByText("More than received and not yet billed")).toBeInTheDocument();
    expect(saveMut.mutate).not.toHaveBeenCalled();
  });

  it("a row opens the page of the bill, and saving a new one leads there too", async () => {
    saveMut.mutate.mockImplementation((_p: unknown, opts: { onSuccess: (b: unknown) => void }) => opts.onSuccess({ ...billDetail(), id: 12 }));
    wrap(<BillsView />);
    await userEvent.click(screen.getByText("BL-2026-0001"));
    expect(push).toHaveBeenCalledWith("/supplier-bills/4");
    await userEvent.click(screen.getByRole("button", { name: "New bill" }));
    const form = await screen.findByRole("dialog", { name: "New supplier bill" });
    await userEvent.click(within(form).getByRole("combobox", { name: "Search suppliers" }));
    await userEvent.click(within(await screen.findByRole("option", { name: /โรงงานผ้า/ })).getByRole("button"));
    await userEvent.type(within(form).getByLabelText("Description"), "Rent");
    await userEvent.type(within(form).getByLabelText("Unit price"), "1000");
    await userEvent.click(within(form).getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(push).toHaveBeenLastCalledWith("/supplier-bills/12"));
  });
});

/** The box, from the blue button of the bill's page. */
async function payFromBill() {
  wrap(<BillPage id={4} />);
  await userEvent.click(screen.getByRole("button", { name: "Pay the supplier" }));
  return screen.findByRole("dialog", { name: "Pay supplier bills" });
}
const unfold = (form: HTMLElement, name: string) => userEvent.click(within(form).getByRole("button", { name }));
const menu = async () => {
  await userEvent.click(screen.getByRole("button", { name: "More" }));
  return within(await screen.findByRole("menu"));
};

describe("the page of a supplier's bill", () => {
  it("shows what it says, what is still to be paid and its files", () => {
    wrap(<BillPage id={4} />);
    expect(screen.getByRole("heading", { level: 1, name: "BL-2026-0001" })).toBeInTheDocument();
    expect(screen.getByText("Unpaid")).toBeInTheDocument();
    expect(screen.getByText("฿535.00 to pay, due 31/12/2026.")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Details" })).getByText("INV-99")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Lines" })).toHaveTextContent(/Subtotal฿500\.00VAT฿35\.00Total฿535\.00$/);
    expect(screen.getByTestId("files")).toHaveTextContent("SUPPLIER_BILL 4 ISSUED");
    // it came on the supplier's paper: there is none of ours to show
    expect(screen.queryByRole("button", { name: "View document" })).toBeNull();
  });

  it("is paid in a box that starts from what is owed, takes the tax off and stays on the page", async () => {
    recordMut.mutate.mockImplementation((_p: unknown, opts: { onSuccess: (v: unknown) => void }) => opts.onSuccess(voucher));
    const form = await payFromBill();
    const amount = within(form).getByLabelText("Amount paid");
    expect(amount).toHaveValue("535.00");
    expect(within(form).getByText(/their ref INV-99/)).toBeInTheDocument();
    await unfold(form, "We withheld tax");
    await userEvent.click(within(form).getByRole("button", { name: "3% services" })); // X3: 3% of 500, before VAT
    expect(amount).toHaveValue("520.00");
    expect(within(form).getByLabelText(/^Withholding tax/)).toHaveValue("15.00");
    await userEvent.click(within(form).getByRole("button", { name: "No tax" }));
    expect(amount).toHaveValue("535.00");
    await userEvent.clear(amount);
    await userEvent.type(amount, "530");
    await userEvent.type(within(form).getByLabelText(/^Withholding tax/), "5");
    await userEvent.click(within(form).getByRole("button", { name: "Record and issue voucher" }));

    await waitFor(() => expect(recordMut.mutate).toHaveBeenCalledTimes(1));
    const payload = recordMut.mutate.mock.calls[0][0];
    expect(payload).toMatchObject({
      supplier_id: 2, method: "TRANSFER",
      allocations: [{ supplier_bill_id: 4, amount: "530", wht_amount: "5", wht_certificate_no: null }],
    });
    expect(payload.client_request_id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(push).not.toHaveBeenCalled();
    const [said, { action }] = toastSuccess.mock.calls[0];
    expect(said).toBe("Recorded PV-2026-0001");
    act(() => action.onClick());
    expect(push).toHaveBeenCalledWith("/payment-vouchers/9");
  });

  it("the supplier's other bills are folded away, with nothing put on them", async () => {
    openBills = [{ ...billRow, id: 3, bill_number: "BL-2026-0000", supplier_invoice_no: null, balance: "80.00" }, billRow];
    const form = await payFromBill();
    expect(within(form).getByLabelText("Amount paid")).toHaveValue("535.00");
    await unfold(form, "Pay other bills of this supplier too (1)");
    const other = within(form).getByLabelText("Amount paid for BL-2026-0000");
    expect(other).toHaveValue("");
    await userEvent.type(other, "80.01");
    await userEvent.click(within(form).getByRole("button", { name: "Record and issue voucher" }));
    expect(await within(form).findByText("More than the balance")).toBeInTheDocument();
    expect(recordMut.mutate).not.toHaveBeenCalled();
  });

  it("a paid one can't be voided until its vouchers are, and says so", async () => {
    bill = billDetail({ paid_total: "535.00", balance: "0.00", payment_status: "PAID",
      payments: [{ id: 9, voucher_number: "PV-2026-0001", status: "ISSUED", paid_date: "2026-12-02", method: "TRANSFER",
        amount: "530.00", wht_amount: "5.00" }] });
    wrap(<BillPage id={4} />);
    expect(screen.queryByRole("button", { name: "Pay the supplier" })).toBeNull();
    const paid = within(screen.getByRole("region", { name: "Payments" }));
    expect(paid.getByRole("link", { name: "PV-2026-0001" })).toHaveAttribute("href", "/payment-vouchers/9");
    expect(paid.getByText(/Withholding tax/)).toHaveTextContent("฿5.00");
    const entry = (await menu()).getByRole("menuitem", { name: /^Void/ });
    expect(entry).toHaveAttribute("aria-disabled", "true");
    expect(entry).toHaveTextContent("Void its payment vouchers first.");
  });

  it("an unpaid one is voided with a reason", async () => {
    actionMut.mutateAsync.mockResolvedValue(billDetail({ status: "VOID" }));
    wrap(<BillPage id={4} />);
    await userEvent.click((await menu()).getByRole("menuitem", { name: "Void" }));
    const question = await screen.findByRole("dialog", { name: "Void BL-2026-0001?" });
    await userEvent.type(within(question).getByLabelText("Reason (required)"), "sent twice");
    await userEvent.click(within(question).getByRole("button", { name: "Void" }));
    await waitFor(() => expect(actionMut.mutateAsync).toHaveBeenCalledWith({ id: 4, action: "void", reason: "sent twice" }));
  });

  it("a draft is issued after a question, or deleted, which leads back to the list", async () => {
    bill = billDetail({ status: "DRAFT", bill_number: null, payment_status: null, bill_date: null, due_date: null });
    actionMut.mutateAsync.mockResolvedValue(billDetail());
    removeMut.mutateAsync.mockResolvedValue({ id: 4 });
    wrap(<BillPage id={4} />);
    await userEvent.click(screen.getByRole("button", { name: "Issue" }));
    const question = await screen.findByRole("dialog", { name: "Issue Draft #4?" });
    await userEvent.click(within(question).getByRole("button", { name: "Issue" }));
    await waitFor(() => expect(actionMut.mutateAsync).toHaveBeenCalledWith({ id: 4, action: "issue", reason: undefined }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await userEvent.click((await menu()).getByRole("menuitem", { name: "Delete draft" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Delete Draft #4?" })).getByRole("button", { name: "Delete draft" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/supplier-bills"));
    expect(removeMut.mutateAsync).toHaveBeenCalledWith(4);
  });
});

describe("payment vouchers and AP aging", () => {
  it("a row opens the page of the voucher: what was paid, the tax kept back and the bills", () => {
    wrap(<VoucherPage id={9} />);
    expect(screen.getByRole("heading", { level: 1, name: "PV-2026-0001" })).toBeInTheDocument();
    const table = within(screen.getByRole("region", { name: "Bills paid" }));
    expect(table.getByRole("link", { name: "BL-2026-0001" })).toHaveAttribute("href", "/supplier-bills/4");
    expect(table.getByText("their ref INV-99")).toBeInTheDocument();
    expect(table.getByText("Settled on bills").nextSibling).toHaveTextContent("฿535.00");
    expect(table.getByText(/50 Tawi/)).toBeInTheDocument();
    expect(screen.getByTestId("files")).toHaveTextContent("PAYMENT_VOUCHER 9 ISSUED");
    expect(screen.getByRole("button", { name: "View document" })).toBeInTheDocument();
  });

  it("is voided with a reason", async () => {
    voidMut.mutateAsync.mockResolvedValue({ ...voucher, status: "VOID" });
    wrap(<VoucherPage id={9} />);
    await userEvent.click((await menu()).getByRole("menuitem", { name: "Void" }));
    const question = await screen.findByRole("dialog", { name: "Void PV-2026-0001?" });
    await userEvent.type(within(question).getByLabelText("Reason (required)"), "wrong account");
    await userEvent.click(within(question).getByRole("button", { name: "Void" }));
    await waitFor(() => expect(voidMut.mutateAsync).toHaveBeenCalledWith({ id: 9, reason: "wrong account" }));
  });

  it("from the list the supplier is chosen first; it ends on the voucher", async () => {
    recordMut.mutate.mockImplementation((_p: unknown, opts: { onSuccess: (v: unknown) => void }) => opts.onSuccess(voucher));
    wrap(<VouchersView />);
    await userEvent.click(screen.getByText("PV-2026-0001"));
    expect(push).toHaveBeenLastCalledWith("/payment-vouchers/9");
    push.mockReset();
    await userEvent.click(screen.getByRole("button", { name: "Pay bills" }));
    const form = await screen.findByRole("dialog", { name: "Pay supplier bills" });
    expect(within(form).queryByLabelText("Amount paid")).toBeNull();
    await userEvent.click(within(form).getByRole("combobox", { name: "Search suppliers" }));
    await userEvent.click(within(await screen.findByRole("option", { name: /โรงงานผ้า/ })).getByRole("button"));
    expect(within(form).getByLabelText("Amount paid")).toHaveValue("535.00"); // their one unpaid bill
    await userEvent.click(within(form).getByRole("button", { name: "Record and issue voucher" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/payment-vouchers/9"));
  });

  it("never offers the bills of the supplier that was chosen before", async () => {
    stillOther = true;
    wrap(<VouchersView />);
    await userEvent.click(screen.getByRole("button", { name: "Pay bills" }));
    const form = await screen.findByRole("dialog", { name: "Pay supplier bills" });
    await userEvent.click(within(form).getByRole("combobox", { name: "Search suppliers" }));
    await userEvent.click(within(await screen.findByRole("option", { name: /โรงงานผ้า/ })).getByRole("button"));
    expect(within(form).getByText("Loading unpaid bills…")).toBeInTheDocument();
    expect(within(form).queryByLabelText("Amount paid")).toBeNull();
  });

  it("AP aging shows a supplier row and exports with the as-of date", async () => {
    wrap(<ApAgingView />);
    expect(within(screen.getByRole("table")).getByRole("link", { name: "โรงงานผ้า" }))
      .toHaveAttribute("href", expect.stringContaining("/supplier-bills?status=OPEN"));
    // Phone cards (UAT U4) carry the same link and the total.
    expect(within(screen.getByRole("list")).getByRole("link", { name: "โรงงานผ้า" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Export Excel/ }));
    expect(exportRun).toHaveBeenCalledWith("/api/bff/supplier-bills/ap-aging/export", expect.objectContaining({ as_of: expect.any(String) }));
  });
});
