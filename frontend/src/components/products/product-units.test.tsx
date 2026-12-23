import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";

const save = { mutate: vi.fn(), isPending: false, isError: false, error: null as unknown };
vi.mock("@/lib/query/products", () => ({ useSaveProductUnits: () => save }));
vi.mock("@/lib/query/master-data", () => ({
  unitHooks: { useAll: () => ({ data: [{ id: 1, name: "bottle" }, { id: 3, name: "pack" }, { id: 4, name: "carton" }] }) },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ProductUnits } from "./product-units";

const CARTON = { unit_id: 4, unit_name: "carton", factor: "12.000", sale_price: "100.00", barcode: "8850001" };
const WATER = { id: 7, base_unit_id: 1, unit_name: "bottle", price: "10.00", units: [CARTON] };

beforeEach(() => {
  save.mutate.mockReset();
  Object.assign(save, { isError: false, error: null });
});

describe("ProductUnits", () => {
  it("says what one carton holds, its price and its bar code", () => {
    render(<ProductUnits product={WATER} canEdit={false} />);
    expect(screen.getByText("1 carton = 12 bottle")).toBeInTheDocument();
    expect(screen.getByText("8850001")).toBeInTheDocument();
    expect(screen.getByText("฿100.00")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("needs the unit the stock is counted in first", () => {
    render(<ProductUnits product={{ ...WATER, base_unit_id: null, unit_name: null, units: [] }} canEdit />);
    expect(screen.getByText(/choose the unit this product is counted in first/i)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("adds a pack to the list and saves the list as a whole", async () => {
    const user = userEvent.setup();
    render(<ProductUnits product={WATER} canEdit />);
    await user.click(screen.getByRole("button", { name: "Edit packs and cartons" }));
    await user.click(screen.getByRole("button", { name: "Add a pack or carton" }));
    await user.click(screen.getAllByRole("combobox", { name: "Unit" })[1]);
    // the base unit is not offered, and a unit is used once
    expect(screen.queryByRole("option", { name: "bottle" })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: "carton" })).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("option", { name: "pack" }));
    await user.type(screen.getAllByLabelText(/holds how many bottle/i)[1], "6");
    expect(screen.getByText("Empty = 60.00")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /save changes/i }));
    await vi.waitFor(() => expect(save.mutate).toHaveBeenCalledTimes(1));
    expect(save.mutate.mock.calls[0][0]).toEqual({
      id: 7,
      units: [
        { unit_id: 4, factor: "12", sale_price: "100.00", barcode: "8850001" },
        { unit_id: 3, factor: "6", sale_price: "", barcode: "" },
      ],
    });
  });

  it("refuses an empty row, and shows why the server refused", async () => {
    const user = userEvent.setup();
    Object.assign(save, { isError: true, error: new ApiError({ status: 409, message: "Barcode already exists", requestId: "req-1" }) });
    render(<ProductUnits product={{ ...WATER, units: [] }} canEdit />);
    await user.click(screen.getByRole("button", { name: "Add a pack or carton" }));
    await user.click(screen.getByRole("button", { name: /save changes/i }));
    expect(await screen.findByText("Enter how many it holds (not 1)")).toBeInTheDocument();
    expect(save.mutate).not.toHaveBeenCalled();
    expect(screen.getByText(/req-1/)).toBeInTheDocument();
  });
});
