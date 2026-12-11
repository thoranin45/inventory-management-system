import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";
import { LanguageProvider } from "@/lib/i18n/client";

let role = "admin";
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role } }) }));

const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: replace }),
  usePathname: () => "/categories",
  useSearchParams: () => new URLSearchParams(""),
}));

const createMut = { mutateAsync: vi.fn().mockResolvedValue({ id: 10, category_name: "Snacks" }), isPending: false };
const updateMut = { mutateAsync: vi.fn().mockResolvedValue({ id: 3, category_name: "Renamed" }), isPending: false };
const deleteMut = { mutateAsync: vi.fn().mockResolvedValue({ id: 3, category_name: "Beverages" }), isPending: false };
const listResult = {
  data: {
    items: [
      { id: 3, category_name: "Beverages" },
      { id: 4, category_name: "Bakery" },
    ],
    pagination: { page: 1, page_size: 20, total_items: 2, total_pages: 1 },
  },
  isLoading: false,
  isFetching: false,
  isError: false,
  error: undefined,
  refetch: vi.fn(),
};

vi.mock("@/lib/query/master-data", () => ({
  useCategories: () => listResult,
  useCreateCategory: () => createMut,
  useUpdateCategory: () => updateMut,
  useDeleteCategory: () => deleteMut,
}));

import { CategoriesView } from "./categories-view";

beforeEach(() => {
  role = "admin";
  createMut.mutateAsync.mockClear().mockResolvedValue({ id: 10, category_name: "Snacks" });
  updateMut.mutateAsync.mockClear().mockResolvedValue({ id: 3, category_name: "Renamed" });
  deleteMut.mutateAsync.mockClear().mockResolvedValue({ id: 3, category_name: "Beverages" });
  listResult.refetch.mockClear();
});

describe("MasterDataScreen via CategoriesView", () => {
  it("lists rows and, for admins, a per-row ⋯ menu with Edit/Delete + a New button", async () => {
    render(<CategoriesView />);
    expect(screen.getByText("Beverages")).toBeInTheDocument();
    expect(screen.getByText("Bakery")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /new category/i })).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "Actions for Bakery" })[0]);
    expect(await screen.findByRole("menuitem", { name: "Edit" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeInTheDocument();
  });

  it("hides every mutation affordance from warehouse users", () => {
    role = "warehouse";
    render(<CategoriesView />);
    expect(screen.queryByRole("button", { name: /new category/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /actions for beverages/i })).not.toBeInTheDocument();
    expect(screen.getByText("Beverages")).toBeInTheDocument();
  });

  it("creates a category with the parsed payload", async () => {
    render(<CategoriesView />);
    await userEvent.click(screen.getByRole("button", { name: /new category/i }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText(/category name/i), "  Snacks  ");
    await userEvent.click(within(dialog).getByRole("button", { name: /create category/i }));
    await waitFor(() => expect(createMut.mutateAsync).toHaveBeenCalledWith({ category_name: "Snacks" }));
  });

  it("blocks submit on an empty name (client zod)", async () => {
    render(<CategoriesView />);
    await userEvent.click(screen.getByRole("button", { name: /new category/i }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: /create category/i }));
    expect(await within(dialog).findByText(/category name is required/i)).toBeInTheDocument();
    expect(createMut.mutateAsync).not.toHaveBeenCalled();
  });

  it("surfaces a 409 in-use conflict with its Request ID and keeps the dialog open", async () => {
    deleteMut.mutateAsync.mockRejectedValueOnce(
      new ApiError({ status: 409, message: "Cannot delete category with active products", requestId: "req-cat-409" }),
    );
    render(<CategoriesView />);
    await userEvent.click(screen.getAllByRole("button", { name: "Actions for Beverages" })[0]);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: /delete category/i }));
    expect(await within(dialog).findByText(/active products/i)).toBeInTheDocument();
    expect(within(dialog).getByText("req-cat-409")).toBeInTheDocument();
  });

  it("maps a 422 field error onto the form field", async () => {
    createMut.mutateAsync.mockRejectedValueOnce(
      new ApiError({
        status: 422,
        message: "Validation error",
        details: [{ field: "category_name", message: "too spicy" }],
      }),
    );
    render(<CategoriesView />);
    await userEvent.click(screen.getByRole("button", { name: /new category/i }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText(/category name/i), "Chilli");
    await userEvent.click(within(dialog).getByRole("button", { name: /create category/i }));
    expect(await within(dialog).findByText(/too spicy/i)).toBeInTheDocument();
  });

  it("renders in Thai, including validation and backend error copy", async () => {
    deleteMut.mutateAsync.mockRejectedValueOnce(
      new ApiError({ status: 409, message: "Cannot delete category with active products", requestId: "req-th-1" }),
    );
    render(
      <LanguageProvider initialLocale="th">
        <CategoriesView />
      </LanguageProvider>,
    );
    expect(screen.getByRole("heading", { name: "หมวดหมู่" })).toBeInTheDocument();
    expect(screen.getByText("2 หมวดหมู่ · ใช้กับข้อมูลสินค้า")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "เพิ่มหมวดหมู่" }));
    let dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "สร้างหมวดหมู่" }));
    expect(await within(dialog).findByText("ต้องระบุชื่อหมวดหมู่")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await userEvent.click(screen.getByRole("button", { name: "จัดการ Beverages" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "ลบ" }));
    dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "ลบหมวดหมู่" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/^หมวดหมู่นี้ยังมีสินค้าที่ใช้งานอยู่/);
    expect(within(dialog).getByText("req-th-1")).toBeInTheDocument();
  });
});
