import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api/errors";
import { resetTrail } from "@/lib/doc-trail";

const push = vi.fn();
const replace = vi.fn();
let role = "admin";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push }),
  usePathname: () => "/invoices",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role } }) }));

const row = {
  id: 5, invoice_number: "INV-2026-0001", status: "ISSUED", is_overdue: false, sales_order_id: 63,
  sales_order_number: "SO-000063", customer_id: 3, customer_name: "ร้านลูกค้าดี", issue_date: "2026-11-27",
  due_date: "2026-12-27", credit_days: 30, grand_total: "700.00", adjusted_total: "0.00", balance: "700.00",
  created_at: null, updated_at: null,
};
const overdueRow = { ...row, id: 6, invoice_number: "INV-2026-0002", is_overdue: true, due_date: "2026-11-01" };
const detail = (over: Record<string, unknown> = {}) => ({
  ...row, quotation_id: null, quotation_number: null, notes: null,
  customer_snapshot: { name: "ร้านลูกค้าดี" }, seller_snapshot: { vat_registered: false },
  subtotal: "750.00", discount_total: "50.00", vat_base: "700.00", vat_amount: "0.00",
  void_reason: null, issued_at: null, voided_at: null,
  items: [
    { id: 11, line_no: 1, item_type: "PRODUCT", product_id: 8, description: "ถุงมือ", quantity: "3.000", unit_price: "250.00",
      discount_amount: "50.00", line_total: "700.00", adjusted_amount: "0.00" },
  ],
  adjustments: [],
  return_receipts: [
    { id: 21, receipt_number: "SR-000001", returned_at: "2026-11-27T03:00:00Z",
      items: [{ invoice_item_id: 11, product_id: 8, returned_quantity: "1.000", adjusted_quantity: "0.000" }] },
  ],
  ...over,
});

let current = detail();
const revenueBase = {
  year: 2026, invoiced_total: "1500000.00", adjusted_total: "0.00", net_revenue: "1500000.00",
  vat_threshold: "1800000.00", threshold_percent: "83.33", level: "warning",
  cash_in_total: "1200.00", cash_out_total: "1500.50", net_cash: "-300.50",
};
let revenue: Record<string, unknown> = revenueBase;
const listQuery = {
  data: { items: [row, overdueRow], pagination: { page: 1, page_size: 20, total_items: 2, total_pages: 1 } },
  isLoading: false, isFetching: false, isError: false, error: undefined, refetch: vi.fn(),
};
const mut = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false, isError: false, error: undefined });
const actionMut = mut();
const deleteMut = mut();
const saveMut = mut();
const saveAdjMut = mut();
const createMut = mut();
const serviceMut = mut();
const openPdf = vi.fn();

vi.mock("@/lib/query/document-trail", () => ({
  useDocumentTrail: () => ({ data: { links: [], history: [] }, isLoading: false, isError: false }),
  useAddNote: () => mut(),
}));
// UI pack 3c: the page shows its PDF when asked to; the pane has its own suite, so here only which documents it gets
vi.mock("@/components/documents/doc-preview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/documents/doc-preview")>()),
  DocPreview: ({ docs }: { docs: { key: string; label: string; path: string }[] }) => (
    <ul aria-label="Preview documents">
      {docs.map((d) => (
        <li key={d.key} data-path={d.path}>{d.label}</li>
      ))}
    </ul>
  ),
}));
vi.mock("@/lib/query/sales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/query/sales")>()),
  useCustomerSearch: () => ({ data: [{ id: 3, customer_name: "ร้านลูกค้าดี", phone: null, email: null }], isFetching: false }),
}));
vi.mock("@/lib/query/invoices", () => ({
  useInvoices: (_q: unknown, enabled: boolean) => (enabled ? listQuery : { ...listQuery, data: undefined }),
  useInvoice: () => ({ data: current, isLoading: false, isError: false, refetch: vi.fn() }),
  useRevenueSummary: () => ({ data: revenue }),
  useInvoiceAction: () => actionMut,
  useDeleteInvoiceDraft: () => deleteMut,
  useSaveInvoiceDraft: () => saveMut,
  openInvoicePdf: (id: number) => openPdf(id),
  useAdjustment: () => ({ data: undefined, isLoading: true }),
  useAdjustmentAction: () => mut(),
  useDeleteAdjustmentDraft: () => mut(),
  useSaveAdjustmentDraft: () => saveAdjMut,
  openAdjustmentPdf: vi.fn(),
  useCreateInvoiceFromOrder: () => createMut,
  useCreateServiceInvoice: () => serviceMut,
}));

import { InvoicePage } from "./invoice-page";
import { InvoicesView } from "./invoices-view";

vi.mock("@/components/work/print-preview", () => ({ PrintPreview: () => null }));

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

/** What the page keeps under "More". */
async function menuEntry(name: string | RegExp) {
  await userEvent.click(screen.getByRole("button", { name: "More" }));
  return within(await screen.findByRole("menu")).getByRole("menuitem", { name });
}

beforeEach(() => {
  resetTrail();
  role = "admin";
  current = detail();
  revenue = revenueBase;
  for (const m of [actionMut, deleteMut, saveMut, saveAdjMut, createMut, serviceMut]) {
    m.mutate.mockReset();
    m.mutateAsync.mockReset();
  }
  push.mockReset();
  replace.mockReset();
  openPdf.mockReset().mockResolvedValue({ opened: true });
});

describe("InvoicesView", () => {
  it("lists invoices, marks overdue ones and shows the VAT threshold card", () => {
    wrap(<InvoicesView />);
    expect(screen.getByText("INV-2026-0001")).toBeInTheDocument();
    expect(screen.getAllByText("Overdue").length).toBeGreaterThan(0);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "83");
    expect(screen.getByText(/Getting close to the VAT threshold/)).toBeInTheDocument();
    expect(screen.getByText("Issued invoices minus issued adjustment notes, 2026, before VAT.")).toBeInTheDocument();
  });

  it("UAT U8: a VAT-registered company sees revenue before VAT, without the registration threshold", () => {
    revenue = { ...revenueBase, net_revenue: "1250000.00", vat_registered: true };
    wrap(<InvoicesView />);
    const card = screen.getByRole("region", { name: "Revenue this year" });
    expect(within(card).getByText("฿1,250,000.00")).toBeInTheDocument();
    expect(within(card).getByText(/before VAT/)).toBeInTheDocument();
    expect(within(card).queryByRole("progressbar")).not.toBeInTheDocument();
    expect(within(card).queryByText(/VAT registration threshold/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Getting close to the VAT threshold/)).not.toBeInTheDocument();
  });

  it("paid bar measures payments against the total after adjustment notes, not the note total", () => {
    const partRow = {
      ...row, id: 7, invoice_number: "INV-2026-0003", grand_total: "1000.00", adjusted_total: "200.00",
      paid_total: "400.00", balance: "400.00", payment_status: "PARTIAL",
    };
    const saved = listQuery.data.items;
    listQuery.data.items = [partRow];
    try {
      wrap(<InvoicesView />);
      const bar = screen.getByRole("progressbar", { name: "Share paid" });
      expect(bar).toHaveAttribute("aria-valuenow", "50");
      const cell = bar.parentElement as HTMLElement;
      expect(cell).toHaveTextContent("Paid ฿400.00 of ฿800.00");
    } finally {
      listQuery.data.items = saved;
    }
  });

  it("shows money in against money out, with a negative net in red", () => {
    wrap(<InvoicesView />);
    const card = screen.getByRole("region", { name: "Money in and out this year" });
    expect(card).toHaveTextContent("Received from customers");
    expect(card).toHaveTextContent("1,200.00");
    expect(card).toHaveTextContent("1,500.50");
    const net = within(card).getByText("Net").nextElementSibling as HTMLElement;
    expect(net).toHaveTextContent("-฿300.50");
    expect(net.className).toContain("danger");
  });

  it("warehouse users see admins-only and no list", () => {
    role = "warehouse";
    wrap(<InvoicesView />);
    expect(screen.getByText("Admins only")).toBeInTheDocument();
    expect(screen.queryByText("INV-2026-0001")).not.toBeInTheDocument();
  });

  it("a row opens the page of the invoice", async () => {
    wrap(<InvoicesView />);
    await userEvent.click(screen.getByText("INV-2026-0001"));
    expect(push).toHaveBeenCalledWith("/invoices/5");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("InvoicePage", () => {
  it("shows what was invoiced and voids it with a required reason", async () => {
    actionMut.mutateAsync.mockResolvedValue({ invoice_number: "INV-2026-0001" });
    wrap(<InvoicePage id={5} />);
    expect(screen.getByText("ถุงมือ")).toBeInTheDocument();
    expect(screen.getByText(/Not a tax invoice/)).toBeInTheDocument();
    const preview = screen.getByRole("list", { name: "Preview documents" });
    expect(within(preview).getAllByRole("listitem").map((li) => [li.textContent, li.getAttribute("data-path")])).toEqual([
      ["Invoice INV-2026-0001", "/api/bff/invoices/5/pdf"],
    ]);

    await userEvent.click(await menuEntry("Void"));
    const confirm = await screen.findByRole("dialog", { name: /Void INV-2026-0001/ });
    const go = within(confirm).getByRole("button", { name: "Void" });
    expect(go).toBeDisabled();
    await userEvent.type(within(confirm).getByLabelText(/Reason/), "ออกผิด");
    await userEvent.click(go);
    expect(actionMut.mutateAsync).toHaveBeenCalledWith({ id: 5, action: "void", reason: "ออกผิด" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a refused step says why and stays open", async () => {
    actionMut.mutateAsync.mockRejectedValue(new ApiError({ status: 409, message: "The invoice has changed" }));
    current = detail({ status: "DRAFT", invoice_number: null, issue_date: null, due_date: null });
    wrap(<InvoicePage id={5} />);
    await userEvent.click(screen.getByRole("button", { name: "Issue" }));
    const confirm = await screen.findByRole("dialog", { name: /Issue Draft #5/ });
    await userEvent.click(within(confirm).getByRole("button", { name: "Issue" }));
    expect(await within(confirm).findByRole("alert")).toHaveTextContent("The invoice has changed");
    expect(within(confirm).getByRole("button", { name: "Issue" })).toBeEnabled();
  });

  it("a deleted draft leaves for the list, and Back does not return to it", async () => {
    deleteMut.mutateAsync.mockResolvedValue(undefined);
    current = detail({ status: "DRAFT", invoice_number: null, issue_date: null, due_date: null });
    wrap(<InvoicePage id={5} />);
    await userEvent.click(await menuEntry("Delete draft"));
    const confirm = await screen.findByRole("dialog", { name: /Delete Draft #5/ });
    await userEvent.click(within(confirm).getByRole("button", { name: "Delete draft" }));
    expect(deleteMut.mutateAsync).toHaveBeenCalledWith(5);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/invoices"));
    expect(push).not.toHaveBeenCalled();
  });

  it("is for admins only", () => {
    role = "warehouse";
    wrap(<InvoicePage id={5} />);
    expect(screen.getByText("Admins only")).toBeInTheDocument();
    expect(screen.queryByText("ถุงมือ")).not.toBeInTheDocument();
  });

  it("UI pack 3c: an invoice made from a quotation previews both, the invoice first", async () => {
    current = detail({ quotation_id: 3, quotation_number: "QT-2026-0007" });
    wrap(<InvoicePage id={5} />);
    const preview = screen.getByRole("list", { name: "Preview documents" });
    expect(within(preview).getAllByRole("listitem").map((li) => [li.textContent, li.getAttribute("data-path")])).toEqual([
      ["Invoice INV-2026-0001", "/api/bff/invoices/5/pdf"],
      ["Quotation QT-2026-0007", "/api/bff/quotations/3/pdf"],
    ]);
  });

  it("can't be voided while an issued adjustment note exists, and says so", async () => {
    current = detail({ adjustments: [{ id: 3, adjustment_number: "ADJ-2026-0001", status: "ISSUED", grand_total: "10.00" }] });
    wrap(<InvoicePage id={5} />);
    const entry = await menuEntry(/^Void/);
    expect(entry).toHaveAttribute("aria-disabled", "true");
    expect(entry).toHaveTextContent(/Void its issued adjustment notes first/);
    await userEvent.click(entry);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("draft editor sends discounts and credit days", async () => {
    current = detail({ status: "DRAFT", invoice_number: null, issue_date: null, due_date: null });
    wrap(<InvoicePage id={5} />);
    // UI pack 3c: a draft previews too (the PDF carries a DRAFT mark)
    expect(within(screen.getByRole("list", { name: "Preview documents" })).getByText("Invoice draft")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    const discount = screen.getByLabelText(/^Discount/);
    await userEvent.clear(discount);
    await userEvent.type(discount, "25");
    const days = screen.getByLabelText(/^Credit days/);
    await userEvent.clear(days);
    await userEvent.type(days, "0");
    expect(screen.getByRole("region", { name: "Total (preview)" })).toHaveTextContent("725.00");
    await userEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() =>
      expect(saveMut.mutate).toHaveBeenCalledWith(
        { id: 5, payload: { credit_days: 0, notes: null, items: [{ line_no: 1, discount_amount: "25", description: "ถุงมือ" }], charges: [] } },
        expect.anything(),
      ),
    );
  });

  it("draft editor adds a delivery line after the goods and counts it in the total", async () => {
    current = detail({ status: "DRAFT", invoice_number: null, issue_date: null, due_date: null });
    wrap(<InvoicePage id={5} />);
    await userEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    // it can't be issued while it is being written
    expect(screen.queryByRole("button", { name: "Issue" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Add delivery charge" }));
    const line = screen.getByRole("group", { name: "2. Delivery charge" });
    expect(within(line).getByLabelText("Description")).toHaveValue("Delivery charge");
    expect(within(line).getByLabelText("Quantity")).toHaveValue("1");
    await userEvent.type(within(line).getByLabelText("Unit price"), "150");
    expect(screen.getByRole("region", { name: "Total (preview)" })).toHaveTextContent("850.00");
    await userEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(saveMut.mutate).toHaveBeenCalled());
    expect(saveMut.mutate.mock.calls[0][0].payload.charges).toEqual([
      { item_type: "SHIPPING", description: "Delivery charge", quantity: "1", unit_price: "150", discount_amount: "0" },
    ]);
  });

  it("draft editor keeps the lines already on the draft; the last line of a service invoice can't go", async () => {
    current = detail({
      status: "DRAFT", invoice_number: null, issue_date: null, due_date: null, sales_order_id: null, sales_order_number: null,
      items: [{ id: 12, line_no: 1, item_type: "SERVICE", product_id: null, description: "ค่าติดตั้ง", quantity: "2.000",
        unit_price: "500.00", discount_amount: "0.00", line_total: "1000.00", adjusted_amount: "0.00" }],
      return_receipts: [],
    });
    wrap(<InvoicePage id={5} />);
    expect(screen.getByText("None (services only)")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    expect(screen.getByLabelText("Description")).toHaveValue("ค่าติดตั้ง");
    expect(screen.getByLabelText("Quantity")).toHaveValue("2");
    expect(screen.queryByRole("button", { name: /^Remove line/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(saveMut.mutate).toHaveBeenCalled());
    expect(saveMut.mutate.mock.calls[0][0].payload).toMatchObject({
      items: [], charges: [{ item_type: "SERVICE", description: "ค่าติดตั้ง", quantity: "2", unit_price: "500.00", discount_amount: "0" }],
    });
  });

  it("makes a service invoice without a sales order and opens it", async () => {
    serviceMut.mutate.mockImplementation((_p: unknown, opts: { onSuccess: (d: unknown) => void }) => opts.onSuccess({ id: 5 }));
    wrap(<InvoicesView />);
    await userEvent.click(screen.getByRole("button", { name: "New service invoice" }));
    const drawer = await screen.findByRole("dialog", { name: "New service invoice" });
    await userEvent.click(within(drawer).getByRole("button", { name: "Save draft" }));
    expect(await within(drawer).findByText("Choose a customer")).toBeInTheDocument();
    expect(within(drawer).getByText("Say what the charge is for")).toBeInTheDocument();
    expect(serviceMut.mutate).not.toHaveBeenCalled();

    await userEvent.type(within(drawer).getByRole("combobox"), "ร้าน");
    await userEvent.click(within(await screen.findByRole("option", { name: /ร้านลูกค้าดี/ })).getByRole("button"));
    await userEvent.type(within(drawer).getByLabelText("Description"), "ค่าติดตั้ง");
    await userEvent.type(within(drawer).getByLabelText("Unit price"), "500");
    await userEvent.click(within(drawer).getByRole("button", { name: "Save draft" }));
    await waitFor(() =>
      expect(serviceMut.mutate).toHaveBeenCalledWith(
        { customer_id: 3, credit_days: null, notes: null,
          charges: [{ item_type: "SERVICE", description: "ค่าติดตั้ง", quantity: "1", unit_price: "500", discount_amount: "0" }] },
        expect.anything(),
      ),
    );
    expect(push).toHaveBeenCalledWith("/invoices/5");
  });

  it("voiding a service invoice does not speak of a sales order", async () => {
    current = detail({ sales_order_id: null, sales_order_number: null, return_receipts: [] });
    wrap(<InvoicePage id={5} />);
    await userEvent.click(await menuEntry("Void"));
    const confirm = await screen.findByRole("dialog", { name: /Void INV-2026-0001/ });
    expect(confirm).toHaveTextContent("make a new service invoice");
    expect(confirm).not.toHaveTextContent("sales order");
  });

  it("new adjustment from a return prefills the returned quantity at the net unit price", async () => {
    wrap(<InvoicePage id={5} />);
    await userEvent.click(await menuEntry("New adjustment note"));
    const drawer = await screen.findByRole("dialog", { name: "New adjustment note" });
    expect(within(drawer).getByLabelText("Quantity")).toHaveValue("1.000");
    expect(within(drawer).getByLabelText("Reduction per unit")).toHaveValue("233.33");
    expect(within(drawer).getByText(/Returned, not yet adjusted: 1/)).toBeInTheDocument();
    await userEvent.type(within(drawer).getByLabelText("Reason"), "คืนของ 1 ชิ้น");
    await userEvent.click(within(drawer).getByRole("button", { name: "Save draft" }));
    await waitFor(() =>
      expect(saveAdjMut.mutate).toHaveBeenCalledWith(
        {
          id: null,
          payload: {
            invoice_id: 5, sales_return_receipt_id: 21, reason: "คืนของ 1 ชิ้น",
            items: [{ invoice_item_id: 11, quantity: "1.000", unit_price: "233.33", description: null }],
          },
        },
        expect.anything(),
      ),
    );
  });
});
