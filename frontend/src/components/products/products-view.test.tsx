import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { productListResponse } from "@/test/fixtures";

let role = "admin";
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role } }) }));

const replace = vi.fn();
let search = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: replace }),
  usePathname: () => "/products",
  useSearchParams: () => new URLSearchParams(search),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

const useProducts = vi.fn();
vi.mock("@/lib/query/hooks", () => ({ useProducts: (...a: unknown[]) => useProducts(...a) }));
vi.mock("@/lib/query/master-data", () => ({
  useAllCategories: () => ({ data: [{ id: 9, category_name: "Loose Leaf" }] }),
}));
vi.mock("./product-detail", () => ({ ProductDetailDrawer: () => null }));
vi.mock("./create-product", () => ({ CreateProductDrawer: () => <div data-testid="create-drawer" /> }));

import { ProductsView } from "./products-view";

beforeEach(() => {
  role = "admin";
  search = "";
  replace.mockReset();
  useProducts.mockReset().mockReturnValue({
    data: productListResponse.data,
    isLoading: false,
    isFetching: false,
    isError: false,
    error: undefined,
    refetch: vi.fn(),
  });
  window.history.replaceState(null, "", "/products");
});

describe("ProductsView (Phase 7 management)", () => {
  it("renders the UI pack 3 column set: one stock-status column instead of five quantity columns", () => {
    render(<ProductsView />);
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers).toEqual(["Product", "Category", "Op. available", "Owned", "Stock status", "Price"]);
  });

  it("names only what needs attention, with its quantity, and shows SKU and tracking under the name", () => {
    const base = productListResponse.data.items[0];
    useProducts.mockReturnValue({
      data: {
        ...productListResponse.data,
        items: [
          { ...base, id: 1, product_name: "Busy", expired_quantity: "140.000", near_expiry_quantity: "760.000", reserved_quantity: "5.000", transit_quantity: "2.000" },
          { ...base, id: 2, product_name: "Calm", sku: "CALM-1", track_batch: false, track_expiry: false, expired_quantity: "0", near_expiry_quantity: "0", reserved_quantity: "0.000", transit_quantity: "0", minimum_stock: "0", safety_stock: "0" },
          { ...base, id: 3, product_name: "Off", is_active: false, expired_quantity: "0", near_expiry_quantity: "0", reserved_quantity: "0", transit_quantity: "0" },
        ],
      },
      isLoading: false,
      isFetching: false,
      isError: false,
      refetch: vi.fn(),
    });
    render(<ProductsView />);
    const row = (name: string) => screen.getByText(name).closest("tr")!;
    const status = (name: string) => within(row(name)).getAllByText(/./, { selector: "[data-tone]" }).map((b) => [b.getAttribute("data-tone"), b.textContent]);
    expect(status("Busy")).toEqual([
      ["danger", "Expired 140.000"],
      ["warning", "Near expiry 760.000"],
      ["neutral", "Reserved 5.000"],
      ["info", "In transit 2.000"],
    ]);
    expect(status("Calm")).toEqual([["success", "Healthy"]]);
    expect(within(row("Calm")).getByText("CALM-1")).toHaveClass("mono");
    expect(row("Calm")).toHaveTextContent("CALM-1 · non-batch");
    // a turned-off product says so beside its name
    expect(within(row("Off")).getByText("Inactive")).toBeInTheDocument();
  });

  it("maps the 'Inactive' tab to a backend status=inactive query", () => {
    search = "filter=inactive";
    render(<ProductsView />);
    const q = useProducts.mock.calls.at(-1)?.[0];
    expect(q.status).toBe("inactive");
  });

  it("routes the Inactive tab through the URL", async () => {
    render(<ProductsView />);
    await userEvent.click(screen.getByRole("tab", { name: /^inactive$/i }));
    expect(String(replace.mock.calls.at(-1)?.[0])).toMatch(/filter=inactive/);
  });

  it("shows 'New product' only for admins", () => {
    const { unmount } = render(<ProductsView />);
    expect(screen.getByRole("button", { name: /new product/i })).toBeInTheDocument();
    unmount();
    role = "warehouse";
    render(<ProductsView />);
    expect(screen.queryByRole("button", { name: /new product/i })).not.toBeInTheDocument();
  });

  it("resolves category names from the real categories list", () => {
    useProducts.mockReturnValue({
      data: {
        ...productListResponse.data,
        items: [{ ...productListResponse.data.items[0], category_id: 9 }],
      },
      isLoading: false,
      isFetching: false,
      isError: false,
      refetch: vi.fn(),
    });
    render(<ProductsView />);
    expect(screen.getAllByText("Loose Leaf").length).toBeGreaterThan(0);
  });
});
