import { beforeEach, describe, expect, it, vi } from "vitest";
import { render as rtlRender, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/*
 * R5.0 characterization — the exact Create Sales Order request. Creation is
 * NOT keyed (POST /sales-orders sends no Idempotency-Key, backend accepts
 * none) and is never retried: one submit, one request.
 */

const createMutate = vi.fn();
/** which order the form saves to: null = a new one */
const savedId = vi.fn();
let sellable: Record<number, string> = {};
let createState = { isPending: false, isError: false, error: undefined as unknown };
vi.mock("@/lib/query/sales", () => ({
  useSaveSalesOrder: (id: number | null) => (savedId(id), { mutate: createMutate, ...createState }),
  useCustomerSearch: () => ({
    data: [
      { id: 3, customer_name: "Acme Foods", phone: null, email: null },
      { id: 4, customer_name: "Baan Suan", phone: null, email: null },
    ],
    isFetching: false,
  }),
  useSellableStock: () => ({ data: sellable }),
}));
vi.mock("@/lib/query/hooks", () => ({
  useGlobalSearch: () => ({
    data: {
      results: [
        { type: "product", id: "5", label: "Sea Salt 500g", sublabel: "WH-SALT" },
        { type: "product", id: "6", label: "Palm Sugar 1kg", sublabel: "WH-SUGAR" },
      ],
    },
    isFetching: false,
  }),
}));
/** list price by product id */
let listPrices: Record<string, string | null> = {};
let units: Record<string, unknown> = {};
vi.mock("@/lib/api/browser", () => ({
  bffJson: async (path: string) => ({ data: { price: listPrices[path.split("/").pop()!] ?? null, ...units } }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { fireEvent } from "@testing-library/react";
import { salesOrderDetailSchema } from "@/lib/api/schemas/sales";
import { SalesOrderFormDrawer, type OrderSource } from "./sales-order-form";

const render = (ui: React.ReactElement) => rtlRender(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

beforeEach(() => {
  createMutate.mockReset();
  savedId.mockReset();
  listPrices = {};
  units = {};
  sellable = {};
  createState = { isPending: false, isError: false, error: undefined };
});

async function pickFrom(user: ReturnType<typeof userEvent.setup>, comboName: RegExp, option: RegExp) {
  await user.click(screen.getByRole("combobox", { name: comboName }));
  await user.keyboard("ab");
  const opt = await screen.findByRole("option", { name: option });
  await user.click(within(opt).getByRole("button"));
}

describe("SalesOrderFormDrawer — request characterization (R5.0)", () => {
  it("sends exactly { customer_id, items: [{ product_id, quantity, unit_price }] } once, as strings, with no key", async () => {
    const user = userEvent.setup();
    render(<SalesOrderFormDrawer open onOpenChange={() => {}} onSaved={() => {}} />);
    await pickFrom(user, /search customers/i, /Acme Foods/);
    await pickFrom(user, /search products for line 1/i, /Sea Salt 500g/);
    await user.type(screen.getByLabelText("Quantity"), "1.250");
    await user.type(screen.getByLabelText("Unit price"), "99.50");
    await user.click(screen.getByRole("button", { name: /create draft order/i }));
    await vi.waitFor(() => expect(createMutate).toHaveBeenCalledTimes(1));
    expect(createMutate.mock.calls[0][0]).toEqual({
      customer_id: 3,
      items: [{ product_id: 5, quantity: "1.250", unit_price: "99.50" }],
    });
  });

  it("adds the delivery fee to the total and sends it; one that is no amount stops the order", async () => {
    const user = userEvent.setup();
    render(<SalesOrderFormDrawer open onOpenChange={() => {}} onSaved={() => {}} />);
    await pickFrom(user, /search customers/i, /Acme Foods/);
    await pickFrom(user, /search products for line 1/i, /Sea Salt 500g/);
    await user.type(screen.getByLabelText("Quantity"), "2");
    await user.type(screen.getByLabelText("Unit price"), "10");
    const fee = screen.getByLabelText("Delivery fee for the customer");
    await user.type(fee, "0");
    await user.click(screen.getByRole("button", { name: /create draft order/i }));
    expect(await screen.findByText(/Enter a number above 0/)).toBeInTheDocument();
    await waitFor(() => expect(fee).toHaveFocus());
    expect(createMutate).not.toHaveBeenCalled();
    await user.clear(fee);
    await user.type(fee, "50.5");
    expect(within(screen.getByRole("region", { name: "Order summary" })).getByText("฿70.50")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /create draft order/i }));
    await vi.waitFor(() => expect(createMutate).toHaveBeenCalledTimes(1));
    expect(createMutate.mock.calls[0][0]).toMatchObject({ customer_id: 3, delivery_fee: "50.5" });
  });

  it("C1: a LINE order shipping elsewhere sends its channel and ship-to; the receiver is required", async () => {
    const user = userEvent.setup();
    render(<SalesOrderFormDrawer open onOpenChange={() => {}} onSaved={() => {}} />);
    await pickFrom(user, /search customers/i, /Acme Foods/);
    await pickFrom(user, /search products for line 1/i, /Sea Salt 500g/);
    await user.type(screen.getByLabelText("Quantity"), "2");
    await user.type(screen.getByLabelText("Unit price"), "10");
    await user.click(screen.getByRole("combobox", { name: "Sales channel" }));
    await user.click(screen.getByRole("option", { name: "LINE" }));
    await user.click(screen.getByRole("radio", { name: "Someone else or another address" }));
    // the receiver starts as the customer; emptied, the order is not sent
    const receiver = screen.getByLabelText(/^Receiver \*/);
    expect(receiver).toHaveValue("Acme Foods");
    await user.clear(receiver);
    await user.click(screen.getByRole("button", { name: /create draft order/i }));
    expect(await screen.findByText("Enter who receives the parcel")).toBeInTheDocument();
    expect(createMutate).not.toHaveBeenCalled();

    await user.type(receiver, "Khun Mae");
    await user.type(screen.getByLabelText("Receiver's phone"), "0899999999");
    await user.type(screen.getByLabelText("Delivery note"), "leave with the guard");
    await user.click(screen.getByRole("button", { name: /create draft order/i }));
    await vi.waitFor(() => expect(createMutate).toHaveBeenCalledTimes(1));
    expect(createMutate.mock.calls[0][0]).toEqual({
      customer_id: 3,
      items: [{ product_id: 5, quantity: "2", unit_price: "10" }],
      sales_channel: "LINE",
      ship_to: { name: "Khun Mae", phone: "0899999999", address_parts: null, note: "leave with the guard" },
    });
  });

  it("fills in the list price, which stays editable", async () => {
    listPrices = { 5: "65", 6: "42.5" };
    const user = userEvent.setup();
    render(<SalesOrderFormDrawer open onOpenChange={() => {}} onSaved={() => {}} />);
    await pickFrom(user, /search products for line 1/i, /Sea Salt 500g/);
    const price = screen.getByLabelText("Unit price");
    await waitFor(() => expect(price).toHaveValue("65.00"));

    // another product: the price we filled in follows it
    await user.click(screen.getByRole("button", { name: "Product" }));
    await pickFrom(user, /search products for line 1/i, /Palm Sugar 1kg/);
    await waitFor(() => expect(price).toHaveValue("42.50"));

    // a price the person typed is never replaced
    await user.clear(price);
    await user.type(price, "40");
    await user.click(screen.getByRole("button", { name: "Product" }));
    await pickFrom(user, /search products for line 1/i, /Sea Salt 500g/);
    await new Promise((r) => setTimeout(r, 50));
    expect(price).toHaveValue("40");
  });

  it("disables the submit while pending (no second request)", () => {
    createState = { isPending: true, isError: false, error: undefined };
    render(<SalesOrderFormDrawer open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.getByRole("button", { name: /creating/i })).toBeDisabled();
  });
});

/** Two cartons of 12 at 100, and 3 loose bottles at 10. */
const ORDER = salesOrderDetailSchema.parse({
  id: 7, so_number: "SO-000007", customer_id: 3, customer_name: "Acme Foods", status: "DRAFT", total_amount: 230,
  picked_at: null, picked_by_user_id: null, packed_at: null, packed_by_user_id: null, shipped_at: null, shipped_by_user_id: null, shipment_number: null,
  sales_channel: "LINE", customer_reference: "PO-9", promised_date: "2026-12-25", notes: "call first",
  ship_to: { name: "Khun Mae", phone: "0811111111", address: "1 Rama IV", address_parts: { line: "1 Rama IV" }, note: null, source: "order", matches_customer: false },
  items: [
    { id: 1, sales_order_id: 7, product_id: 5, quantity: 24, unit_price: 100, total_price: 200, unit_id: 2, unit_name: "carton", unit_factor: 12, base_unit_name: "bottle" },
    { id: 2, sales_order_id: 7, product_id: 5, quantity: 3, unit_price: 10, total_price: 30, unit_id: null, unit_name: "bottle", unit_factor: 1, base_unit_name: "bottle" },
  ],
});
const LINES = [
  { product_id: 5, quantity: "24", unit_price: "100.00", unit_id: 2, unit_factor: "12" },
  { product_id: 5, quantity: "3", unit_price: "10.00" },
];
const start = (mode: OrderSource["mode"], order = ORDER) => {
  units = { unit_name: "bottle", units: [{ unit_id: 2, unit_name: "carton", factor: "12.000", sale_price: "120.00", barcode: null }] };
  listPrices = { 5: "10.00" };
  return render(
    <SalesOrderFormDrawer open onOpenChange={() => {}} onSaved={() => {}} source={{ mode, order, productOf: () => ({ name: "Drinking water", sku: "WATER" }) }} />,
  );
};
const save = async (name: RegExp) => {
  await userEvent.setup().click(screen.getByRole("button", { name }));
  await vi.waitFor(() => expect(createMutate).toHaveBeenCalledTimes(1));
  return createMutate.mock.calls[0][0];
};

describe("SalesOrderFormDrawer — a draft written again, and an order made once more", () => {
  it("a draft comes back as it was and saves to the same order", async () => {
    start("edit");
    expect(savedId).toHaveBeenLastCalledWith(7);
    expect(screen.getByRole("heading", { name: "Edit SO-000007" })).toBeInTheDocument();
    expect(await save(/save order/i)).toEqual({
      customer_id: 3,
      items: LINES,
      sales_channel: "LINE",
      customer_reference: "PO-9",
      promised_date: "2026-12-25",
      notes: "call first",
      ship_to: { name: "Khun Mae", phone: "0811111111", address_parts: expect.objectContaining({ line: "1 Rama IV" }), note: null },
    });
  });

  it("a repeat is a new order: no PO number or promised date, and the customer's address of today", async () => {
    start("repeat", { ...ORDER, status: "SHIPPED", ship_to: { ...ORDER.ship_to, matches_customer: true } });
    expect(savedId).toHaveBeenLastCalledWith(null);
    expect(screen.getByText(/copied from SO-000007/i)).toBeInTheDocument();
    expect(await save(/create draft order/i)).toEqual({ customer_id: 3, items: LINES, sales_channel: "LINE", notes: "call first" });
  });

  it("another customer does not get the first one's address", async () => {
    start("repeat");
    expect(screen.getByRole("radio", { name: "Someone else or another address" })).toBeChecked();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Customer" }));
    await pickFrom(user, /search customers/i, /Baan Suan/);
    expect(screen.getByRole("radio", { name: "Someone else or another address" })).not.toBeChecked();
    expect(await save(/create draft order/i)).not.toHaveProperty("ship_to");
  });

  it("offers today's list price where the old order had another one", async () => {
    start("repeat");
    await userEvent.setup().click(await screen.findByRole("button", { name: "List price today is ฿120.00, use it" }));
    expect((await save(/create draft order/i)).items.map((i: { unit_price: string }) => i.unit_price)).toEqual(["120.00", "10.00"]);
  });

  it("shows what is left to sell, counting both lines of a product", async () => {
    sellable = { 5: "30" };
    start("edit");
    expect(await screen.findByText("30 bottle (2.5 carton) left to sell")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Quantity (carton)"), { target: { value: "3" } });
    expect(await screen.findAllByText(/short by 9 bottle/)).toHaveLength(2);
  });
});
