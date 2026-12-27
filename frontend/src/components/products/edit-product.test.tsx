import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { productDetailResponse } from "@/test/fixtures";

const updateMut = { mutate: vi.fn(), isPending: false };
let detail: typeof productDetailResponse.data & { base_unit_id?: number; unit_name?: string } = { ...productDetailResponse.data };

vi.mock("@/lib/query/products", () => ({
  useProduct: () => ({ data: detail, isLoading: false, isError: false, error: undefined, refetch: vi.fn() }),
  useUpdateProduct: () => updateMut,
}));
vi.mock("@/lib/query/master-data", () => ({
  useAllCategories: () => ({ data: [{ id: 2, category_name: "Beverages" }], isLoading: false }),
  unitHooks: { useAll: () => ({ data: [{ id: 5, name: "box", product_count: 0 }], isLoading: false }) },
  brandHooks: { useAll: () => ({ data: [], isLoading: false }) },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));

import { EditProductDrawer } from "./edit-product";

beforeEach(() => {
  updateMut.mutate.mockReset();
  detail = { ...productDetailResponse.data, stock_qty: "0", track_batch: false, track_expiry: false };
});

describe("EditProductDrawer", () => {
  it("prefills the form from the real product detail response", () => {
    render(<EditProductDrawer productId={6} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect((screen.getByLabelText(/^SKU/i) as HTMLInputElement).value).toBe("WH-TEA-200G");
    expect((screen.getByLabelText(/product name/i) as HTMLInputElement).value).toBe("Green Tea 200g");
    expect((screen.getByLabelText(/unit price/i) as HTMLInputElement).value).toBe("78.00");
  });

  it("sends only the fields that changed", async () => {
    render(<EditProductDrawer productId={6} open onOpenChange={() => {}} onSaved={() => {}} />);
    const name = screen.getByLabelText(/product name/i);
    await userEvent.clear(name);
    await userEvent.type(name, "Green Tea 250g");
    await userEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(updateMut.mutate).toHaveBeenCalled());
    expect(updateMut.mutate.mock.calls[0][0]).toEqual({ id: 6, patch: { product_name: "Green Tea 250g" } });
  });

  it("puts the product on the customers' order page", async () => {
    render(<EditProductDrawer productId={6} open onOpenChange={() => {}} onSaved={() => {}} />);
    const sell = screen.getByRole("switch", { name: /sell on the order page/i });
    expect(sell).toHaveAttribute("aria-checked", "false");
    await userEvent.click(sell);
    await userEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(updateMut.mutate).toHaveBeenCalled());
    expect(updateMut.mutate.mock.calls[0][0]).toEqual({ id: 6, patch: { sell_in_line: true } });
  });

  it("keeps a unit that is past the loaded list, and can clear it", async () => {
    detail = { ...detail, base_unit_id: 900, unit_name: "sack" };
    render(<EditProductDrawer productId={6} open onOpenChange={() => {}} onSaved={() => {}} />);
    await userEvent.click(screen.getByText("sack"));
    await userEvent.click(within(await screen.findByRole("option", { name: "None" })).getByRole("button"));
    await userEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(updateMut.mutate).toHaveBeenCalled());
    expect(updateMut.mutate.mock.calls[0][0]).toEqual({ id: 6, patch: { base_unit_id: null } });
  });

  it("locks batch tracking when the product already has stock history", () => {
    detail = { ...productDetailResponse.data, stock_qty: "480.000" };
    render(<EditProductDrawer productId={6} open onOpenChange={() => {}} onSaved={() => {}} />);
    const group = screen.getByRole("group", { name: "Stock tracking" });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(3);
    for (const radio of radios) expect(radio).toBeDisabled();
    expect(screen.getByText(/locked because this product already has stock/i)).toBeInTheDocument();
  });
});
