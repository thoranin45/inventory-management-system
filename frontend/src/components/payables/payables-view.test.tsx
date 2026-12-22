import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

let search = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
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
const mut = () => ({ mutate: vi.fn(), isPending: false, isError: false, error: undefined });
const saveMut = mut();
const actionMut = mut();
const recordMut = mut();
const exportRun = vi.fn();
const billsQuery = vi.fn();

vi.mock("@/components/documents/attachments", () => ({
  AttachmentsSection: ({ type, id, status }: { type: string; id: number; status: string }) => <div data-testid="files">{`${type} ${id} ${status}`}</div>,
  FileCount: ({ n }: { n?: number }) => (n ? <span>{`${n} files`}</span> : null),
}));
vi.mock("@/lib/query/payables", () => ({
  useBills: (q: Record<string, unknown>) => {
    billsQuery(q);
    return page([billRow]);
  },
  useBill: () => ({ data: bill, isLoading: false, isError: false, refetch: vi.fn() }),
  useBillablePos: () => ({
    data: { items: [{ id: 7, po_number: "PO-000007", status: "RECEIVED", created_at: null, billable_amount: "500.00" }] },
    isLoading: false, isError: false, refetch: vi.fn(),
  }),
  useExpenseAccounts: () => ({ data: expenses, isLoading: false, isError: false, refetch: vi.fn() }),
  usePoLines: (id: number | null) => ({ data: id ? poLines : undefined, isLoading: false, isError: false, refetch: vi.fn() }),
  useSaveBillDraft: () => saveMut,
  useDeleteBillDraft: () => mut(),
  useBillAction: () => actionMut,
  useVouchers: () => page([voucher]),
  useVoucher: () => ({ data: voucher, isLoading: false, isError: false, refetch: vi.fn() }),
  useRecordVoucher: () => recordMut,
  useVoidVoucher: () => mut(),
  openVoucherPdf: vi.fn(),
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
vi.mock("@/lib/query/purchase-orders", () => ({
  useSupplierSearch: () => ({ data: [{ id: 2, supplier_name: "โรงงานผ้า", contact_name: null, phone: null }], isFetching: false }),
}));
vi.mock("@/lib/query/reports", () => ({ useReportExport: () => ({ running: false, run: exportRun }) }));

import { ApAgingView } from "./ap-aging-view";
import { BillsView } from "./bills-view";
import { VouchersView } from "./vouchers-view";

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  search = "";
  bill = billDetail();
  expenses = expenseList();
  for (const m of [saveMut, actionMut, recordMut]) m.mutate.mockReset();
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
    search = "open=4";
    const gone = { id: 99, code: "5299", name_th: "ค่าเก่า", name_en: "Old cost", account_type: "EXPENSE" };
    bill = billDetail({ status: "DRAFT", bill_number: null, purchase_order_id: null, po_number: null, items: [
      { id: 1, line_no: 1, purchase_order_item_id: null, product_id: null, expense_account: gone, description: "x",
        quantity: "1.000", unit_price: "1.00", line_total: "1.00" }] });
    wrap(<BillsView />);
    const detail = await screen.findByRole("dialog", { name: "Supplier bill" });
    expect(detail).toHaveTextContent("Expense category: Old cost");
    await userEvent.click(within(detail).getByRole("button", { name: "Edit" }));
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

  it("an issued bill with a balance can be paid: the voucher form opens with that bill prefilled", async () => {
    search = "open=4";
    wrap(<BillsView />);
    const detail = await screen.findByRole("dialog", { name: "Supplier bill" });
    expect(within(detail).getByText("Unpaid")).toBeInTheDocument();
    expect(within(detail).getByRole("button", { name: "Void" })).toBeInTheDocument();
    expect(within(detail).getByTestId("files")).toHaveTextContent("SUPPLIER_BILL 4 ISSUED");
    await userEvent.click(within(detail).getByRole("button", { name: "Pay" }));

    const form = await screen.findByRole("dialog", { name: "Pay supplier bills" });
    const amount = within(form).getByLabelText("Amount paid");
    expect(amount).toHaveValue("535.00");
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
  });

  it("a paid bill can't be voided from here", async () => {
    bill = billDetail({ paid_total: "535.00", balance: "0.00", payment_status: "PAID",
      payments: [{ id: 9, voucher_number: "PV-2026-0001", status: "ISSUED", paid_date: "2026-12-02", method: "TRANSFER",
        amount: "530.00", wht_amount: "5.00" }] });
    search = "open=4";
    wrap(<BillsView />);
    const detail = await screen.findByRole("dialog", { name: "Supplier bill" });
    expect(within(detail).queryByRole("button", { name: "Void" })).toBeNull();
    expect(within(detail).queryByRole("button", { name: "Pay" })).toBeNull();
    expect(within(detail).getByRole("button", { name: "PV-2026-0001" })).toBeInTheDocument();
  });

  it("a draft can be issued after a confirm", async () => {
    bill = billDetail({ status: "DRAFT", bill_number: null, payment_status: null, bill_date: null, due_date: null });
    search = "open=4";
    wrap(<BillsView />);
    const detail = await screen.findByRole("dialog", { name: "Supplier bill" });
    await userEvent.click(within(detail).getByRole("button", { name: "Issue" }));
    const confirm = await screen.findByRole("dialog", { name: /Issue BL-2026-0001|Issue Draft #4/ });
    await userEvent.click(within(confirm).getByRole("button", { name: "Issue" }));
    expect(actionMut.mutate).toHaveBeenCalledWith(expect.objectContaining({ id: 4, action: "issue" }), expect.anything());
  });
});

describe("payment vouchers and AP aging", () => {
  it("lists vouchers and shows the WHT split in the detail", async () => {
    search = "open=9";
    wrap(<VouchersView />);
    const detail = await screen.findByRole("dialog", { name: "Payment voucher" });
    expect(within(detail).getAllByText("PV-2026-0001").length).toBeGreaterThan(0);
    expect(within(detail).getByRole("button", { name: "BL-2026-0001" })).toBeInTheDocument();
    expect(within(detail).getByText("Settled on bills")).toBeInTheDocument();
    expect(within(detail).getByTestId("files")).toHaveTextContent("PAYMENT_VOUCHER 9 ISSUED");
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
