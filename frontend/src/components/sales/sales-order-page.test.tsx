import * as React from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/errors";
import type { HistoryEvent, LinkedDocument } from "@/lib/api/schemas/document-trail";
import { arriveAt, resetTrail, startTrail } from "@/lib/doc-trail";

const push = vi.fn();
const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: React.ComponentProps<"a">) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const me = { id: 1, username: "owner", role: "ADMIN", is_active: true, must_change_password: false };
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me, logout: vi.fn() }) }));

const mutation = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), reset: vi.fn(), isPending: false, isError: false, error: undefined as unknown });
let detail: Record<string, unknown> | undefined;
let failed: unknown;
const confirmMut = mutation();
const cancelMut = mutation();
const completeMut = mutation();
const shipMut = { ship: mutation(), "ship-in-one-step": mutation() };
const shipToSave = mutation();
const detailsSave = mutation();
const deliverySave = mutation();
const createInvoice = mutation();
const addNote = mutation();
const all = [confirmMut, cancelMut, completeMut, shipMut.ship, shipMut["ship-in-one-step"], shipToSave, detailsSave, deliverySave, createInvoice, addNote];
vi.mock("@/lib/query/sales", () => ({
  useSalesOrder: () => ({ data: detail, isError: failed !== undefined, error: failed, refetch: vi.fn() }),
  useProductLookup: () => ({ data: { 5: { id: 5, sku: "WH-SALT", product_name: "Sea Salt 500g" } } }),
  useConfirmSalesOrder: () => confirmMut,
  useCancelSalesOrder: () => cancelMut,
  useCompleteSalesOrder: () => completeMut,
  useShipSalesOrder: (way: "ship" | "ship-in-one-step") => shipMut[way],
  useUpdateShipTo: () => shipToSave,
  useUpdateOrderDetails: () => detailsSave,
  useUpdateDelivery: () => deliverySave,
}));
const askNews = vi.fn();
const sendNews = { ...mutation() };
let news: unknown;
vi.mock("@/lib/query/line-orders", () => ({
  useOrderNews: (id: number, enabled: boolean) => (askNews(id, enabled), { data: enabled ? news : undefined }),
  useSendOrderNews: () => sendNews,
}));
vi.mock("@/lib/query/invoices", () => ({ useCreateInvoiceFromOrder: () => createInvoice }));
let links: LinkedDocument[] = [];
let history: HistoryEvent[] = [];
let trailFailed = false;
vi.mock("@/lib/query/document-trail", () => ({
  useDocumentTrail: () => ({ data: trailFailed ? undefined : { links, history }, isLoading: false, isError: trailFailed, error: new Error("down"), refetch: vi.fn() }),
  useAddNote: () => addNote,
}));
// the payment box, forms and papers have their own suites: here only what the page tells them
const finance = vi.hoisted(() => ({ goTo: vi.fn(), openPayment: vi.fn() }));
vi.mock("@/components/invoices/finance-drawers", () => ({ useFinanceDrawers: () => ({ ...finance, drawers: null }) }));
vi.mock("./order-payment", () => ({ PaymentSection: ({ role }: { role: string }) => <div data-testid="payment" data-role={role} /> }));
vi.mock("@/components/documents/attachments", () => ({ AttachmentsSection: () => <div data-testid="files" /> }));
vi.mock("./return-form", () => ({ ReturnDrawer: ({ open }: { open: boolean }) => (open ? <div data-testid="return" /> : null) }));
const form = vi.fn();
vi.mock("./sales-order-form", () => ({
  SalesOrderFormDrawer: (p: { open: boolean; source: unknown; onSaved: (o: { sales_order_id: number }) => void }) => {
    form(p.source);
    return p.open ? <button onClick={() => p.onSaved({ sales_order_id: 99 })}>saved</button> : null;
  },
}));
vi.mock("@/components/work/print-preview", () => ({ PrintPreview: ({ orderId }: { orderId: number }) => <div data-testid="papers" data-order={orderId} /> }));
vi.mock("@/components/documents/doc-preview", async (original) => ({
  ...(await original<typeof import("@/components/documents/doc-preview")>()),
  DocPreview: ({ docs }: { docs: { key: string; label: string; path: string }[] }) => (
    <ul aria-label="pdf">
      {docs.map((d) => (
        <li key={d.key}>{`${d.label} ${d.path}`}</li>
      ))}
    </ul>
  ),
}));

import { SalesOrderPage } from "./sales-order-page";

const DETAIL = {
  id: 7,
  so_number: "SO-000007",
  customer_id: 3,
  customer_name: "Acme Foods",
  status: "PACKING",
  sales_channel: "DIRECT",
  total_amount: "1250.00",
  created_at: "2026-10-01T03:00:00Z",
  attention_reason: null,
  items: [
    {
      id: 70, sales_order_id: 7, product_id: 5, quantity: "2.500", unit_price: "500.00", total_price: "1250.00",
      batch_allocations: [{ id: 1, batch_id: 9, quantity: "2.500" }],
      fulfillment_allocations: [
        { id: 8, batch_id: 9, lot_no: "L2612-01", stock_balance_id: 4, quantity: "2.500", picked_quantity: "2.500", packed_quantity: "1.000" },
      ],
    },
  ],
  shipment_number: null,
};
const invoice = (over: Partial<LinkedDocument> = {}): LinkedDocument => ({
  kind: "INVOICE", id: 12, number: "INV-2026-0004", status: "ISSUED", amount: "1337.50", balance: "1337.50", payment_status: "UNPAID", is_overdue: false, due_date: "2027-01-17", ...over,
});
const event = (over: Partial<HistoryEvent>): HistoryEvent => ({
  id: 1, at: "2026-10-01T03:00:00Z", username: "mae", action: "CREATE_SALES_ORDER", document: null, from_status: null, to_status: null, detail: "", receipt_number: null, goods: [], ...over,
});

const show = (over: Record<string, unknown> = {}, role: "ADMIN" | "WAREHOUSE" = "ADMIN") => {
  detail = { ...DETAIL, ...over };
  me.role = role;
  return render(<SalesOrderPage id={7} />);
};
const button = (name: string | RegExp) => screen.queryByRole("button", { name });
const openMenu = async () => {
  await userEvent.click(screen.getByRole("button", { name: "More" }));
  return screen.getAllByRole("menuitem").map((i) => i.textContent);
};
const choose = async (name: string) => {
  await userEvent.click(screen.getByRole("button", { name: "More" }));
  await userEvent.click(screen.getByRole("menuitem", { name }));
};

beforeEach(() => {
  for (const m of [...all, sendNews]) Object.assign(m, mutation());
  askNews.mockClear();
  news = undefined;
  for (const f of [push, replace, toast.success, toast.error, finance.goTo, finance.openPayment, form]) f.mockClear();
  links = [];
  history = [];
  trailFailed = false;
  failed = undefined;
  resetTrail();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/sales/7");
});

describe("SalesOrderPage: what the order says", () => {
  it("number, customer, and the amount the customer pays when that is not the sum of the lines", () => {
    show({ payment: { amount_due: "1337.50", paid: null, receipts: [], state: null } });
    expect(screen.getByRole("heading", { level: 1, name: "SO-000007" })).toBeInTheDocument();
    expect(screen.getByText(/Acme Foods/)).toBeInTheDocument();
    expect(screen.getAllByText("฿1,337.50")).toHaveLength(2); // at the top and under the goods
    expect(screen.getAllByText("Total with VAT")).toHaveLength(2);
    expect(screen.getAllByText("฿1,250.00").length).toBeGreaterThan(0);
  });

  it("when the prices include VAT, as at the counter, the first total is the one before VAT", () => {
    const { unmount } = show({ total_amount: "1168.22", payment: { amount_due: "1250.00", paid: null, receipts: [], state: null } });
    expect(screen.getByText("Before VAT").nextSibling).toHaveTextContent("฿1,168.22");
    unmount();
    show({ payment: { amount_due: "1337.50", paid: null, receipts: [], state: null } });
    expect(screen.queryByText("Before VAT")).toBeNull();
  });

  it("the delivery fee is between the goods and the total, which says VAT only when there is some", () => {
    const paid = { paid: null, receipts: [], state: null };
    const { unmount } = show({ delivery_fee: "50.00", payment: { amount_due: "1300.00", ...paid } });
    expect(screen.getByText("Delivery fee").nextSibling).toHaveTextContent("฿50.00");
    expect(screen.queryByText("Total with VAT")).toBeNull();
    expect(screen.getAllByText("฿1,300.00")).toHaveLength(2);
    unmount();
    show({ delivery_fee: "50.00", payment: { amount_due: "1391.00", ...paid } });
    expect(screen.getAllByText("Total with VAT")).toHaveLength(2);
  });

  it("without VAT there is one total", () => {
    show({ payment: { amount_due: "1250.00", paid: null, receipts: [], state: null } });
    expect(screen.queryByText("Total with VAT")).toBeNull();
  });

  it("quantities show only the decimals they have, the lot is one a person can read, and packing shows how far it is", () => {
    show();
    expect(screen.getByText("Sea Salt 500g")).toBeInTheDocument();
    expect(screen.getByText(/lot L2612-01/)).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Packed" })).toBeInTheDocument();
    const row = screen.getByRole("row", { name: /Sea Salt 500g/ });
    // the stored value keeps its three decimals
    expect(within(row).getAllByText("2.5")[0]).toHaveAttribute("data-raw", "2.500");
    expect(within(row).getByText("1")).toHaveAttribute("data-raw", "1.000");
  });

  it("a discount given at the counter is on its line, an order without one says nothing", () => {
    const { unmount } = show({ items: [{ ...DETAIL.items[0], discount_amount: "50.00", total_price: "1200.00" }] });
    expect(screen.getByText("฿50.00").parentElement).toHaveTextContent(/Discount/);
    unmount();
    show({ items: [{ ...DETAIL.items[0], discount_amount: "0.00" }] });
    expect(screen.queryByText(/Discount/)).toBeNull();
  });

  it("before picking and after shipping there is no such column", () => {
    const { unmount } = show({ status: "CONFIRMED" });
    expect(screen.queryByRole("columnheader", { name: /Picked|Packed/ })).toBeNull();
    unmount();
    show({ status: "SHIPPED" });
    expect(screen.queryByRole("columnheader", { name: /Picked|Packed/ })).toBeNull();
  });

  it("a reason to look into the order is said in plain words", () => {
    show({ attention_reason: "expired_allocation" });
    expect(screen.getByText(/allocated batch has expired/i)).toBeInTheDocument();
  });

  it("an order that can't be loaded offers to try again and the way to the list", () => {
    failed = new Error("boom");
    detail = undefined;
    render(<SalesOrderPage id={7} />);
    expect(button(/retry|try again/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sales" })).toHaveAttribute("href", "/sales");
  });

  it("names who is picking or packing it now, and only then", () => {
    const { unmount } = show({ fulfillment_holder: { user_id: 2, username: "nok", since: null } });
    expect(screen.getByText("Being worked on by").parentElement).toHaveTextContent("nok");
    unmount();
    show();
    expect(screen.queryByText("Being worked on by")).toBeNull();
  });
});

describe("SalesOrderPage: the next step", () => {
  it("DRAFT: an admin confirms in a dialog that says what happens to the stock", async () => {
    show({ status: "DRAFT" });
    await userEvent.click(screen.getByRole("button", { name: "Confirm order" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/confirm so-000007/i)).toBeInTheDocument();
    expect(confirmMut.mutate).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "Confirm order" }));
    expect(confirmMut.mutate).toHaveBeenCalledExactlyOnceWith(7, expect.anything());
  });

  it("DRAFT: warehouse staff wait for an admin", () => {
    show({ status: "DRAFT" }, "WAREHOUSE");
    expect(screen.getByText("Waiting for an admin to confirm this order.")).toBeInTheDocument();
    for (const name of ["Confirm order", "Ship now"]) expect(button(name)).toBeNull();
  });

  it("a refusal is explained in the dialog, with the request ID, and is gone when it is opened again", async () => {
    Object.assign(confirmMut, {
      isError: true,
      error: new ApiError({ status: 409, message: "Sales Order state conflict: CONFIRMED; requires DRAFT", requestId: "req-abc-123" }),
    });
    show({ status: "DRAFT" });
    await userEvent.click(screen.getByRole("button", { name: "Confirm order" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/this order is confirmed .* needs it to be draft/i)).toBeInTheDocument();
    expect(dialog.getByText(/req-abc-123/)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Keep as draft" }));
    expect(confirmMut.reset).toHaveBeenCalled();
  });

  it("names every product that is short", async () => {
    const message = "Not enough stock: WAT-600 Water (600 ml) (needs 27, has 25 bottle); SALT-1 Salt (needs 2.5, has 0 bag)";
    Object.assign(confirmMut, { isError: true, error: new ApiError({ status: 409, message }) });
    show({ status: "DRAFT" });
    await userEvent.click(screen.getByRole("button", { name: "Confirm order" }));
    expect(within(screen.getByRole("dialog")).getByText(/not enough stock left to sell:/i)).toHaveTextContent(
      "WAT-600 Water (600 ml): needs 27, has 25 bottle SALT-1 Salt: needs 2.5, has 0 bag",
    );
  });

  it("picking and packing are other pages", () => {
    const { unmount } = show({ status: "CONFIRMED" }, "WAREHOUSE");
    expect(screen.getByRole("link", { name: "Start picking" })).toHaveAttribute("href", "/picking/7");
    unmount();
    show({ status: "PACKING" }, "WAREHOUSE");
    expect(screen.getByRole("link", { name: "Go to packing" })).toHaveAttribute("href", "/packing/7");
  });

  it("ships after a question, and says the shipment number", async () => {
    shipMut.ship.mutate.mockImplementation((_id, { onSuccess }) =>
      onSuccess({ sales_order_id: 7, so_number: "SO-000007", status: "SHIPPED", shipment_number: "SHIP-000007" }),
    );
    show({ status: "READY_TO_SHIP" }, "WAREHOUSE");
    await userEvent.click(screen.getByRole("button", { name: "Ship order" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Ship order" }));
    expect(shipMut.ship.mutate).toHaveBeenCalledWith(7, expect.anything());
    expect(toast.success.mock.calls[0][1].description).toMatch(/SHIP-000007/);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("ships in one step, for an admin: it says that nothing is scanned, and uses its own endpoint", async () => {
    show({ status: "DRAFT" });
    await userEvent.click(screen.getByRole("button", { name: "Ship now" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/nothing is checked by scanning/i)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Ship now" }));
    expect(shipMut["ship-in-one-step"].mutate).toHaveBeenCalledTimes(1);
    expect(shipMut.ship.mutate).not.toHaveBeenCalled();
  });

  it("closing an order is not about money or the courier, and the dialog says so", async () => {
    links = [invoice({ payment_status: "PAID", balance: "0.00" })];
    show({ status: "SHIPPED" });
    await userEvent.click(screen.getByRole("button", { name: "Complete order" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/does not imply payment settlement or courier delivery/i)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Complete order" }));
    expect(completeMut.mutate).toHaveBeenCalledWith(7, expect.anything());
  });
});

describe("SalesOrderPage: the money after shipping", () => {
  it("makes the invoice (or finds the one there is) and goes to it", async () => {
    createInvoice.mutate.mockImplementation((_id, { onSuccess }) => onSuccess({ id: 5, invoice_created: false }));
    show({ status: "SHIPPED" });
    await userEvent.click(screen.getByRole("button", { name: "Create invoice" }));
    expect(createInvoice.mutate).toHaveBeenCalledWith(7, expect.anything());
    expect(finance.goTo).toHaveBeenCalledWith("INVOICE", 5);
  });

  it("records the payment of the invoice that is owed", async () => {
    links = [invoice()];
    show({ status: "SHIPPED" });
    expect(screen.getByText("The customer owes ฿1,337.50 on INV-2026-0004, due 17/01/2027.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Receive payment" }));
    expect(finance.openPayment).toHaveBeenCalledWith({ customerId: 3, customerName: "Acme Foods", invoiceIds: [12] });
  });

  it("offers nothing when it could not learn which documents there are", () => {
    trailFailed = true;
    show({ status: "SHIPPED" });
    for (const name of ["Create invoice", "Complete order"]) expect(button(name)).toBeNull();
  });

  it("is not the warehouse's work", () => {
    show({ status: "SHIPPED" }, "WAREHOUSE");
    for (const name of ["Create invoice", "Receive payment", "Complete order"]) expect(button(name)).toBeNull();
    expect(screen.queryByTestId("files")).toBeNull(); // the slips are for admins
  });
});

describe("SalesOrderPage: linked documents", () => {
  it("each shows its number and where it stands, and leads to its page", () => {
    links = [invoice(), { ...invoice({ kind: "PAYMENT_RECEIPT", id: 4, number: "RC-2026-0009", amount: "100.00", balance: null, payment_status: null }) }];
    show({ status: "SHIPPED" });
    const place = within(screen.getByRole("region", { name: "Linked documents" }));
    expect(place.getByRole("link", { name: /INV-2026-0004/ })).toHaveTextContent("Unpaid ฿1,337.50");
    expect(place.getByRole("link", { name: /RC-2026-0009/ })).toHaveAttribute("href", "/payment-receipts/4");
  });

  it("nothing is there before it exists", () => {
    show({ status: "DRAFT" });
    expect(screen.queryByRole("region", { name: "Linked documents" })).toBeNull();
  });

  it("the packing slip and the label, once it is packed", async () => {
    const { unmount } = show({ status: "PACKING" });
    expect(button(/Packing slip/)).toBeNull();
    unmount();
    show({ status: "SHIPPED", shipment_number: "SHIP-000007" }, "WAREHOUSE");
    const papers = screen.getByRole("button", { name: /Packing slip and label/ });
    expect(papers).toHaveTextContent("SHIP-000007");
    await userEvent.click(papers);
    expect(within(screen.getByRole("dialog")).getByTestId("papers")).toHaveAttribute("data-order", "7");
  });

  it("View document has the invoices and the quotation", () => {
    links = [invoice({ kind: "QUOTATION", id: 3, number: "QT-2026-0007", status: "CONVERTED" }), invoice()];
    show({ status: "SHIPPED" });
    expect(within(screen.getByRole("list", { name: "pdf" })).getAllByRole("listitem").map((i) => i.textContent)).toEqual([
      "Invoice INV-2026-0004 /api/bff/invoices/12/pdf",
      "Quotation QT-2026-0007 /api/bff/quotations/3/pdf",
    ]);
  });
});

describe("SalesOrderPage: More", () => {
  it("has what fits the order's status and the person", async () => {
    const cases: [string, "ADMIN" | "WAREHOUSE", string[]][] = [
      ["DRAFT", "ADMIN", ["Edit order", "Order again", "Cancel order"]],
      ["DRAFT", "WAREHOUSE", ["Cancel order"]],
      ["SHIPPED", "ADMIN", ["Order again", "Return items", "Stock movements"]],
      ["COMPLETED", "WAREHOUSE", ["Return items", "Stock movements"]],
      ["CANCELLED", "ADMIN", ["Order again"]],
    ];
    for (const [status, role, entries] of cases) {
      const { unmount } = show({ status }, role);
      expect(await openMenu()).toEqual(entries);
      unmount();
    }
    show({ status: "CANCELLED" }, "WAREHOUSE");
    expect(button("More")).toBeNull();
  });

  it("cancelling reminds that the customer has paid, and asks first", async () => {
    show({ status: "CONFIRMED", payment: { amount_due: "700.00", paid: { amount: "700.00", paid_on: "2026-10-01", method: "CASH", marked_by: "mae" }, receipts: [], state: "MARKED" } });
    await choose("Cancel order");
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/already paid ฿700.00/)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel order" }));
    expect(cancelMut.mutate).toHaveBeenCalledWith(7, expect.anything());
  });

  it("goods come back in the return form", async () => {
    show({ status: "SHIPPED" }, "WAREHOUSE");
    await choose("Return items");
    expect(screen.getByTestId("return")).toBeInTheDocument();
  });

  it("order again: the form is filled from this order, and the new order gets its own page", async () => {
    show({ status: "SHIPPED" });
    await choose("Order again");
    const source = form.mock.lastCall![0];
    expect(source).toMatchObject({ mode: "repeat", order: { id: 7 } });
    expect(source.productOf(5)).toEqual({ name: "Sea Salt 500g", sku: "WH-SALT" });
    await userEvent.click(screen.getByRole("button", { name: "saved" }));
    expect(push).toHaveBeenCalledWith("/sales/99");
  });

  it("the movements of this order's stock", async () => {
    show({ status: "SHIPPED" });
    await choose("Stock movements");
    expect(push).toHaveBeenCalledWith("/inventory/ledger?reference_number=SO-000007");
  });
});

describe("SalesOrderPage: ship-to, details and courier", () => {
  const SHIP_TO = {
    name: "Khun Mae", phone: "0899999999", address: "12 ถนนนิมมานเหมินท์ ต.สุเทพ อ.เมืองเชียงใหม่ จ.เชียงใหม่ 50200",
    address_parts: { house_no: "12", road: "นิมมานเหมินท์", subdistrict: "สุเทพ", district: "เมืองเชียงใหม่", province: "เชียงใหม่", postal_code: "50200" },
    note: "leave with the guard", source: "order",
  };
  const TOLD = { customer_reference: "PO-9", promised_date: "2020-01-05", notes: "call first\nbefore noon", carrier: "Flash Express", tracking_number: "TH0123" };

  it("shows the channel and where the order ships", () => {
    show({ sales_channel: "LINE", ship_to: SHIP_TO });
    for (const text of ["LINE", "Khun Mae", SHIP_TO.address, "Delivery note: leave with the guard"]) expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("an older order says its ship-to is the customer's current details", () => {
    show({ ship_to: { ...SHIP_TO, note: null, source: "customer" } });
    expect(screen.getByText(/From the customer's current details/)).toBeInTheDocument();
  });

  it("an admin changes the ship-to before the order ships", async () => {
    const user = userEvent.setup();
    shipToSave.mutateAsync.mockResolvedValue({});
    show({ sales_channel: "FACEBOOK", ship_to: SHIP_TO });
    await user.click(screen.getByRole("button", { name: "Change ship-to" }));
    const dialog = await screen.findByRole("dialog", { name: "Change where this order ships" });
    const phone = within(dialog).getByLabelText("Receiver's phone");
    await user.clear(phone);
    await user.type(phone, "021234567");
    await user.click(within(dialog).getByRole("button", { name: "Save ship-to" }));
    await waitFor(() =>
      expect(shipToSave.mutateAsync).toHaveBeenCalledWith({
        id: 7,
        shipTo: expect.objectContaining({ name: "Khun Mae", phone: "021234567", note: "leave with the guard" }),
      }),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Ship-to saved"));
    expect(screen.queryByRole("dialog", { name: "Change where this order ships" })).toBeNull();
  });

  it("no change once shipped, and never for warehouse staff", () => {
    const { unmount } = show({ status: "SHIPPED", ship_to: SHIP_TO });
    expect(button("Change ship-to")).toBeNull();
    unmount();
    show({ ship_to: SHIP_TO }, "WAREHOUSE");
    expect(screen.getByText("Khun Mae")).toBeInTheDocument();
    expect(button("Change ship-to")).toBeNull();
  });

  it("shows what the order says, and that the promised day has passed", () => {
    show(TOLD);
    for (const text of ["PO-9", "Flash Express", "TH0123", "late", /call first/]) expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("a shipped order is not late, and has no courier until it is told", () => {
    show({ status: "SHIPPED", promised_date: "2020-01-05", shipment_number: "SHIP-000007" });
    for (const text of ["Courier", "Tracking number", "late"]) expect(screen.queryByText(text)).toBeNull();
  });

  it("warehouse staff fill in the tracking number, and only that", async () => {
    deliverySave.mutateAsync.mockResolvedValue({});
    show({ status: "SHIPPED" }, "WAREHOUSE");
    expect(button("Change details")).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add tracking number" }));
    const dialog = await screen.findByRole("dialog", { name: "Courier and tracking number" });
    await user.click(within(dialog).getByRole("button", { name: "Flash Express" }));
    await user.type(within(dialog).getByLabelText("Tracking number"), "TH9");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(deliverySave.mutateAsync).toHaveBeenCalledWith({ id: 7, delivery: { carrier: "Flash Express", tracking_number: "TH9" } });
  });

  it("an admin changes the details, also after shipping", async () => {
    detailsSave.mutateAsync.mockResolvedValue({});
    show({ ...TOLD, status: "SHIPPED" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Change details" }));
    const dialog = await screen.findByRole("dialog", { name: "Order details" });
    await user.clear(within(dialog).getByLabelText("Customer PO number"));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(detailsSave.mutateAsync).toHaveBeenCalledWith({ id: 7, details: { customer_reference: "", promised_date: "2020-01-05", notes: TOLD.notes } });
  });

  it("a cancelled order can't be changed", () => {
    show({ status: "CANCELLED" });
    for (const name of ["Change details", "Change ship-to", "Add tracking number"]) expect(button(name)).toBeNull();
  });
});

describe("SalesOrderPage: history and notes", () => {
  it("says who did what, newest first, with four shown and the rest one press away", async () => {
    history = [
      event({ id: 6, action: "ADD_NOTE", detail: "Deliver before 2 pm", username: "mae" }),
      event({ id: 5, action: "ISSUE_INVOICE", document: { kind: "INVOICE", id: 12, number: "INV-2026-0004" }, detail: "Total 1337.50" }),
      event({ id: 4, from_status: "PACKING", to_status: "SHIPPED", username: "nok" }),
      event({ id: 3, from_status: "CONFIRMED", to_status: "PICKING", username: "nok" }),
      event({ id: 2, from_status: "DRAFT", to_status: "CONFIRMED" }),
      event({ id: 1 }),
    ];
    show({ status: "SHIPPED" });
    const panel = within(screen.getByRole("region", { name: "History" }));
    const items = panel.getAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveTextContent("Deliver before 2 pm");
    expect(items[2]).toHaveTextContent(/^Shippednok · /);
    expect(panel.getByRole("link", { name: "INV-2026-0004" })).toHaveAttribute("href", "/invoices/12");
    await userEvent.click(panel.getByRole("button", { name: "Show 2 more" }));
    expect(panel.getAllByRole("listitem")).toHaveLength(6);
  });

  it("saves a note for the team and empties the box; an empty one can't be saved", async () => {
    addNote.mutate.mockImplementation((_text, { onSuccess }) => onSuccess());
    show({}, "WAREHOUSE");
    const write = screen.getByRole("button", { name: "Write a note" });
    expect(write).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(write);
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    const box = screen.getByLabelText("Write a note for the team");
    expect(box).toHaveFocus();
    await userEvent.type(box, "  Call the customer first ");
    await userEvent.click(save);
    expect(addNote.mutate).toHaveBeenCalledWith("Call the customer first", expect.anything());
    expect(box).toHaveValue("");
    expect(write).toHaveAttribute("aria-expanded", "false"); // done: the box closes
  });

  it("keeps the text of a note that was not saved", async () => {
    addNote.mutate.mockImplementation((_text, { onError }) => onError(new ApiError({ status: 500, message: "x" })));
    show();
    await userEvent.click(screen.getByRole("button", { name: "Write a note" }));
    const box = screen.getByLabelText("Write a note for the team");
    await userEvent.type(box, "Call first");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(box).toHaveValue("Call first");
    expect(screen.getByRole("button", { name: "Write a note" })).toHaveAttribute("aria-expanded", "true");
    expect(toast.error).toHaveBeenCalled();
  });
});

describe("SalesOrderPage: the way here", () => {
  const trail = () => within(screen.getByRole("navigation", { name: "The way here" }));

  it("opened by its address, the list is one step back", () => {
    show();
    expect(trail().getByRole("link", { name: "Sales" })).toHaveAttribute("href", "/sales");
    expect(trail().getByText("SO-000007")).toHaveAttribute("aria-current", "page");
    expect(button("Next one in the list")).toBeNull();
  });

  it("from the list: back to it as it was, and to the orders beside this one", async () => {
    window.history.replaceState(null, "", "/sales?q=mae");
    startTrail("SALES_ORDER", [{ id: 8 }, { id: 7 }]);
    window.history.replaceState(null, "", "/sales/7");
    show();
    expect(trail().getByRole("link", { name: "Sales" })).toHaveAttribute("href", "/sales?q=mae");
    expect(screen.getByText("2 of 2")).toBeInTheDocument();
    expect(button("Next one in the list")).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Previous one in the list" }));
    expect(replace).toHaveBeenCalledWith("/sales/8");
  });

  it("from other documents: the last three are shown, and the older ones are under …", async () => {
    startTrail("INVOICE");
    const steps = [["INVOICE", 1, "INV-1"], ["PAYMENT_RECEIPT", 2, "RC-2"], ["ADJUSTMENT_NOTE", 3, "ADJ-3"]] as const;
    for (const [kind, id, number] of steps) {
      if (id > 1) (await import("@/lib/doc-trail")).followTrail();
      arriveAt({ kind, id, number }, `/x/${id}`);
    }
    (await import("@/lib/doc-trail")).followTrail();
    show();
    expect(trail().getAllByRole("listitem").map((i) => i.textContent)).toEqual(["Sales", "…", "RC-2", "ADJ-3", "SO-000007"]);
    await userEvent.click(trail().getByRole("button", { name: "1 earlier documents" }));
    const first = screen.getByRole("menuitem", { name: /INV-1/ });
    expect(first).toHaveAttribute("href", "/invoices/1");
  });
});

describe("SalesOrderPage: news for a customer in LINE", () => {
  const item = (kind: string, over: Record<string, unknown> = {}) => ({ kind, text: null, sent: [], told: false, ...over });
  const line = (over: Record<string, unknown> = {}) => ({
    recipient: "LINKED", mode: "live", ready: true, chat_order_id: 42, url: "https://shop.example.com/shop?view=order&order=42-tok",
    news: [item("total", { text: "ยอดรวม 1,250.00 บาท" }), item("shipped")], ...over,
  });
  const card = () => within(screen.getByRole("region", { name: "Tell the customer in LINE" }));

  it("shows the total to send as soon as the order is confirmed, and sends it when asked", async () => {
    news = line();
    show({ status: "DRAFT", sales_channel: "LINE" });
    expect(screen.queryByText("ยอดรวม 1,250.00 บาท")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Confirm order" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm order" }));
    act(() => confirmMut.mutate.mock.calls[0][1].onSuccess({ sales_order_id: 7, so_number: "SO-000007", status: "CONFIRMED" }));
    const dialog = within(await screen.findByRole("dialog", { name: "The total" }));
    expect(dialog.getByText("ยอดรวม 1,250.00 บาท")).toBeInTheDocument();
    expect(sendNews.mutate).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "Send in LINE" }));
    expect(sendNews.mutate).toHaveBeenCalledWith("total", expect.anything());
    act(() => sendNews.mutate.mock.calls[0][1].onSuccess());
    expect(toast.success).toHaveBeenLastCalledWith("Queued; it goes out within a minute");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("offers again only what the customer does not have in these words, and says what failed", () => {
    const sent = (status: string, last_error: string | null = null) => ({ id: 1, text: "x", status, last_error, created_at: "2026-12-27T03:00:00Z", sent_at: null });
    news = line({ news: [item("total", { text: "x", told: true, sent: [sent("SENT")] }), item("shipped", { text: "y", sent: [sent("DEAD", "LINE says no")] })] });
    show({ status: "SHIPPED", sales_channel: "LINE" });
    expect(card().getAllByRole("button", { name: /send again|See the message/ })).toHaveLength(1);
    expect(card().getByText("LINE says no")).toBeInTheDocument();
    expect(card().getByRole("button", { name: "Copy the tracking link" })).toBeInTheDocument();
  });

  it("says why nothing can be sent", () => {
    for (const [over, words] of [
      [{ recipient: "BLOCKED" }, /blocked or removed/],
      [{ recipient: "NONE" }, /no LINE or Messenger account/],
      [{ ready: false }, /not set up to send/],
    ] as const) {
      news = line(over);
      const { unmount } = show({ status: "CONFIRMED", sales_channel: "LINE" });
      expect(card().getByText(words)).toBeInTheDocument();
      expect(card().queryByRole("button", { name: "See the message and send" })).toBeNull();
      unmount();
    }
  });

  it("tells a customer in Messenger, and says until when", async () => {
    const messenger = (over: Record<string, unknown> = {}) =>
      line({ channel: "FACEBOOK", until: new Date(Date.now() + 3_600_000).toISOString(), news: [item("total", { text: "ยอดรวม 1,250.00 บาท", buttons: ["ชำระเงิน", "ดูออเดอร์"] })], ...over });
    const there = () => within(screen.getByRole("region", { name: "Tell the customer in Messenger" }));
    news = messenger();
    const { unmount } = show({ status: "CONFIRMED", sales_channel: "FACEBOOK" });
    expect(there().getByText(/Any message can be sent until/)).toBeInTheDocument();
    await userEvent.click(there().getByRole("button", { name: "See the message and send" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("Buttons under the message: ชำระเงิน, ดูออเดอร์")).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Send in Messenger" }));
    expect(sendNews.mutate).toHaveBeenCalledWith("total", expect.anything());
    unmount();
    for (const [over, words, offered] of [
      [{ until: "2026-12-01T00:00:00Z" }, /in the words Facebook has approved/, 1],
      [{ until: "2026-12-01T00:00:00Z", recipient: "LATE" }, /answer by hand in the Page's inbox/, 0],
    ] as const) {
      news = messenger(over);
      const late = show({ status: "CONFIRMED", sales_channel: "FACEBOOK" });
      expect(there().getByText(words)).toBeInTheDocument();
      expect(there().queryAllByRole("button", { name: "See the message and send" })).toHaveLength(offered);
      late.unmount();
    }
  });

  it("asks the server only for an admin and an order from LINE, and is quiet for one typed in the office", () => {
    news = line();
    show({ sales_channel: "PHONE" }).unmount();
    show({ sales_channel: "LINE" }, "WAREHOUSE").unmount();
    expect(askNews.mock.calls.every(([, enabled]) => enabled === false)).toBe(true);
    news = line({ chat_order_id: null, news: [] });
    show({ sales_channel: "LINE" });
    expect(screen.queryByRole("region", { name: "Tell the customer in LINE" })).toBeNull();
  });
});
