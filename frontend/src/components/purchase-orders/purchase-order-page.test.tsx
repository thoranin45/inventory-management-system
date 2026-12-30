import * as React from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/errors";
import type { HistoryEvent, LinkedDocument } from "@/lib/api/schemas/document-trail";
import { resetTrail } from "@/lib/doc-trail";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: React.ComponentProps<"a">) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const me = { id: 1, username: "owner", role: "ADMIN", is_active: true, must_change_password: false };
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me, logout: vi.fn() }) }));

const mutation = () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, isError: false, error: undefined as unknown });
let detail: Record<string, unknown> | undefined;
let failed: unknown;
const confirmMut = mutation();
const cancelMut = mutation();
vi.mock("@/lib/query/purchase-orders", () => ({
  usePurchaseOrder: () => ({ data: detail, isError: failed !== undefined, error: failed, refetch: vi.fn() }),
  useConfirmPurchaseOrder: () => confirmMut,
  useCancelPurchaseOrder: () => cancelMut,
}));
vi.mock("@/lib/query/sales", () => ({
  useProductLookup: () => ({
    data: {
      1: { id: 1, sku: "WH-CF", product_name: "Arabica 1kg", barcode: "b1", track_batch: true, track_expiry: true },
      3: { id: 3, sku: "WH-SUGAR", product_name: "Sugar 25kg", barcode: "b3", track_batch: false, track_expiry: false },
    },
  }),
}));
let links: LinkedDocument[] = [];
let history: HistoryEvent[] = [];
vi.mock("@/lib/query/document-trail", () => ({
  useDocumentTrail: () => ({ data: { links, history }, isLoading: false, isError: false }),
  useAddNote: () => mutation(),
}));
const payables = vi.hoisted(() => ({ openBillForm: vi.fn(), openBill: vi.fn(), openPay: vi.fn(), open: vi.fn(() => true), isOpen: false }));
vi.mock("@/components/payables/payables-drawers", () => ({
  usePayablesDrawers: (page: unknown) => ({ ...payables, host: { page, open: payables.open, close: vi.fn() }, drawers: null }),
}));
vi.mock("@/components/documents/doc-preview", async (original) => ({
  ...(await original<typeof import("@/components/documents/doc-preview")>()),
  DocPreview: ({ docs }: { docs: { label: string; path: string }[] }) => <div>{docs.map((d) => `${d.label} ${d.path}`).join()}</div>,
}));
// sending has its own suite: here only which document it is for
vi.mock("@/components/integrations/document-email", () => ({
  EmailDocument: ({ kind, docId, open }: { kind: string; docId: number; open: boolean }) => (open ? <div data-testid="email">{`${kind} ${docId}`}</div> : null),
}));

import { PurchaseOrderPage } from "./purchase-order-page";

const DETAIL = {
  id: 1,
  po_number: "PO-000001",
  supplier_id: 2,
  supplier_name: "Bean Co",
  status: "PARTIALLY_RECEIVED",
  total_amount: "900.00",
  created_at: "2026-10-01T03:00:00Z",
  items: [
    { id: 11, product_id: 1, quantity: "5.000", received_quantity: "2.000", remaining_quantity: "3.000", unit_price: "100.00", total_price: "500.00" },
    { id: 12, product_id: 3, quantity: "15.000", received_quantity: "0.000", remaining_quantity: "15.000", unit_price: "26.67", total_price: "400.00" },
  ],
};
const bill = (over: Partial<LinkedDocument> = {}): LinkedDocument => ({
  kind: "SUPPLIER_BILL", id: 5, number: "BL-2026-0005", status: "ISSUED", amount: "900.00", balance: "900.00", payment_status: "UNPAID", is_overdue: false, due_date: "2027-01-20", ...over,
});

const show = (status = "PARTIALLY_RECEIVED", role: "ADMIN" | "WAREHOUSE" = "ADMIN") => {
  detail = { ...DETAIL, status };
  me.role = role;
  return render(<PurchaseOrderPage id={1} />);
};
const button = (name: string | RegExp) => screen.queryByRole("button", { name });
const receive = () => screen.queryByRole("link", { name: "Receive goods" });

beforeEach(() => {
  for (const m of [confirmMut, cancelMut]) Object.assign(m, mutation());
  for (const f of [push, payables.openBill, payables.openBillForm, payables.openPay, payables.open]) f.mockClear();
  links = [];
  history = [];
  failed = undefined;
  resetTrail();
  window.sessionStorage.clear();
});

describe("PurchaseOrderPage", () => {
  it("shows the number, the supplier and the total", () => {
    show();
    expect(screen.getByRole("heading", { level: 1, name: "PO-000001" })).toBeInTheDocument();
    expect(screen.getByText(/Bean Co/)).toBeInTheDocument();
    expect(screen.getAllByText("฿900.00").length).toBeGreaterThan(0);
    expect(screen.getByText(/\/api\/bff\/purchase-orders\/1\/pdf/)).toBeInTheDocument();
  });

  it("each line says what has come, what is still to come, and what receiving will ask for", () => {
    show();
    const [, coffee, sugar] = screen.getAllByRole("row");
    expect(coffee).toHaveTextContent(/Arabica 1kg/);
    expect(coffee).toHaveTextContent(/lot \+ manufacturing \+ expiry date required/i);
    expect(coffee).toHaveTextContent(/5 × ฿100\.0052still to come 3฿100\.00/);
    expect(sugar).toHaveTextContent(/WH-SUGAR/);
    expect(sugar).not.toHaveTextContent(/still to come/); // nothing has come: the ordered quantity says it all
  });

  it("before it is confirmed there is nothing to receive", () => {
    show("DRAFT");
    expect(screen.queryByRole("columnheader", { name: "Received" })).toBeNull();
    expect(receive()).toBeNull();
  });

  it("an order that can't be loaded offers to try again", () => {
    failed = new Error("boom");
    detail = undefined;
    render(<PurchaseOrderPage id={1} />);
    expect(button(/retry|try again/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Purchase Orders" })).toHaveAttribute("href", "/purchase-orders");
  });

  it("says how much of the order has come, and leads to where it is received", () => {
    show();
    const place = screen.getByRole("link", { name: /Receiving/ });
    expect(place).toHaveTextContent("10% received");
    expect(place).toHaveAttribute("href", "/purchase-orders/1/receive");
    expect(receive()).toHaveAttribute("href", "/purchase-orders/1/receive");
  });
});

describe("PurchaseOrderPage: the next step", () => {
  it("DRAFT: an admin confirms in a dialog; warehouse staff can't", async () => {
    const { unmount } = show("DRAFT", "WAREHOUSE");
    expect(button("Confirm order")).toBeNull();
    unmount();
    show("DRAFT");
    await userEvent.click(screen.getByRole("button", { name: "Confirm order" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm order" }));
    expect(confirmMut.mutate).toHaveBeenCalledExactlyOnceWith(1, expect.anything());
  });

  it("a refusal shows its reason and the request ID in the dialog", async () => {
    Object.assign(confirmMut, { isError: true, error: new ApiError({ status: 409, message: "Invalid purchase order status", requestId: "req-po-1" }) });
    show("DRAFT");
    await userEvent.click(screen.getByRole("button", { name: "Confirm order" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/Invalid purchase order status/i)).toBeInTheDocument();
    expect(dialog.getByText(/req-po-1/)).toBeInTheDocument();
  });

  it("CONFIRMED: both receive; only an admin can cancel, and only until something has come", async () => {
    const { unmount } = show("CONFIRMED", "WAREHOUSE");
    expect(receive()).toBeInTheDocument();
    expect(button("More")).toBeNull();
    unmount();
    const second = show("CONFIRMED");
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Cancel order" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel order" }));
    expect(cancelMut.mutate).toHaveBeenCalledWith(1, expect.anything());
    second.unmount();
    show("PARTIALLY_RECEIVED");
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Email", "Stock movements"]);
  });

  it("RECEIVED: the supplier's bill is filled in from this order", async () => {
    show("RECEIVED");
    await userEvent.click(screen.getByRole("button", { name: "Record the supplier's bill" }));
    expect(payables.openBillForm).toHaveBeenCalledWith(null, { supplierId: 2, supplierName: "Bean Co", purchaseOrderId: 1 });
  });

  it("then its draft is opened, and an issued one is paid", async () => {
    links = [bill({ status: "DRAFT", number: null, balance: null, payment_status: null })];
    const { unmount } = show("RECEIVED");
    await userEvent.click(screen.getByRole("link", { name: "Open the draft bill" }));
    expect(payables.open).toHaveBeenCalledWith(expect.objectContaining({ kind: "SUPPLIER_BILL", id: 5 }));
    unmount();
    links = [bill()];
    show("RECEIVED");
    expect(screen.getByText("฿900.00 to pay the supplier on BL-2026-0005, due 20/01/2027.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Pay the supplier" }));
    expect(payables.openPay).toHaveBeenCalledWith({ supplierId: 2, supplierName: "Bean Co", billId: 5 });
  });

  it("the money is not the warehouse's work", () => {
    show("RECEIVED", "WAREHOUSE");
    expect(screen.getByText("Everything has been received.")).toBeInTheDocument();
    for (const name of [/bill/i, /pay/i]) expect(button(name)).toBeNull();
  });
});

describe("PurchaseOrderPage: linked documents and email", () => {
  it("a bill opens over this page", async () => {
    links = [bill()];
    show("RECEIVED");
    const place = within(screen.getByRole("region", { name: "Linked documents" }));
    await userEvent.click(place.getByRole("link", { name: /BL-2026-0005/ }));
    expect(payables.open).toHaveBeenCalledWith(expect.objectContaining({ kind: "SUPPLIER_BILL", id: 5 }));
  });

  it("I1: an admin can email a confirmed purchase order to the supplier; warehouse staff cannot", async () => {
    const { unmount } = show("CONFIRMED");
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Email" }));
    expect(screen.getByTestId("email")).toHaveTextContent("purchase_order 1");
    unmount();
    const second = show("DRAFT");
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByRole("menuitem", { name: "Email" })).toBeNull();
    second.unmount();
    show("CONFIRMED", "WAREHOUSE");
    expect(button("More")).toBeNull();
    expect(screen.queryByTestId("email")).toBeNull();
  });
});
