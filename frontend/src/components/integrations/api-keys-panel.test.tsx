import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const state = vi.hoisted(() => ({ create: vi.fn(), remove: vi.fn() }));
const KEY = { id: 4, name: "n8n", last_characters: "x9Qz", created_at: "2026-12-23T03:00:00Z", created_by: "owner", last_used_at: null };
vi.mock("@/lib/query/integrations", () => ({
  useApiKeys: () => ({ data: [KEY], isLoading: false, error: null, refetch: vi.fn() }),
  useCreateApiKey: () => ({ mutateAsync: state.create, isPending: false }),
  useDeleteApiKey: () => ({ mutateAsync: state.remove, isPending: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ApiKeysPanel } from "./api-keys-panel";

beforeEach(() => vi.clearAllMocks());

describe("ApiKeysPanel", () => {
  it("lists the keys by their last characters, with the address to send to", () => {
    render(<ApiKeysPanel />);
    expect(screen.getByRole("row", { name: /n8n.*ims_…x9Qz.*Never used/ })).toBeInTheDocument();
    expect(screen.getByLabelText("Address to send orders to (POST)")).toHaveValue("http://localhost:3000/api/public/chat-orders");
  });

  it("shows a new key once", async () => {
    const user = userEvent.setup();
    render(<ApiKeysPanel />);
    await user.click(screen.getByRole("button", { name: "Create a key" }));
    const name = screen.getByLabelText("Key name");
    await user.clear(name);
    const make = within(screen.getByRole("dialog")).getByRole("button", { name: "Create a key" });
    await user.click(make);
    expect(screen.getByRole("alert")).toHaveTextContent("Name the key first");
    expect(state.create).not.toHaveBeenCalled();

    await user.type(name, " LINE shop ");
    state.create.mockResolvedValue({ ...KEY, key: "ims_secret" });
    await user.click(make);
    expect(state.create).toHaveBeenCalledWith({ name: "LINE shop" });
    // the whole value of the header, ready to paste
    expect(await screen.findByLabelText("Value of the Authorization header")).toHaveValue("Bearer ims_secret");
    expect(screen.getByText(/The key is shown this once/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "I have copied it" }));
    await waitFor(() => expect(screen.queryByDisplayValue("Bearer ims_secret")).not.toBeInTheDocument());
  });

  it("deletes a key only after a second look", async () => {
    const user = userEvent.setup();
    render(<ApiKeysPanel />);
    await user.click(screen.getByRole("button", { name: "Delete key n8n" }));
    expect(state.remove).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    expect(state.remove).toHaveBeenCalledWith(4);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});
