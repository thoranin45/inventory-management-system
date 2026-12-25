import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { BankAccount } from "@/lib/api/schemas/bank";

const me = vi.hoisted(() => ({ id: 1, username: "owner", role: "ADMIN" }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me }) }));
const state = vi.hoisted(() => ({ accounts: [] as unknown[], save: vi.fn() }));
vi.mock("@/lib/query/bank", () => ({
  useBankAccounts: (enabled: boolean) => ({ data: enabled ? state.accounts : undefined, isLoading: false, error: null, refetch: vi.fn() }),
  useSaveBankAccount: () => ({ mutateAsync: state.save, isPending: false }),
}));
vi.mock("@/lib/query/gl", () => ({ useGlAccounts: () => ({ data: [] }) }));

import { BankAccountsView } from "./accounts-view";

const ACCOUNT: BankAccount = {
  id: 1, name: "KBank", number_tail: "1234", gl_account_id: 1103, gl_account_code: "1103", gl_account_name_th: "Bank", gl_account_name_en: "Bank",
  is_active: true, has_layout: true, open_count: 4, transaction_count: 14, last_day: "2026-12-20",
};

beforeEach(() => {
  me.role = "ADMIN";
  state.accounts = [ACCOUNT, { ...ACCOUNT, id: 2, name: "SCB", number_tail: null, gl_account_id: null, gl_account_code: null, is_active: false }];
  state.save.mockReset().mockImplementation(async ({ values }: { values: { name: string } }) => ({ ...ACCOUNT, name: values.name }));
});

describe("BankAccountsView", () => {
  it("lists the accounts, says where each one posts and which is off", () => {
    render(<BankAccountsView />);
    const [first, second] = screen.getAllByRole("listitem");
    expect(first).toHaveTextContent("KBank…1234Posts to 1103");
    expect(within(first).queryByText("Off")).toBeNull();
    expect(within(second).getByText("Off")).toBeInTheDocument();
  });

  it("changes one account, keeping its place in the chart of accounts", async () => {
    const user = userEvent.setup();
    render(<BankAccountsView />);
    await user.click(screen.getByRole("button", { name: "Edit KBank" }));
    const box = within(await screen.findByRole("dialog", { name: "Edit bank account" }));
    await user.clear(box.getByLabelText("Name"));
    await user.type(box.getByLabelText("Name"), "KBank current");
    await user.click(box.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(state.save).toHaveBeenCalledWith({ id: 1, values: { name: "KBank current", number_tail: "1234", gl_account_id: 1103, is_active: true } }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("starts an empty form for a new account, also right after another one was open", async () => {
    const user = userEvent.setup();
    render(<BankAccountsView />);
    await user.click(screen.getByRole("button", { name: "Edit KBank" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Add bank account" }));
    expect(within(await screen.findByRole("dialog", { name: "Add bank account" })).getByLabelText("Name")).toHaveValue("");
  });

  it("is for admins", () => {
    me.role = "WAREHOUSE";
    render(<BankAccountsView />);
    expect(screen.getByText("Only an admin can change the settings.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
