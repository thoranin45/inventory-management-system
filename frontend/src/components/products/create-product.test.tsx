import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";

const createMut = { mutate: vi.fn(), isPending: false };
vi.mock("@/lib/query/products", () => ({ useCreateProduct: () => createMut }));
vi.mock("@/lib/query/master-data", () => ({
  useAllCategories: () => ({ data: [{ id: 2, category_name: "Beverages" }], isLoading: false }),
  unitHooks: { useAll: () => ({ data: [{ id: 5, name: "box", product_count: 0 }], isLoading: false }) },
  brandHooks: { useAll: () => ({ data: [], isLoading: false }) },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));

import { CreateProductDrawer } from "./create-product";

function open() {
  render(<CreateProductDrawer open onOpenChange={() => {}} onCreated={() => {}} />);
}

beforeEach(() => {
  createMut.mutate.mockReset();
  createMut.isPending = false;
});

describe("CreateProductDrawer", () => {
  it("renders only the real ProductCreate fields (no shelf-life/thresholds)", () => {
    open();
    expect(screen.getByLabelText(/^SKU/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/product name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/barcode/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/unit price/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Search units")).toBeInTheDocument();
    expect(screen.getByLabelText("Search brands")).toBeInTheDocument();
    expect(screen.getByText(/No brands yet\. Add one under Settings > Brands/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/shelf.life/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/safety stock/i)).not.toBeInTheDocument();
    // UI pack 1: the API refuses any non-zero opening stock on create, so the
    // form no longer offers the field and points to Stock in / Excel import.
    expect(screen.queryByLabelText(/opening stock/i)).not.toBeInTheDocument();
    expect(screen.getByText(/opening stock is added later/i)).toBeInTheDocument();
  });

  it("offers exactly the three legal tracking choices as cards (expiry never without lots)", async () => {
    open();
    const group = screen.getByRole("group", { name: "Stock tracking" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("value"))).toEqual(["none", "batch", "expiry"]);
    // each card explains itself to screen readers too
    expect(within(group).getByRole("radio", { name: "Lots + expiry dates" })).toHaveAccessibleDescription(/FEFO/);
    // a new product starts with no lots
    expect(within(group).getByRole("radio", { name: "No lots" })).toBeChecked();
    await userEvent.click(within(group).getByRole("radio", { name: "Lots + expiry dates" }));
    expect(within(group).getByRole("radio", { name: "Lots + expiry dates" })).toBeChecked();
    expect(within(group).getByRole("radio", { name: "No lots" })).not.toBeChecked();
  });

  it.each([
    ["No lots", "Lots", { track_batch: false, track_expiry: false }],
    ["Lots", "No lots", { track_batch: true, track_expiry: false }],
    ["Lots + expiry dates", "Lots", { track_batch: true, track_expiry: true }],
  ])("the '%s' card submits its flags", async (choice, other, flags) => {
    open();
    await userEvent.type(screen.getByLabelText(/^SKU/i), "QA-TRACK");
    await userEvent.type(screen.getByLabelText(/product name/i), "QA Track");
    await userEvent.type(screen.getByLabelText(/unit price/i), "1.00");
    // pick another card first, so every case really changes the choice
    await userEvent.click(screen.getByRole("radio", { name: other }));
    await userEvent.click(screen.getByRole("radio", { name: choice }));
    await userEvent.click(screen.getByRole("button", { name: /create product/i }));
    await waitFor(() => expect(createMut.mutate).toHaveBeenCalled());
    expect(createMut.mutate.mock.calls[0][0]).toMatchObject(flags);
  });

  it("submits the parsed payload and drops empty optionals", async () => {
    open();
    await userEvent.type(screen.getByLabelText(/^SKU/i), "QA-P7-SKU");
    await userEvent.type(screen.getByLabelText(/product name/i), "QA Product");
    await userEvent.type(screen.getByLabelText(/unit price/i), "12.50");
    await userEvent.click(screen.getByRole("button", { name: /create product/i }));
    await waitFor(() => expect(createMut.mutate).toHaveBeenCalled());
    const payload = createMut.mutate.mock.calls[0][0];
    expect(payload).toMatchObject({ sku: "QA-P7-SKU", product_name: "QA Product", price: "12.50", track_batch: false, track_expiry: false });
    expect(payload).not.toHaveProperty("stock_qty");
    expect(payload.barcode).toBeUndefined();
  });

  it("sends the chosen unit", async () => {
    open();
    await userEvent.type(screen.getByLabelText(/^SKU/i), "QA-UNIT");
    await userEvent.type(screen.getByLabelText(/product name/i), "QA Unit");
    await userEvent.type(screen.getByLabelText(/unit price/i), "1.00");
    await userEvent.click(screen.getByLabelText("Search units"));
    await userEvent.click(within(await screen.findByRole("option", { name: /box/ })).getByRole("button"));
    await userEvent.click(screen.getByRole("button", { name: /create product/i }));
    await waitFor(() => expect(createMut.mutate).toHaveBeenCalled());
    expect(createMut.mutate.mock.calls[0][0]).toMatchObject({ base_unit_id: 5, brand_id: null });
  });

  it("blocks an invalid SKU with an inline message", async () => {
    open();
    await userEvent.type(screen.getByLabelText(/^SKU/i), "bad sku!");
    await userEvent.type(screen.getByLabelText(/product name/i), "X");
    await userEvent.type(screen.getByLabelText(/unit price/i), "1.00");
    await userEvent.click(screen.getByRole("button", { name: /create product/i }));
    expect(await screen.findByText(/letters, digits, dot, dash or underscore/i)).toBeInTheDocument();
    expect(createMut.mutate).not.toHaveBeenCalled();
  });

  it("shows the 409 duplicate-SKU copy with a Request ID", async () => {
    createMut.mutate.mockImplementation((_p, { onError }) =>
      onError(new ApiError({ status: 409, message: "SKU already exists", requestId: "req-dup-1" })),
    );
    open();
    await userEvent.type(screen.getByLabelText(/^SKU/i), "QA-DUP");
    await userEvent.type(screen.getByLabelText(/product name/i), "Dup");
    await userEvent.type(screen.getByLabelText(/unit price/i), "1.00");
    await userEvent.click(screen.getByRole("button", { name: /create product/i }));
    expect(await screen.findByText(/already used by another product/i)).toBeInTheDocument();
    expect(screen.getByText("req-dup-1")).toBeInTheDocument();
  });
});
