import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";
import { LanguageProvider } from "@/lib/i18n/client";

const state = vi.hoisted(() => ({ role: "admin", saveWarehouse: vi.fn(), saveLocation: vi.fn(), locationOf: vi.fn() }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role: state.role } }) }));
vi.mock("@/lib/query/warehouses", () => ({
  useWarehouses: () => ({ data: WAREHOUSES, isLoading: false, isFetching: false, isError: false, error: undefined, refetch: vi.fn() }),
  useSaveWarehouse: () => ({ mutateAsync: state.saveWarehouse }),
  useSaveLocation: (id: number) => {
    state.locationOf(id);
    return { mutateAsync: state.saveLocation };
  },
}));

import { WarehousesView } from "./warehouses-view";

const place = (id: number, location_code: string, extra = {}) => ({
  id, location_code, location_name: null, location_type: null, is_active: true, is_default: false, product_count: 0, ...extra,
});
const MAIN = {
  id: 1, warehouse_code: "MAIN", warehouse_name: "Main warehouse", warehouse_type: "MAIN", address: null, is_active: true, is_default: true,
  locations: [place(11, "DEFAULT", { is_default: true, product_count: 7 })],
};
const SHOP = {
  id: 2, warehouse_code: "SHOP", warehouse_name: "Shop", warehouse_type: null, address: "Bang Na", is_active: true, is_default: false,
  locations: [place(21, "A-01", { location_name: "Front shelf" }), place(22, "B-01", { is_active: false })],
};
const WAREHOUSES = [MAIN, SHOP];

const conflict = (message: string) => new ApiError({ status: 409, kind: "conflict", message, requestId: "r-1" });
const openRow = async (name: RegExp) => {
  await userEvent.click(screen.getByRole("row", { name }));
  return screen.findByRole("dialog");
};

beforeEach(() => {
  state.role = "admin";
  state.saveWarehouse.mockReset().mockImplementation(async ({ input }) => ({ ...SHOP, id: 3, ...input, locations: [place(31, "DEFAULT")] }));
  state.saveLocation.mockReset().mockResolvedValue(SHOP);
});

describe("WarehousesView", () => {
  it("adds a warehouse and then shows its locations", async () => {
    render(<WarehousesView />);
    await userEvent.click(screen.getByRole("button", { name: "New warehouse" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "New warehouse" }));
    expect(within(dialog).getByText("Warehouse code is required")).toBeInTheDocument();
    expect(state.saveWarehouse).not.toHaveBeenCalled();

    await userEvent.type(within(dialog).getByLabelText(/warehouse code/i), "shop2");
    await userEvent.type(within(dialog).getByLabelText(/warehouse name/i), " Second shop ");
    await userEvent.click(within(dialog).getByRole("button", { name: "New warehouse" }));
    await waitFor(() =>
      expect(state.saveWarehouse).toHaveBeenCalledWith({
        id: undefined, input: { warehouse_code: "SHOP2", warehouse_name: "Second shop", address: null, is_active: true },
      }),
    );
    expect(await within(await screen.findByRole("dialog", { name: "Warehouse Second shop" })).findByText("DEFAULT")).toBeInTheDocument();
  });

  it("changes a location of the opened warehouse", async () => {
    render(<WarehousesView />);
    const dialog = await openRow(/Shop/);
    expect(within(dialog).getByText("Front shelf · Empty")).toBeInTheDocument();
    expect(within(dialog).getByText("Inactive")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Edit location B-01" }));
    const [, locationSwitch] = within(dialog).getAllByRole("switch");
    await userEvent.click(locationSwitch);
    await userEvent.click(within(dialog).getAllByRole("button", { name: "Save changes" })[1]);
    await waitFor(() =>
      expect(state.saveLocation).toHaveBeenCalledWith({ id: 22, input: { location_code: "B-01", location_name: null, is_active: true } }),
    );
    expect(state.locationOf).toHaveBeenLastCalledWith(2);
    expect(within(dialog).getAllByRole("switch")).toHaveLength(1); // the form closed
  });

  it("says in Thai why a warehouse with stock can't be switched off", async () => {
    state.saveWarehouse.mockRejectedValue(conflict("There is still stock here. Transfer it first"));
    render(
      <LanguageProvider initialLocale="th">
        <WarehousesView />
      </LanguageProvider>,
    );
    const dialog = await openRow(/Shop/);
    await userEvent.click(within(dialog).getByRole("switch"));
    await userEvent.click(within(dialog).getByRole("button", { name: "บันทึกการเปลี่ยนแปลง" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("ยังมีสินค้าอยู่ที่นี่");
  });

  it("keeps the code of the main warehouse and offers no switch", async () => {
    render(<WarehousesView />);
    const dialog = await openRow(/MAIN/);
    expect(within(dialog).getByLabelText(/warehouse code/i)).toBeDisabled();
    expect(within(dialog).queryByRole("switch")).not.toBeInTheDocument();
    expect(within(dialog).getByText("Main location · 7 products in stock")).toBeInTheDocument();
  });

  it("lets a warehouse worker look, not change", async () => {
    state.role = "warehouse";
    render(<WarehousesView />);
    expect(screen.queryByRole("button", { name: "New warehouse" })).not.toBeInTheDocument();
    const dialog = await openRow(/Shop/);
    expect(within(dialog).getByText("A-01")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /edit|add|save/i })).not.toBeInTheDocument();
  });
});
