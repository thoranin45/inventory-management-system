import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";

const me = { id: 1, username: "owner", role: "ADMIN", is_active: true, must_change_password: false, can_see_pay: false };
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me, logout: vi.fn() }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

const rows = [
  { id: 1, username: "owner", role: "ADMIN", is_active: true, must_change_password: false, password_changed_at: null },
  {
    id: 2,
    username: "somchai",
    role: "WAREHOUSE",
    is_active: true,
    must_change_password: false,
    password_changed_at: "2026-12-09T14:41:43Z",
  },
  { id: 3, username: "malee", role: "WAREHOUSE", is_active: false, must_change_password: true, password_changed_at: null },
];
const query = { data: rows, isLoading: false, error: null, refetch: vi.fn() };
const createMut = { mutateAsync: vi.fn(), isPending: false };
const updateMut = { mutateAsync: vi.fn(), isPending: false };
const resetMut = { mutateAsync: vi.fn(), isPending: false };
vi.mock("@/lib/query/users", () => ({
  useUsers: () => query,
  useCreateUser: () => createMut,
  useUpdateUser: () => updateMut,
  useResetPassword: () => resetMut,
}));

import { UsersView } from "./users-view";

beforeAll(() => {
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
  me.role = "ADMIN";
  me.can_see_pay = false;
  createMut.mutateAsync.mockReset().mockResolvedValue({ ...rows[1], id: 9, username: "new.person" });
  updateMut.mutateAsync.mockReset().mockResolvedValue(rows[1]);
  resetMut.mutateAsync.mockReset().mockResolvedValue(rows[1]);
});

function rowOf(name: string) {
  return screen.getByText(name, { selector: "span.mono" }).closest("tr") as HTMLElement;
}

describe("UsersView (G2)", () => {
  it("lists every account with role, status (icon and text) and password state", () => {
    render(<UsersView />);
    const owner = rowOf("owner");
    expect(within(owner).getByText("You")).toBeInTheDocument();
    expect(within(owner).getByRole("button", { name: "Change password" })).toBeInTheDocument();
    expect(within(owner).queryByRole("button", { name: /Actions for/ })).toBeNull();

    const somchai = rowOf("somchai");
    expect(within(somchai).getByText("Warehouse")).toBeInTheDocument();
    expect(within(somchai).getByText("Active")).toBeInTheDocument();
    expect(within(somchai).getByText("Set 2026-12-09 21:41")).toBeInTheDocument();

    const malee = rowOf("malee");
    expect(within(malee).getByText("Turned off")).toBeInTheDocument();
    expect(within(malee).getByText("Must choose a new one at next sign-in")).toBeInTheDocument();
    expect(within(malee).getByText("Turned off").querySelector("svg")).not.toBeNull();
  });

  it("adds a user with a lowercase name and a temporary password", async () => {
    const user = userEvent.setup();
    render(<UsersView />);
    await user.click(screen.getByRole("button", { name: "Add user" }));
    const dialog = await screen.findByRole("dialog", { name: "Add user" });
    await user.type(within(dialog).getByLabelText("Username"), "  New.Person ");
    await user.click(within(dialog).getByLabelText("Admin"));
    const password = within(dialog).getByLabelText("Temporary password");
    expect((password as HTMLInputElement).value).toMatch(/^.{12}$/);
    await user.clear(password);
    await user.type(password, "temp-pass-2026");
    await user.click(within(dialog).getByRole("button", { name: "Add user" }));

    await waitFor(() =>
      expect(createMut.mutateAsync).toHaveBeenCalledWith({
        username: "new.person",
        role: "ADMIN",
        password: "temp-pass-2026",
        must_change_password: true,
      }),
    );
  });

  it("shows a taken username under the field", async () => {
    createMut.mutateAsync.mockRejectedValue(new ApiError({ status: 409, message: "Username already exists" }));
    const user = userEvent.setup();
    render(<UsersView />);
    await user.click(screen.getByRole("button", { name: "Add user" }));
    const dialog = await screen.findByRole("dialog", { name: "Add user" });
    await user.type(within(dialog).getByLabelText("Username"), "somchai");
    await user.click(within(dialog).getByRole("button", { name: "Add user" }));
    expect(await within(dialog).findByText("That username is already taken")).toBeInTheDocument();
  });

  it("turns an account off after confirming", async () => {
    const user = userEvent.setup();
    render(<UsersView />);
    await user.click(within(rowOf("somchai")).getByRole("button", { name: "Actions for somchai" }));
    await user.click(await screen.findByRole("menuitem", { name: "Turn off account" }));
    const dialog = await screen.findByRole("dialog", { name: "Turn off somchai?" });
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(updateMut.mutateAsync).toHaveBeenCalledWith({ id: 2, changes: { is_active: false } }));
  });

  it("makes somebody a cashier after saying what a cashier can do", async () => {
    const user = userEvent.setup();
    render(<UsersView />);
    await user.click(within(rowOf("somchai")).getByRole("button", { name: "Actions for somchai" }));
    expect((await screen.findAllByRole("menuitem")).map((i) => i.textContent)).toEqual(["Make admin", "Make cashier", "Turn off account", "Reset password"]);
    await user.click(screen.getByRole("menuitem", { name: "Make cashier" }));
    const dialog = await screen.findByRole("dialog", { name: "Make somchai a cashier?" });
    expect(dialog).toHaveTextContent("only sells at the counter");
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(updateMut.mutateAsync).toHaveBeenCalledWith({ id: 2, changes: { role: "CASHIER" } }));
  });

  it("offers Make admin, Turn account back on and Reset password for the right rows", async () => {
    const user = userEvent.setup();
    render(<UsersView />);
    await user.click(within(rowOf("malee")).getByRole("button", { name: "Actions for malee" }));
    expect(await screen.findByRole("menuitem", { name: "Make admin" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Turn account back on" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Reset password" }));

    const dialog = await screen.findByRole("dialog", { name: "Reset password for malee" });
    const password = within(dialog).getByLabelText("Temporary password");
    await user.clear(password);
    await user.type(password, "another-temp-1");
    await user.click(within(dialog).getByRole("button", { name: "Reset password" }));
    await waitFor(() =>
      expect(resetMut.mutateAsync).toHaveBeenCalledWith({ id: 3, new_password: "another-temp-1", must_change_password: true }),
    );
  });

  it("warehouse staff see an admins-only notice", () => {
    me.role = "WAREHOUSE";
    render(<UsersView />);
    expect(screen.getByText("Admins only")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add user" })).toBeNull();
  });

  it("someone who sees pay can let another admin see it; nobody else is offered that", async () => {
    const user = userEvent.setup();
    const other = { id: 4, username: "nok", role: "ADMIN", is_active: true, must_change_password: false, password_changed_at: null, can_see_pay: false };
    query.data = [...rows, other];
    const actions = async (name: string) => {
      await user.click(within(rowOf(name)).getByRole("button", { name: /Actions for/ }));
      return screen.findByRole("menu");
    };
    try {
      const { unmount } = render(<UsersView />);
      expect(within(await actions("nok")).queryByText("Allow to see pay")).toBeNull();
      unmount();

      me.can_see_pay = true;
      render(<UsersView />);
      expect(within(await actions("somchai")).queryByText("Allow to see pay")).toBeNull(); // not an admin
      await user.keyboard("{Escape}");
      await user.click(within(await actions("nok")).getByText("Allow to see pay"));
      const dialog = await screen.findByRole("dialog", { name: "Let nok see pay?" });
      await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
      await waitFor(() => expect(updateMut.mutateAsync).toHaveBeenCalledWith({ id: 4, changes: { can_see_pay: true } }));
    } finally {
      query.data = rows;
    }
  });
});
