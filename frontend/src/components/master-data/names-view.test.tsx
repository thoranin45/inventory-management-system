import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";
import { LanguageProvider } from "@/lib/i18n/client";

vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role: "admin" } }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/units",
  useSearchParams: () => new URLSearchParams(""),
}));

const hooks = vi.hoisted(() => {
  const make = (name: string, product_count: number) => {
    const create = vi.fn();
    const remove = vi.fn();
    return {
      create,
      remove,
      useList: () => ({
        data: { items: [{ id: 3, name, product_count }], pagination: { page: 1, page_size: 20, total_items: 1, total_pages: 1 } },
        isLoading: false, isFetching: false, isError: false, error: undefined, refetch: vi.fn(),
      }),
      useCreate: () => ({ mutateAsync: create, isPending: false }),
      useUpdate: () => ({ mutateAsync: vi.fn(), isPending: false }),
      useDelete: () => ({ mutateAsync: remove, isPending: false }),
    };
  };
  return { unit: make("กล่อง", 12), brand: make("Acme", 0) };
});
vi.mock("@/lib/query/master-data", () => ({ unitHooks: hooks.unit, brandHooks: hooks.brand }));

import { NamesView } from "./names-view";

beforeEach(() => {
  for (const kind of [hooks.unit, hooks.brand]) {
    kind.create.mockReset().mockResolvedValue({});
    kind.remove.mockReset().mockResolvedValue({});
  }
});

describe("NamesView", () => {
  it("lists units with how many products use each, and adds one", async () => {
    render(<NamesView kind="unit" />);
    const row = screen.getByRole("row", { name: /กล่อง/ });
    expect(within(row).getByText("12")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "New unit" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create unit" }));
    expect(await within(dialog).findByText("Unit name is required")).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText(/unit name/i), " piece ");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create unit" }));
    await waitFor(() => expect(hooks.unit.create).toHaveBeenCalledWith({ name: "piece" }));
    expect(hooks.brand.create).not.toHaveBeenCalled();
  });

  it("says in Thai why a brand in use can't be deleted", async () => {
    hooks.brand.remove.mockRejectedValueOnce(new ApiError({ status: 409, message: "Products use this brand", requestId: "r-1" }));
    render(
      <LanguageProvider initialLocale="th">
        <NamesView kind="brand" />
      </LanguageProvider>,
    );
    expect(screen.getByRole("heading", { name: "ยี่ห้อ" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "จัดการ Acme" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "ลบ" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "ลบยี่ห้อ" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/^มีสินค้าใช้ยี่ห้อนี้อยู่ จึงลบไม่ได้/);
  });
});
