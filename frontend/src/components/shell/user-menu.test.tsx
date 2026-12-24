import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const session = {
  user: { id: 1, username: "wc_admin", role: "ADMIN", is_active: true, must_change_password: false },
  logout: vi.fn(async () => {}),
};
vi.mock("@/components/session-provider", () => ({ useSession: () => session }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

import { UserMenu } from "./user-menu";

beforeAll(() => {
  // Radix positions the menu with ResizeObserver, which jsdom lacks.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(() => {
  session.user.role = "ADMIN";
  session.logout.mockClear();
});

async function openMenu() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Signed in as wc_admin/ }));
  return user;
}

describe("UserMenu (G2, closes UI-QA G11)", () => {
  it("keeps the 'Signed in as' name and opens a menu instead of signing out at once", async () => {
    render(<UserMenu />);
    expect(screen.getByRole("button", { name: "Signed in as wc_admin — account menu" })).toBeInTheDocument();
    await openMenu();
    expect(session.logout).not.toHaveBeenCalled();
    expect(screen.getByRole("menuitem", { name: "Change password" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Users" })).toHaveAttribute("href", "/users");
    expect(screen.getByRole("menuitem", { name: "Sign out" })).toBeInTheDocument();
    expect(screen.getByText("Admin")).toBeInTheDocument();
  });

  it("hides Users from warehouse staff", async () => {
    session.user.role = "WAREHOUSE";
    render(<UserMenu />);
    await openMenu();
    expect(screen.queryByRole("menuitem", { name: "Users" })).toBeNull();
    expect(screen.getByText("Warehouse")).toBeInTheDocument();
  });

  it("a cashier is called one, and has no Users page", async () => {
    session.user.role = "CASHIER";
    render(<UserMenu />);
    await openMenu();
    expect(screen.getByText("Cashier")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Users" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Change password" })).toBeInTheDocument();
  });

  it("Sign out signs out", async () => {
    render(<UserMenu />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(session.logout).toHaveBeenCalledTimes(1);
  });

  it("Change password opens the dialog", async () => {
    render(<UserMenu />);
    const user = await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Change password" }));
    expect(await screen.findByRole("dialog", { name: "Change password" })).toBeInTheDocument();
    expect(screen.getByLabelText("Current password")).toBeInTheDocument();
  });
});
