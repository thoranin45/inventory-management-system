import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ role: "ADMIN", call: vi.fn() }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { id: 1, username: "boss", role: api.role } }) }));
vi.mock("@/lib/api/browser", () => ({
  bffJson: async (path: string, _schema: unknown, init: { method?: string; json?: unknown } = {}) => ({
    data: await api.call(`${init.method ?? "GET"} ${path.replace("/api/bff/", "")}`, init.json),
  }),
}));
const toast = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { DiscountLimitView } from "./discount-limit-view";

function open() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DiscountLimitView />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

beforeEach(() => {
  vi.clearAllMocks();
  api.role = "ADMIN";
  api.call.mockImplementation(async (what: string) => ({ cashier_discount_percent: what.startsWith("GET") ? "5.00" : "7.50" }));
});

describe("DiscountLimitView", () => {
  it("changes how much a cashier takes off alone, at most everything", async () => {
    const user = open();
    const field = await screen.findByLabelText("Percent of the bill");
    expect(field).toHaveValue("5");
    await user.clear(field);
    await user.type(field, "101");
    expect(screen.getByRole("button", { name: "Save the limit" })).toBeDisabled();
    await user.clear(field);
    await user.type(field, "7.50{Enter}");
    await waitFor(() => expect(api.call).toHaveBeenCalledWith("PUT counter-sales/settings", { cashier_discount_percent: "7.50" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Cashiers can now take off 7.5% by themselves"));
    expect(field).toHaveValue("7.5");
  });

  it("is for admins, and asks nothing for others", () => {
    api.role = "WAREHOUSE";
    open();
    expect(screen.getByText("Only an admin can change the settings.")).toBeInTheDocument();
    expect(api.call).not.toHaveBeenCalled();
  });
});
