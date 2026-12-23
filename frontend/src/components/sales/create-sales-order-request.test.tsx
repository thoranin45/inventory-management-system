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
let createState = { isPending: false, isError: false, error: undefined as unknown };
vi.mock("@/lib/query/sales", () => ({
  useCreateSalesOrder: () => ({ mutate: createMutate, ...createState }),
  useCustomerSearch: () => ({ data: [{ id: 3, customer_name: "Acme Foods", phone: null, email: null }], isFetching: false }),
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
vi.mock("@/lib/api/browser", () => ({
  bffJson: async (path: string) => ({ data: { price: listPrices[path.split("/").pop()!] ?? null } }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { CreateSalesOrderDrawer } from "./create-sales-order";

const render = (ui: React.ReactElement) => rtlRender(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

beforeEach(() => {
  createMutate.mockReset();
  listPrices = {};
  createState = { isPending: false, isError: false, error: undefined };
});

async function pickFrom(user: ReturnType<typeof userEvent.setup>, comboName: RegExp, option: RegExp) {
  await user.click(screen.getByRole("combobox", { name: comboName }));
  await user.keyboard("ab");
  const opt = await screen.findByRole("option", { name: option });
  await user.click(within(opt).getByRole("button"));
}

describe("CreateSalesOrderDrawer — request characterization (R5.0)", () => {
  it("sends exactly { customer_id, items: [{ product_id, quantity, unit_price }] } once, as strings, with no key", async () => {
    const user = userEvent.setup();
    render(<CreateSalesOrderDrawer open onOpenChange={() => {}} onCreated={() => {}} />);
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

  it("C1: a LINE order shipping elsewhere sends its channel and ship-to; the receiver is required", async () => {
    const user = userEvent.setup();
    render(<CreateSalesOrderDrawer open onOpenChange={() => {}} onCreated={() => {}} />);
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
    render(<CreateSalesOrderDrawer open onOpenChange={() => {}} onCreated={() => {}} />);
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
    render(<CreateSalesOrderDrawer open onOpenChange={() => {}} onCreated={() => {}} />);
    expect(screen.getByRole("button", { name: /creating/i })).toBeDisabled();
  });
});
