import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SalesChannel } from "@/lib/api/schemas/sales";

/* R5.0 characterization — Sales Order detail drawer (previously untested). */

let detail: unknown;
let detailState = { isLoading: false, isError: false, error: undefined as unknown };
const refetch = vi.fn();
const shipToSave = { mutateAsync: vi.fn(), isPending: false };
const detailsSave = { mutateAsync: vi.fn(), isPending: false };
const deliverySave = { mutateAsync: vi.fn(), isPending: false };
const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: vi.fn() } }));
vi.mock("@/lib/query/sales", () => ({
  useSalesOrder: () => ({ data: detail, ...detailState, refetch }),
  useUpdateShipTo: () => shipToSave,
  useUpdateOrderDetails: () => detailsSave,
  useUpdateDelivery: () => deliverySave,
  useProductLookup: () => ({
    data: { 5: { id: 5, sku: "WH-SALT", product_name: "Sea Salt 500g", barcode: "880", track_batch: false, track_expiry: false } },
  }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
// actions, payment + documents have their own suites; here only what the drawer passes them
vi.mock("./order-payment", () => ({
  PaymentSection: ({ order, role }: { order: { id: number }; role: string }) => <div data-testid="payment" data-order={order.id} data-role={role} />,
}));
vi.mock("./sales-actions", () => ({
  SalesActions: (p: { id: number; status: string; soNumber: string | null; role: string }) => (
    <div data-testid="actions" data-id={p.id} data-status={p.status} data-so={p.soNumber ?? ""} data-role={p.role} />
  ),
}));
vi.mock("./sales-documents", () => ({ SalesDocuments: ({ orderId }: { orderId: number }) => <div data-testid="documents" data-order={orderId} /> }));
// UI pack 3c: the linked invoice / quotation lists feed the document preview (its own suite covers the pane)
let linkedInvoices: unknown[] = [];
let linkedQuotations: unknown[] = [];
const linkedCalls = vi.fn();
vi.mock("@/lib/query/invoices", () => ({
  useInvoices: (q: unknown) => (linkedCalls("invoices", q), { data: { items: linkedInvoices } }),
}));
vi.mock("@/lib/query/quotations", () => ({
  useQuotations: (q: unknown) => (linkedCalls("quotations", q), { data: { items: linkedQuotations } }),
}));
vi.mock("@/components/documents/doc-preview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/documents/doc-preview")>()),
  DocPreview: ({ docs }: { docs: { key: string; label: string; path: string }[] }) =>
    docs.length ? <ul data-testid="preview">{docs.map((d) => <li key={d.key} data-path={d.path}>{d.label}</li>)}</ul> : null,
}));

import { rowToOpen, SalesDetailDrawer } from "./sales-detail";

const ROW = {
  id: 7,
  so_number: "SO-000007",
  customer_id: 3,
  customer_name: "Acme Foods",
  status: "PACKING",
  sales_channel: "DIRECT" as SalesChannel,
  item_count: 1,
  total_quantity: "2.500",
  total_amount: "1250.00",
  created_at: "2026-10-01T03:00:00Z",
  last_activity_at: "2026-10-02T03:00:00Z",
  picked_pct: 100,
  packed_pct: 40,
  attention_reason: null as string | null,
};
const DETAIL = {
  id: 7,
  so_number: "SO-000007",
  customer_id: 3,
  status: "PACKING",
  total_amount: "1250",
  created_at: "2026-10-01T03:00:00Z",
  items: [
    {
      id: 70,
      sales_order_id: 7,
      product_id: 5,
      quantity: "2.5",
      unit_price: "500",
      total_price: "1250",
      batch_allocations: [{ id: 1, batch_id: 9, quantity: "2.5" }],
      fulfillment_allocations: [
        { id: 8, batch_id: 9, lot_no: "L2612-01", stock_balance_id: 4, quantity: "2.5", picked_quantity: "2.5", packed_quantity: "1" },
      ],
    },
  ],
  picked_at: "2026-10-02T03:00:00Z",
  picked_by_user_id: 4,
  packed_at: null,
  packed_by_user_id: null,
  shipped_at: null,
  shipped_by_user_id: null,
  shipment_number: null,
};

beforeEach(() => {
  shipToSave.mutateAsync.mockReset().mockResolvedValue({});
  detail = DETAIL;
  detailState = { isLoading: false, isError: false, error: undefined };
  linkedInvoices = [];
  linkedQuotations = [];
  linkedCalls.mockClear();
});

const open = (row = ROW, role: "admin" | "warehouse" = "admin") =>
  render(<SalesDetailDrawer row={row} open onOpenChange={() => {}} role={role} />);

describe("SalesDetailDrawer — characterization (R5.0)", () => {
  it("an order just made shows its own customer, lines and total, though no list holds it yet", () => {
    detail = { ...DETAIL, customer_name: "Mae Shop" };
    render(<SalesDetailDrawer row={rowToOpen({ sales_order_id: 7, so_number: "SO-000007", status: "DRAFT" })} open onOpenChange={() => {}} role="ADMIN" onWrite={vi.fn()} />);
    const value = (label: string) => screen.getAllByText(label).map((node) => node.parentElement!.textContent).join(" ");
    expect(value("Customer")).toContain("Mae Shop");
    expect(value("Items")).toContain("1");
    expect(value("Total quantity")).toContain("2.5");
    expect(value("Total amount")).toContain("1,250.00");
  });

  it("shows the order identity, customer and money at two decimals", () => {
    open();
    expect(screen.getAllByText("SO-000007").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Acme Foods").length).toBeGreaterThan(0);
    expect(screen.getAllByText("฿1,250.00").length).toBeGreaterThan(0);
  });

  it("shows line and allocation quantities at three decimals (never rounded)", () => {
    open();
    expect(screen.getAllByText("2.500").length).toBeGreaterThan(0);
    expect(screen.getAllByText("1.000").length).toBeGreaterThan(0); // packed 1
    expect(screen.getByText("lot L2612-01")).toBeInTheDocument(); // the lot a person can read, not its row id
  });

  it("passes id, live status, SO number and role to the actions", () => {
    open(ROW, "warehouse");
    const a = screen.getByTestId("actions");
    expect(a).toHaveAttribute("data-id", "7");
    expect(a).toHaveAttribute("data-status", "PACKING");
    expect(a).toHaveAttribute("data-so", "SO-000007");
    expect(a).toHaveAttribute("data-role", "warehouse");
  });

  it("documents appear only from READY_TO_SHIP on", () => {
    const { unmount } = open();
    expect(screen.queryByTestId("documents")).toBeNull();
    unmount();
    detail = { ...DETAIL, status: "READY_TO_SHIP" };
    open({ ...ROW, status: "READY_TO_SHIP" });
    expect(screen.getByTestId("documents")).toHaveAttribute("data-order", "7");
  });

  it("an attention reason is shown as an alert with the mapped copy", () => {
    open({ ...ROW, attention_reason: "expired_allocation" });
    expect(screen.getByRole("alert")).toHaveTextContent(/allocated batch has expired/i);
  });

  it("a failed detail load offers a retry", () => {
    detail = undefined;
    detailState = { isLoading: false, isError: true, error: new Error("boom") };
    open();
    expect(screen.getByRole("button", { name: /retry|try again/i })).toBeInTheDocument();
  });

  it("names who is picking or packing the order now, and only then", () => {
    detail = { ...DETAIL, status: "PICKING", fulfillment_holder: { user_id: 2, username: "nok", since: null } };
    const { unmount } = open();
    expect(screen.getByText("Being worked on by")).toBeInTheDocument();
    expect(screen.getByText("nok")).toBeInTheDocument();
    unmount();
    detail = { ...DETAIL, status: "PICKING" };
    open();
    expect(screen.queryByText("Being worked on by")).not.toBeInTheDocument();
  });

  it("the shipment number is shown once the backend has one", () => {
    detail = { ...DETAIL, status: "SHIPPED", shipped_at: "2026-10-03T03:00:00Z", shipment_number: "SHIP-000007" };
    open({ ...ROW, status: "SHIPPED" });
    expect(screen.getByText("SHIP-000007")).toBeInTheDocument();
  });
});

describe("SalesDetailDrawer — linked documents preview (UI pack 3c)", () => {
  it("admin: previews the order's invoices, then the quotation it came from", () => {
    linkedInvoices = [{ id: 12, invoice_number: "INV-2569-0004", status: "ISSUED", updated_at: "2026-12-10T16:25:00Z" }];
    linkedQuotations = [{ id: 3, quotation_number: "QT-2569-0007", status: "CONVERTED", updated_at: null }];
    open();
    const items = screen.getByTestId("preview").querySelectorAll("li");
    expect([...items].map((li) => [li.textContent, li.getAttribute("data-path")])).toEqual([
      ["Invoice INV-2569-0004", "/api/bff/invoices/12/pdf"],
      ["Quotation QT-2569-0007", "/api/bff/quotations/3/pdf"],
    ]);
    expect(linkedCalls).toHaveBeenCalledWith("invoices", { sales_order_id: 7, page: 1, page_size: 5 });
    expect(linkedCalls).toHaveBeenCalledWith("quotations", { sales_order_id: 7, page: 1, page_size: 5 });
  });

  it("no linked document: no preview", () => {
    open();
    expect(screen.queryByTestId("preview")).toBeNull();
  });

  it("warehouse: finance documents are not fetched", () => {
    open(ROW, "warehouse");
    expect(screen.queryByTestId("preview")).toBeNull();
    expect(linkedCalls).not.toHaveBeenCalled();
  });
});

describe("SalesDetailDrawer — C1 channel and ship-to", () => {
  const SHIP_TO = {
    name: "Khun Mae",
    phone: "0899999999",
    address: "12 ถนนนิมมานเหมินท์ ต.สุเทพ อ.เมืองเชียงใหม่ จ.เชียงใหม่ 50200",
    address_parts: { house_no: "12", road: "นิมมานเหมินท์", subdistrict: "สุเทพ", district: "เมืองเชียงใหม่", province: "เชียงใหม่", postal_code: "50200" },
    note: "leave with the guard",
    source: "order",
  };

  it("shows the channel and where the order ships", () => {
    detail = { ...DETAIL, sales_channel: "LINE", ship_to: SHIP_TO };
    open({ ...ROW, sales_channel: "LINE" as const });
    expect(screen.getByText("LINE")).toBeInTheDocument();
    expect(screen.getByText("Khun Mae")).toBeInTheDocument();
    expect(screen.getByText(SHIP_TO.address)).toBeInTheDocument();
    expect(screen.getByText("Delivery note: leave with the guard")).toBeInTheDocument();
  });

  it("an older order says its ship-to is the customer's current details", () => {
    detail = { ...DETAIL, ship_to: { ...SHIP_TO, note: null, source: "customer" } };
    open();
    expect(screen.getByText(/From the customer's current details/)).toBeInTheDocument();
  });

  it("an admin changes the ship-to before the order ships", async () => {
    const user = userEvent.setup();
    detail = { ...DETAIL, sales_channel: "FACEBOOK", ship_to: SHIP_TO };
    open();
    await user.click(screen.getByRole("button", { name: "Change ship-to" }));
    const dialog = await screen.findByRole("dialog", { name: "Change where this order ships" });
    const phone = within(dialog).getByLabelText("Receiver's phone");
    expect(phone).toHaveValue("0899999999");
    await user.clear(phone);
    await user.type(phone, "021234567");
    await user.click(within(dialog).getByRole("button", { name: "Save ship-to" }));
    await waitFor(() =>
      expect(shipToSave.mutateAsync).toHaveBeenCalledWith({
        id: 7,
        shipTo: expect.objectContaining({ name: "Khun Mae", phone: "021234567", note: "leave with the guard" }),
      }),
    );
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Ship-to saved"));
    expect(screen.queryByRole("dialog", { name: "Change where this order ships" })).toBeNull();
  });

  it("no change once shipped, and never for warehouse staff", () => {
    detail = { ...DETAIL, status: "SHIPPED", ship_to: SHIP_TO };
    const { unmount } = open({ ...ROW, status: "SHIPPED" });
    expect(screen.queryByRole("button", { name: "Change ship-to" })).toBeNull();
    unmount();
    detail = { ...DETAIL, ship_to: SHIP_TO };
    open(ROW, "warehouse");
    expect(screen.getByText("Khun Mae")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change ship-to" })).toBeNull();
  });
});

describe("SalesDetailDrawer — details, courier, edit and order again", () => {
  const TOLD = { customer_reference: "PO-9", promised_date: "2020-01-05", notes: "call first\nbefore noon", carrier: "Flash Express", tracking_number: "TH0123" };
  const open = (over: object, role: "ADMIN" | "WAREHOUSE" = "ADMIN") => {
    detail = { ...DETAIL, ...over };
    const onWrite = vi.fn();
    const status = (over as { status?: string }).status ?? DETAIL.status;
    render(<SalesDetailDrawer row={{ ...ROW, status }} open onOpenChange={() => {}} role={role} onWrite={onWrite} />);
    return onWrite;
  };

  it("shows what the order says, and that the promised day has passed", () => {
    open(TOLD);
    for (const text of ["PO-9", "Flash Express", "TH0123", "late"]) expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByText(/call first/)).toBeInTheDocument();
  });

  it("says nothing about what was not told, and a shipped order is not late", () => {
    open({ status: "SHIPPED", promised_date: "2020-01-05" });
    for (const text of ["Customer PO number", "Courier", "Tracking number", "late"]) expect(screen.queryByText(text)).toBeNull();
  });

  it("warehouse staff fill in the tracking number, and only that", async () => {
    deliverySave.mutateAsync.mockResolvedValue({});
    const onWrite = open({ status: "SHIPPED" }, "WAREHOUSE");
    for (const name of ["Change details", "Order again", "Edit order"]) expect(screen.queryByRole("button", { name })).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add tracking number" }));
    const dialog = await screen.findByRole("dialog", { name: "Courier and tracking number" });
    await user.click(within(dialog).getByRole("button", { name: "Flash Express" }));
    await user.type(within(dialog).getByLabelText("Tracking number"), "TH9");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(deliverySave.mutateAsync).toHaveBeenCalledWith({ id: 7, delivery: { carrier: "Flash Express", tracking_number: "TH9" } });
    expect(onWrite).not.toHaveBeenCalled();
  });

  it("an admin changes the details, also after shipping", async () => {
    detailsSave.mutateAsync.mockResolvedValue({});
    open({ ...TOLD, status: "SHIPPED" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Change details" }));
    const dialog = await screen.findByRole("dialog", { name: "Order details" });
    await user.clear(within(dialog).getByLabelText("Customer PO number"));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(detailsSave.mutateAsync).toHaveBeenCalledWith({
      id: 7,
      details: { customer_reference: "", promised_date: "2020-01-05", notes: TOLD.notes },
    });
  });

  it("only a draft can be edited; any order can be made again", async () => {
    const user = userEvent.setup();
    const onWrite = open({ status: "DRAFT" });
    await user.click(screen.getByRole("button", { name: "Edit order" }));
    expect(onWrite.mock.calls[0][0]).toMatchObject({ mode: "edit", order: { id: 7 } });
    expect(onWrite.mock.calls[0][0].productOf(5)).toEqual({ name: "Sea Salt 500g", sku: "WH-SALT" });
    await user.click(screen.getByRole("button", { name: "Order again" }));
    expect(onWrite.mock.calls[1][0].mode).toBe("repeat");
    expect(screen.queryByRole("button", { name: /tracking number/i })).toBeNull(); // nothing to carry yet
  });

  it("a cancelled order can be made again but not changed", () => {
    open({ status: "CANCELLED" });
    expect(screen.getByRole("button", { name: "Order again" })).toBeInTheDocument();
    for (const name of ["Change details", "Edit order", "Add tracking number"]) expect(screen.queryByRole("button", { name })).toBeNull();
  });
});
