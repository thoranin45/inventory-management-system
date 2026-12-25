import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { resetTrail } from "@/lib/doc-trail";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push }),
  usePathname: () => "/invoices",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role: "admin" } }) }));

const invRow = {
  id: 5, invoice_number: "INV-2026-0001", status: "ISSUED", is_overdue: false, sales_order_id: 63,
  sales_order_number: "SO-000063", customer_id: 3, customer_name: "ร้านลูกค้าดี", issue_date: "2026-11-27",
  due_date: "2026-12-27", credit_days: 30, vat_amount: "45.79", grand_total: "700.00", adjusted_total: "0.00", balance: "700.00",
  payment_status: "UNPAID", paid_total: "0.00", created_at: null, updated_at: null,
};
const invRow2 = { ...invRow, id: 6, invoice_number: "INV-2026-0002", balance: "250.00", payment_status: "PARTIAL" };
let openInvoices: object[] = [invRow, invRow2];
const invDetail = (over: Record<string, unknown> = {}) => ({
  ...invRow, quotation_id: null, quotation_number: null, notes: null,
  customer_snapshot: { name: "ร้านลูกค้าดี" }, seller_snapshot: { vat_registered: false },
  subtotal: "700.00", discount_total: "0.00", vat_base: "700.00", vat_amount: "0.00",
  void_reason: null, issued_at: null, voided_at: null,
  items: [{ id: 11, line_no: 1, item_type: "PRODUCT", product_id: 8, description: "ถุงมือ", quantity: "1.000", unit_price: "700.00",
    discount_amount: "0.00", line_total: "700.00", adjusted_amount: "0.00" }],
  adjustments: [], return_receipts: [], payments: [],
  ...over,
});
let invoice = invDetail();
let billing: object | undefined;
const page = <T,>(items: T[]) => ({
  data: { items, pagination: { page: 1, page_size: 20, total_items: items.length, total_pages: 1 } },
  isLoading: false, isFetching: false, isError: false, error: undefined, refetch: vi.fn(),
});
const mut = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false, isError: false, error: undefined });
const recordMut = mut();
const voidMut = mut();
const saveBillingMut = mut();
const billingMut = mut();
const exportRun = vi.fn();

vi.mock("@/lib/query/invoices", () => ({
  useInvoices: () => page(openInvoices),
  useInvoice: () => ({ data: invoice, isLoading: false, isError: false, refetch: vi.fn() }),
  useRevenueSummary: () => ({ data: undefined }),
  useInvoiceAction: () => mut(),
  useDeleteInvoiceDraft: () => mut(),
  useSaveInvoiceDraft: () => mut(),
  openInvoicePdf: vi.fn(),
  useAdjustment: () => ({ data: undefined, isLoading: true }),
  useAdjustmentAction: () => mut(),
  useDeleteAdjustmentDraft: () => mut(),
  useSaveAdjustmentDraft: () => mut(),
  openAdjustmentPdf: vi.fn(),
}));

vi.mock("@/lib/query/document-trail", () => ({
  useDocumentTrail: () => ({ data: { links: [], history: [] }, isLoading: false, isError: false }),
  useAddNote: () => mut(),
}));
const receipt = {
  id: 9, receipt_number: "RC-2026-0001", status: "ISSUED", customer_id: 3, customer_name: "ร้านลูกค้าดี",
  received_date: "2026-11-27", method: "TRANSFER", reference: "KBANK 1", amount_total: "693.00", wht_total: "7.00",
  settled_total: "700.00", created_at: null, notes: null, customer_snapshot: null, seller_snapshot: null,
  void_reason: null, voided_at: null,
  allocations: [{ id: 1, line_no: 1, invoice_id: 5, invoice_number: "INV-2026-0001", invoice_issue_date: "2026-11-27",
    invoice_total: "700.00", amount: "693.00", wht_amount: "7.00", wht_certificate_no: "W-1" }],
};
vi.mock("@/components/documents/attachments", () => ({
  AttachmentsSection: ({ type, id, status }: { type: string; id: number; status: string }) => <div data-testid="files">{`${type} ${id} ${status}`}</div>,
  FileCount: ({ n }: { n?: number }) => (n ? <span>{`${n} files`}</span> : null),
}));
vi.mock("@/lib/query/payments", () => ({
  useReceipts: () => page([receipt]),
  useReceipt: () => ({ data: receipt, isLoading: false, isError: false, refetch: vi.fn() }),
  useRecordPayment: () => recordMut,
  useVoidReceipt: () => voidMut,
  openReceiptPdf: vi.fn(),
  useBillingNotes: () => page([]),
  useBillingNote: () => ({ data: billing, isLoading: billing === undefined, isError: false }),
  useSaveBillingDraft: () => saveBillingMut,
  useDeleteBillingDraft: () => mut(),
  useBillingAction: () => billingMut,
  openBillingPdf: vi.fn(),
  useArAging: () => ({
    data: {
      as_of: "2026-11-27",
      buckets: ["not_due", "days_1_30", "days_31_60", "days_61_90", "days_over_90"],
      rows: [{ customer_id: 3, customer_name: "ร้านลูกค้าดี", oldest_due_date: "2026-11-01", not_due: "700.00",
        days_1_30: "250.00", days_31_60: "0.00", days_61_90: "0.00", days_over_90: "0.00", total: "950.00", invoice_count: 2 }],
      totals: { not_due: "700.00", days_1_30: "250.00", days_31_60: "0.00", days_61_90: "0.00", days_over_90: "0.00",
        total: "950.00", invoice_count: 2 },
    },
    isLoading: false, isError: false, isFetching: false, refetch: vi.fn(),
  }),
}));
vi.mock("@/lib/query/sales", () => ({
  useCustomerSearch: () => ({ data: [{ id: 3, customer_name: "ร้านลูกค้าดี", phone: null, email: null }], isFetching: false }),
}));
const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { success: (...a: unknown[]) => toastSuccess(...a), error: (...a: unknown[]) => toastError(...a) } }));
const binary = vi.fn();
vi.mock("@/lib/api/binary", () => ({ bffBinary: (path: string) => binary(path) }));
const printPdf = vi.fn();
vi.mock("@/lib/pdf/print", () => ({ usePrintPdf: () => printPdf }));
vi.mock("@/lib/query/reports", () => ({ useReportExport: () => ({ running: false, run: exportRun }) }));

import { InvoicePage } from "@/components/invoices/invoice-page";
import { LanguageProvider } from "@/lib/i18n/client";
import { ArAgingView } from "./ar-aging-view";
import { BillingPage } from "./billing-page";
import { BillingView } from "./billing-view";
import { ReceiptPage } from "./receipt-page";
import { ReceiptsView } from "./receipts-view";

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

/** The box, from the blue button of the invoice's page. */
async function payFromInvoice() {
  wrap(<InvoicePage id={5} />);
  await userEvent.click(screen.getByRole("button", { name: "Receive payment" }));
  return screen.findByRole("dialog", { name: "Record payment" });
}

/** A part of the box that is folded away until it is needed. */
async function unfold(form: HTMLElement, name: string | RegExp) {
  const button = within(form).getByRole("button", { name });
  expect(button).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
}

async function voidFromMenu() {
  await userEvent.click(screen.getByRole("button", { name: "More" }));
  return within(await screen.findByRole("menu")).getByRole("menuitem", { name: /^Void/ });
}

beforeEach(() => {
  resetTrail();
  openInvoices = [invRow, invRow2];
  invoice = invDetail();
  billing = undefined;
  for (const m of [recordMut, voidMut, saveBillingMut, billingMut]) {
    m.mutate.mockReset();
    m.mutateAsync.mockReset();
  }
  push.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  exportRun.mockReset();
});

describe("record payment", () => {
  it("from an invoice: prefills its balance, takes WHT and sends one keyed receipt", async () => {
    const form = await payFromInvoice();
    expect(screen.getByText("Unpaid")).toBeInTheDocument();
    const amount = within(form).getByLabelText("Amount received");
    expect(amount).toHaveValue("700.00");
    // the customer's other invoice is there, but nothing is put on it
    expect(within(form).getByLabelText("Amount received for INV-2026-0002")).toHaveValue("");
    await userEvent.clear(amount);
    await userEvent.type(amount, "693");
    await unfold(form, "The customer withheld tax");
    await userEvent.type(within(form).getByLabelText("Withholding tax"), "7");
    await userEvent.type(within(form).getByLabelText("WHT certificate number"), "W-1");
    expect(within(form).getByRole("region", { name: "Total (preview)" })).toHaveTextContent("700.00");
    await userEvent.click(within(form).getByRole("button", { name: "Record and issue receipt" }));

    await waitFor(() => expect(recordMut.mutate).toHaveBeenCalledTimes(1));
    const payload = recordMut.mutate.mock.calls[0][0];
    expect(payload).toMatchObject({
      customer_id: 3, method: "TRANSFER", reference: null,
      allocations: [{ invoice_id: 5, amount: "693", wht_amount: "7", wht_certificate_no: "W-1" }],
    });
    expect(payload.client_request_id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });

  it("X3: works out the tax from the amount before VAT, only on the invoices being paid", async () => {
    const form = await payFromInvoice();
    await unfold(form, "The customer withheld tax");
    expect(within(form).getAllByRole("group", { name: /^Work out withholding tax/ })).toHaveLength(1);
    await userEvent.click(within(form).getByRole("button", { name: "3% services" }));
    expect(within(form).getByLabelText("Amount received")).toHaveValue("680.37");
    expect(within(form).getByText("3% of ฿654.21 (before VAT)")).toBeInTheDocument();
    await userEvent.click(within(form).getByRole("button", { name: "Record and issue receipt" }));
    await waitFor(() => expect(recordMut.mutate).toHaveBeenCalledTimes(1));
    expect(recordMut.mutate.mock.calls[0][0]).toMatchObject({ allocations: [{ invoice_id: 5, amount: "680.37", wht_amount: "19.63" }] });
  });

  it("refuses more than the balance before calling the server", async () => {
    const form = await payFromInvoice();
    await unfold(form, "Pay other invoices of this customer too (1)");
    await userEvent.type(within(form).getByLabelText("Amount received for INV-2026-0002"), "300");
    await userEvent.click(within(form).getByRole("button", { name: "Record and issue receipt" }));
    expect(await within(form).findByText("More than the balance")).toBeInTheDocument();
    expect(recordMut.mutate).not.toHaveBeenCalled();
  });

  it("starts from what the order was marked with, and says so", async () => {
    openInvoices = [invRow2, { ...invRow, order_paid: { amount: "650.00", paid_on: "2026-11-20", method: "CASH" } }]; // an older one is open too
    const form = await payFromInvoice();
    expect(within(form).getByText(/SO-000063 was marked as paid: ฿650.00 on/)).toBeInTheDocument();
    expect(within(form).getByLabelText("Amount received")).toHaveValue("650.00");
    expect(within(form).getByRole("radio", { name: "Cash" })).toBeChecked();
    await userEvent.click(within(form).getByRole("button", { name: "Record and issue receipt" }));
    await waitFor(() => expect(recordMut.mutate).toHaveBeenCalled());
    expect(recordMut.mutate.mock.calls[0][0]).toMatchObject({ received_date: "2026-11-20", method: "CASH", allocations: [{ invoice_id: 5, amount: "650.00" }] });
  });

  it("stays on the invoice's page once it is recorded, and offers the receipt", async () => {
    recordMut.mutate.mockImplementation((_p: unknown, opts: { onSuccess: (r: unknown) => void }) => opts.onSuccess(receipt));
    const form = await payFromInvoice();
    await userEvent.click(within(form).getByRole("radio", { name: "Cash" }));
    await userEvent.click(within(form).getByRole("button", { name: "Record and issue receipt" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(recordMut.mutate.mock.calls[0][0]).toMatchObject({ method: "CASH", allocations: [{ invoice_id: 5, amount: "700.00" }] });
    expect(push).not.toHaveBeenCalled();

    const [said, { action }] = toastSuccess.mock.calls[0];
    expect(said).toBe("Recorded RC-2026-0001");
    expect(action.label).toBe("Open the receipt");
    act(() => action.onClick());
    expect(push).toHaveBeenCalledWith("/payment-receipts/9");
  });

  it("from the list: the customer first, then their one unpaid invoice is filled in; it ends on the receipt", async () => {
    openInvoices = [invRow];
    recordMut.mutate.mockImplementation((_p: unknown, opts: { onSuccess: (r: unknown) => void }) => opts.onSuccess(receipt));
    wrap(<ReceiptsView />);
    await userEvent.click(screen.getByRole("button", { name: "Record payment" }));
    const form = await screen.findByRole("dialog", { name: "Record payment" });
    expect(within(form).queryByLabelText("Amount received")).toBeNull();
    await userEvent.type(within(form).getByRole("combobox"), "ร้าน");
    await userEvent.click(within(await screen.findByRole("option", { name: /ร้านลูกค้าดี/ })).getByRole("button"));
    expect(within(form).getByLabelText("Amount received")).toHaveValue("700.00");
    await userEvent.click(within(form).getByRole("button", { name: "Record and issue receipt" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/payment-receipts/9"));
  });

  it("with several unpaid invoices and none asked for, nothing is filled in", async () => {
    wrap(<ReceiptsView />);
    await userEvent.click(screen.getByRole("button", { name: "Record payment" }));
    const form = await screen.findByRole("dialog", { name: "Record payment" });
    await userEvent.type(within(form).getByRole("combobox"), "ร้าน");
    await userEvent.click(within(await screen.findByRole("option", { name: /ร้านลูกค้าดี/ })).getByRole("button"));
    expect(within(form).getByLabelText("Amount received for INV-2026-0001")).toHaveValue("");
    expect(within(form).getByLabelText("Amount received for INV-2026-0002")).toHaveValue("");
    await userEvent.click(within(form).getByRole("button", { name: "Record and issue receipt" }));
    expect(await within(form).findByText("Enter an amount for at least one invoice.")).toBeInTheDocument();
    expect(recordMut.mutate).not.toHaveBeenCalled();
  });

  it("an invoice with an issued receipt cannot be voided and lists the payment", async () => {
    invoice = invDetail({
      balance: "0.00", payment_status: "PAID", paid_total: "700.00",
      payments: [{ id: 9, receipt_number: "RC-2026-0001", status: "ISSUED", received_date: "2026-11-27",
        method: "TRANSFER", amount: "693.00", wht_amount: "7.00" }],
    });
    wrap(<InvoicePage id={5} />);
    expect(screen.queryByRole("button", { name: "Receive payment" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "RC-2026-0001" })).toHaveAttribute("href", "/payment-receipts/9");
    expect(screen.getByText("Nothing is owed any more. Nothing left to do.")).toBeInTheDocument();
    const entry = await voidFromMenu();
    expect(entry).toHaveAttribute("aria-disabled", "true");
    expect(entry).toHaveTextContent("Void its receipts first.");
  });

  it("F4a: an issued invoice shows its cost, profit and a missing-cost warning", async () => {
    invoice = invDetail({
      items: [{ ...invDetail().items[0], cost_total: "400.00", cost_missing_quantity: "1.000" }],
      cost_summary: { revenue: "700.00", cogs: "400.00", gross_profit: "300.00", margin_percent: "42.86",
        cost_missing_quantity: "1.000", cost_complete: false },
    });
    wrap(<InvoicePage id={5} />);
    expect(screen.getByText("Cost and profit")).toBeInTheDocument();
    expect(screen.getByText("42.86%")).toBeInTheDocument();
    expect(screen.getByText("Cost ฿400.00 *")).toBeInTheDocument();
    expect(screen.getByText(/1.000 units have no known cost/)).toBeInTheDocument();
  });
});

describe("receipts, billing notes and AR aging", () => {
  it("voids a receipt with a required reason", async () => {
    voidMut.mutateAsync.mockResolvedValue(receipt);
    wrap(<ReceiptPage id={9} />);
    const lines = screen.getByRole("table");
    expect(within(lines).getByRole("columnheader", { name: "Withholding tax" })).toBeInTheDocument();
    expect(within(lines).getAllByText("W-1")[0]).toBeInTheDocument();
    expect(screen.getByTestId("files")).toHaveTextContent("PAYMENT_RECEIPT 9 ISSUED");
    await userEvent.click(await voidFromMenu());
    const confirm = await screen.findByRole("dialog", { name: /Void RC-2026-0001/ });
    await userEvent.type(within(confirm).getByLabelText(/Reason/), "ผิดใบ");
    await userEvent.click(within(confirm).getByRole("button", { name: "Void" }));
    expect(voidMut.mutateAsync).toHaveBeenCalledWith({ id: 9, reason: "ผิดใบ" });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("RC-2026-0001 voided"));
  });

  it("I4: prints the 80 mm receipt in one press, and says when it could not", async () => {
    const blob = new Blob(["%PDF"], { type: "application/pdf" });
    binary.mockResolvedValueOnce({ blob, filename: "RC-2026-0001-80mm.pdf", contentType: "application/pdf" });
    printPdf.mockReset();
    wrap(<ReceiptPage id={9} />);
    const button = screen.getByRole("button", { name: "Print 80 mm receipt" });
    await userEvent.click(button);
    await waitFor(() => expect(printPdf).toHaveBeenCalledWith(blob));
    expect(binary).toHaveBeenLastCalledWith("/api/bff/payment-receipts/9/pdf?paper=80mm");

    binary.mockRejectedValueOnce(new Error("down"));
    await userEvent.click(button);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("The receipt could not be printed", expect.anything()));
    expect(printPdf).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(button).toBeEnabled());
  });

  it("new billing note picks a customer and bills all their unpaid invoices by default", async () => {
    wrap(<BillingView />);
    await userEvent.click(screen.getByRole("button", { name: "New billing note" }));
    const form = await screen.findByRole("dialog", { name: "New billing note" });
    await userEvent.click(within(form).getByRole("combobox"));
    await userEvent.keyboard("ab");
    const option = await screen.findByRole("option", { name: /ร้านลูกค้าดี/ });
    await userEvent.click(within(option).getByRole("button"));
    expect(within(form).getByRole("region", { name: "Total (preview)" })).toHaveTextContent("950.00");
    await userEvent.click(within(form).getAllByRole("checkbox")[1]);
    await userEvent.click(within(form).getByRole("button", { name: "Save draft" }));
    await waitFor(() =>
      expect(saveBillingMut.mutate).toHaveBeenCalledWith(
        { id: null, payload: { customer_id: 3, invoice_ids: [5], payment_due_date: null, notes: null } },
        expect.anything(),
      ),
    );
  });

  it("a row of the receipts opens the page of the receipt", async () => {
    wrap(<ReceiptsView />);
    await userEvent.click(screen.getByText("RC-2026-0001"));
    expect(push).toHaveBeenCalledWith("/payment-receipts/9");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a billing note is paid with everything on it that is still owed", async () => {
    billing = {
      id: 3, billing_number: "BN-2026-0001", status: "ISSUED", customer_id: 3, customer_name: "ร้านลูกค้าดี", issue_date: "2026-11-27",
      payment_due_date: "2099-12-31", total_amount: "1050.00", created_at: null, updated_at: null, notes: null, void_reason: null,
      items: [
        { id: 1, line_no: 1, invoice_id: 5, invoice_number: "INV-2026-0001", issue_date: "2026-11-27", due_date: "2026-12-27", amount: "700.00", current_balance: "700.00", invoice_status: "ISSUED" },
        { id: 2, line_no: 2, invoice_id: 6, invoice_number: "INV-2026-0002", issue_date: "2026-11-27", due_date: "2026-12-27", amount: "250.00", current_balance: "250.00", invoice_status: "ISSUED" },
        { id: 3, line_no: 3, invoice_id: 7, invoice_number: "INV-2026-0003", issue_date: "2026-11-27", due_date: "2026-12-27", amount: "100.00", current_balance: "0.00", invoice_status: "ISSUED" },
      ],
    };
    wrap(<BillingPage id={3} />);
    expect(screen.getByText(/The customer has ฿950.00 to pay by/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Receive payment" }));
    const form = await screen.findByRole("dialog", { name: "Record payment" });
    expect(within(form).getByLabelText("Amount received for INV-2026-0001")).toHaveValue("700.00");
    expect(within(form).getByLabelText("Amount received for INV-2026-0002")).toHaveValue("250.00");
    await userEvent.click(within(form).getByRole("button", { name: "Record and issue receipt" }));
    await waitFor(() => expect(recordMut.mutate).toHaveBeenCalled());
    expect(recordMut.mutate.mock.calls[0][0].allocations).toMatchObject([
      { invoice_id: 5, amount: "700.00" },
      { invoice_id: 6, amount: "250.00" },
    ]);
  });

  it("AR aging shows buckets and exports for the chosen date", async () => {
    wrap(<ArAgingView />);
    const table = screen.getByRole("table");
    expect(within(table).getByText("1-30 days")).toBeInTheDocument();
    expect(within(table).getAllByText(/950\.00/).length).toBe(2);
    await userEvent.click(screen.getByRole("button", { name: "Export Excel" }));
    expect(exportRun).toHaveBeenCalledWith("/api/bff/invoices/ar-aging/export", { as_of: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  });
});

describe("UAT U7: the Thai UI shows Buddhist-era dates", () => {
  const wrapThai = (ui: React.ReactNode) =>
    wrap(<LanguageProvider initialLocale="th">{ui}</LanguageProvider>);

  it("in the receipt list and on the receipt's page", () => {
    const list = wrapThai(<ReceiptsView />);
    expect(screen.getAllByText("27 พ.ย. 2569").length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/27\/11\/2026|2026-11-27/);
    list.unmount();
    wrapThai(<ReceiptPage id={9} />);
    expect(screen.getAllByText("27 พ.ย. 2569").length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/27\/11\/2026|2026-11-27/);
  });

  it("in the AR aging caption and the oldest due date", () => {
    wrapThai(<ArAgingView />);
    const table = screen.getByRole("table");
    expect(within(table).getByText(/1 พ\.ย\. 2569/)).toBeInTheDocument();
    expect(document.body.textContent).toContain("27\u00a0พ.ย.\u00a02569");
    expect(document.body.textContent).not.toMatch(/\/2026|2026-11/);
  });
});
