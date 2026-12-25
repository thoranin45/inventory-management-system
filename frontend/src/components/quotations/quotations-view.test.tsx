import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { resetTrail } from "@/lib/doc-trail";

const push = vi.fn();
const replace = vi.fn();
let role = "admin";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push }),
  usePathname: () => "/quotations",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role } }) }));

const row = {
  id: 5, quotation_number: "QT-2026-0007", status: "ISSUED", is_expired: false, customer_id: 3,
  customer_name: "ร้านลูกค้าดี", issue_date: "2026-11-27", valid_until: "2026-12-27", grand_total: "761.26",
  sales_order_id: null, created_at: null, updated_at: null,
};
const draftRow = { ...row, id: 6, quotation_number: null, status: "DRAFT", issue_date: null, valid_until: null, grand_total: "11.26" };
const detail = (over: Record<string, unknown> = {}) => ({
  ...row, notes: "ส่งภายใน 7 วัน", customer_snapshot: { name: "ร้านลูกค้าดี", tax_id: "0105536092641" },
  seller_snapshot: { vat_registered: false }, subtotal: "761.26", vat_base: "761.26", vat_amount: "0.00",
  sales_order_number: null, revision_of_id: null, revised_by_id: null, void_reason: null,
  items: [
    { id: 1, line_no: 1, product_id: 7, description: "SKU-7 น้ำดื่ม", quantity: "1.125", unit_price: "10.01", line_total: "11.26" },
    { id: 2, line_no: 2, product_id: 8, description: "ถุงมือ", quantity: "3.000", unit_price: "250.00", line_total: "750.00" },
  ],
  ...over,
});

let current = detail();
const listQuery = { data: { items: [row, draftRow], pagination: { page: 1, page_size: 20, total_items: 2, total_pages: 1 } }, isLoading: false, isFetching: false, isError: false, error: undefined, refetch: vi.fn() };
const actionMut = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false, isError: false, error: undefined };
const deleteMut = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false, isError: false, error: undefined };
const saveMut = { mutate: vi.fn(), isPending: false, isError: false, error: undefined };
const openPdf = vi.fn();

vi.mock("@/lib/query/document-trail", () => ({
  useDocumentTrail: () => ({ data: { links: [], history: [] }, isLoading: false, isError: false }),
  useAddNote: () => ({ mutate: vi.fn(), isPending: false }),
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
vi.mock("@/lib/query/quotations", () => ({
  useQuotations: (_q: unknown, enabled: boolean) => (enabled ? listQuery : { ...listQuery, data: undefined }),
  useQuotation: () => ({ data: current, isLoading: false, isError: false, refetch: vi.fn() }),
  useQuotationAction: () => actionMut,
  useDeleteQuotationDraft: () => deleteMut,
  useSaveQuotationDraft: () => saveMut,
  openQuotationPdf: (id: number) => openPdf(id),
}));
vi.mock("@/lib/query/sales", () => ({ useCustomerSearch: () => ({ data: [], isFetching: false }) }));
vi.mock("@/lib/query/hooks", () => ({ useGlobalSearch: () => ({ data: undefined, isFetching: false }) }));

import { QuotationPage } from "./quotation-page";
import { QuotationsView } from "./quotations-view";

function renderView(view = <QuotationsView />) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      {view}
    </QueryClientProvider>,
  );
}

/** What the page keeps under "More". */
async function menuEntry(name: string | RegExp) {
  await userEvent.click(screen.getByRole("button", { name: "More" }));
  return within(await screen.findByRole("menu")).getByRole("menuitem", { name });
}

beforeEach(() => {
  resetTrail();
  push.mockReset();
  replace.mockReset();
  role = "admin";
  current = detail();
  actionMut.mutate.mockReset();
  actionMut.mutateAsync.mockReset().mockResolvedValue({ quotation_number: "QT-2026-0007", sales_order_number: "SO-000063" });
  deleteMut.mutateAsync.mockReset().mockResolvedValue(undefined);
  saveMut.mutate.mockReset();
  openPdf.mockReset().mockResolvedValue({ opened: true });
});

describe("QuotationsView", () => {
  it("lists quotations with number, customer, status chip and total", () => {
    renderView();
    expect(screen.getByText("QT-2026-0007")).toBeInTheDocument();
    expect(screen.getByText("Draft #6")).toBeInTheDocument();
    expect(screen.getAllByText("ร้านลูกค้าดี").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Issued").length).toBeGreaterThan(0);
    expect(screen.getByText("27/12/2026")).toBeInTheDocument();
  });

  it("shows an admins-only message to warehouse users and never loads the list", () => {
    role = "warehouse";
    renderView();
    expect(screen.getByText("Admins only")).toBeInTheDocument();
    expect(screen.queryByText("QT-2026-0007")).not.toBeInTheDocument();
  });

  it("a row opens the page of the quotation", async () => {
    renderView();
    await userEvent.click(screen.getByText("Draft #6"));
    expect(push).toHaveBeenCalledWith("/quotations/6");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("QuotationPage", () => {
  it("issued quotation: accept, reject, revise, PDF and void with a required reason", async () => {
    renderView(<QuotationPage id={5} />);
    expect(screen.getByText("SKU-7 น้ำดื่ม")).toBeInTheDocument();
    expect(screen.getByText(/Not a tax invoice/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Customer accepted" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Customer rejected" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create sales order" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit draft" })).not.toBeInTheDocument();

    const preview = screen.getByRole("list", { name: "Preview documents" });
    expect(within(preview).getAllByRole("listitem").map((li) => [li.textContent, li.getAttribute("data-path")])).toEqual([
      ["Quotation QT-2026-0007", "/api/bff/quotations/5/pdf"],
    ]);

    const entry = await menuEntry("Void");
    expect(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Revise" })).toBeInTheDocument();
    await userEvent.click(entry);
    const confirm = await screen.findByRole("dialog", { name: /Void QT-2026-0007/ });
    const go = within(confirm).getByRole("button", { name: "Void" });
    expect(go).toBeDisabled();
    await userEvent.type(within(confirm).getByLabelText(/Reason/), "ลูกค้ายกเลิก");
    await userEvent.click(go);
    expect(actionMut.mutateAsync).toHaveBeenCalledWith({ id: 5, action: "void", reason: "ลูกค้ายกเลิก" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("expired quotation cannot be accepted and says why", async () => {
    current = detail({ is_expired: true });
    renderView(<QuotationPage id={5} />);
    expect(screen.getByText(/It expired on 27\/12\/2026/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Customer accepted" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Revise" })).toBeInTheDocument();
  });

  it("accepted quotation converts to a sales order after confirmation", async () => {
    current = detail({ status: "ACCEPTED" });
    renderView(<QuotationPage id={5} />);
    await userEvent.click(screen.getByRole("button", { name: "Create sales order" }));
    const confirm = await screen.findByRole("dialog", { name: /Create a sales order from QT-2026-0007/ });
    await userEvent.click(within(confirm).getByRole("button", { name: "Create sales order" }));
    expect(actionMut.mutateAsync).toHaveBeenCalledWith({ id: 5, action: "convert", reason: undefined });
  });

  it("a converted quotation leads to its sales order", () => {
    current = detail({ status: "CONVERTED", sales_order_id: 63, sales_order_number: "SO-000063" });
    renderView(<QuotationPage id={5} />);
    expect(screen.getByRole("link", { name: "Go to SO-000063" })).toHaveAttribute("href", "/sales/63");
  });

  it("revising a declined quotation opens the new draft, and then its page", async () => {
    current = detail({ status: "REJECTED" });
    const revision = detail({ id: 8, status: "DRAFT", quotation_number: null, valid_until: null });
    actionMut.mutate.mockImplementation((_v: unknown, opts: { onSuccess: (d: unknown) => void }) => opts.onSuccess(revision));
    saveMut.mutate.mockImplementation((_v: unknown, opts: { onSuccess: (d: unknown) => void }) => opts.onSuccess(revision));
    renderView(<QuotationPage id={5} />);
    await userEvent.click(screen.getByRole("button", { name: "Revise" }));
    const form = await screen.findByRole("dialog", { name: "Edit draft #8" });
    expect(push).not.toHaveBeenCalled();
    await userEvent.click(within(form).getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/quotations/8"));
  });

  it("draft: previews with a draft label, and issuing asks first", async () => {
    current = detail({ ...draftRow, status: "DRAFT", quotation_number: null, valid_until: null, notes: null });
    renderView(<QuotationPage id={6} />);
    // UI pack 3c: a draft previews too (the PDF carries a DRAFT mark)
    expect(within(screen.getByRole("list", { name: "Preview documents" })).getByText("Quotation draft")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Issue" }));
    const confirm = await screen.findByRole("dialog", { name: /Issue Draft #6/ });
    await userEvent.click(within(confirm).getByRole("button", { name: "Issue" }));
    expect(actionMut.mutateAsync).toHaveBeenCalledWith({ id: 6, action: "issue", reason: undefined });
  });

  it("draft form previews totals with half-up rounding and sends a full replacement", async () => {
    current = detail({ ...draftRow, status: "DRAFT", quotation_number: null, valid_until: null, notes: null });
    renderView(<QuotationPage id={6} />);
    await userEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    const drawer = await screen.findByRole("dialog", { name: "Edit draft #6" });
    const preview = within(drawer).getByRole("region", { name: "Total (preview)" });
    expect(preview).toHaveTextContent("761.26");          // 11.26 (1.125 x 10.01 half up) + 750.00

    await userEvent.type(within(drawer).getByLabelText("Notes"), "ราคารวมค่าส่ง");
    await userEvent.click(within(drawer).getByRole("button", { name: "Save draft" }));
    await waitFor(() =>
      expect(saveMut.mutate).toHaveBeenCalledWith(
        {
          id: 6,
          payload: {
            customer_id: 3,
            valid_until: null,
            notes: "ราคารวมค่าส่ง",
            items: [
              { product_id: 7, quantity: "1.125", unit_price: "10.01", description: "SKU-7 น้ำดื่ม" },
              { product_id: 8, quantity: "3.000", unit_price: "250.00", description: "ถุงมือ" },
            ],
          },
        },
        expect.anything(),
      ),
    );
  });
});
