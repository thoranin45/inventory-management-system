import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ role: "ADMIN", call: vi.fn(), filter: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/counter-shifts",
  useSearchParams: () => new URLSearchParams(api.filter),
}));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { id: 1, username: "boss", role: api.role } }) }));
vi.mock("@/lib/api/browser", () => ({
  bffJson: async (path: string, _schema: unknown, init: { method?: string; query?: Record<string, string>; json?: unknown } = {}) => ({
    data: await api.call(`${init.method ?? "GET"} ${path.replace("/api/bff/", "")}`, init.json ?? init.query),
  }),
}));

import { ShiftsView } from "./shifts-view";

const SHIFT = {
  id: 4, username: "till", opened_at: "2026-12-24T01:00:00+00:00", opening_cash: "500.00", closed_at: "2026-12-24T11:00:00+00:00", closed_by: "till",
  counted_cash: "1700.00", expected_cash: "1810.00", difference: "-110.00", note: null, cash_sales: "1500.00", transfer_sales: "65.00", discounts: "0.00",
  cash_sales_count: 9, transfer_sales_count: 1, voided_count: 0, cash_refunds: "150.00", transfer_refunds: "0.00", refund_count: 1, cash_in: "0.00", cash_out: "40.00",
};
const OPEN = { ...SHIFT, id: 5, username: "other", closed_at: null, closed_by: null, counted_cash: null, difference: null };
const MORE = {
  cash_moves: [{ id: 1, amount: "-40.00", reason: "ice", created_at: "2026-12-24T03:00:00+00:00" }],
  refunds: [{ id: 1, number: "ADJ-2", receipt_number: "RC-110", amount: "150.00", method: "CASH", approved_by: "boss", refunded_at: "2026-12-24T04:00:00+00:00" }],
};

function open() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShiftsView />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

beforeEach(() => {
  vi.clearAllMocks();
  api.role = "ADMIN";
  api.filter = "";
  api.call.mockImplementation(async (what: string) => {
    if (what === "GET counter-shifts") return { items: [OPEN, SHIFT], pagination: { page: 1, page_size: 20, total_items: 2, total_pages: 1 } };
    if (what === "GET counter-shifts/4") return { ...SHIFT, ...MORE };
    if (what === "GET counter-shifts/5") return { ...OPEN, ...MORE };
    if (what === "GET counter-sales/start") return { cashier_discount_percent: "5.00" };
    return { ...SHIFT, cashier_discount_percent: "7.50" };
  });
});

describe("ShiftsView", () => {
  it("lists who had the drawer and says in words how the count came out", async () => {
    open();
    const row = within((await screen.findAllByText("till"))[0].closest("tr") as HTMLElement);
    expect(row.getByText(/Short .*110\.00/)).toBeInTheDocument();
    expect(row.getByText(/1,565\.00/)).toBeInTheDocument(); // cash and transfer
    expect(screen.getAllByText("Still open").length).toBeGreaterThan(0);
  });

  it("asks the server for the ones that did not match", async () => {
    api.filter = "status=different";
    open();
    await waitFor(() => expect(api.call).toHaveBeenCalledWith("GET counter-shifts", expect.objectContaining({ status: "different" })));
  });

  it("shows the figures, the cash that is no sale and who approved a refund", async () => {
    const user = open();
    await user.click((await screen.findAllByText("till"))[0]);
    const drawer = within(await screen.findByRole("dialog"));
    expect(await drawer.findByText("ADJ-2 of RC-110")).toBeInTheDocument();
    expect(drawer.getByText(/Cash · approved by boss/)).toBeInTheDocument();
    expect(drawer.getByText(/ice/)).toBeInTheDocument();
    expect(drawer.getByText("Cash sales (9 bills)")).toBeInTheDocument();
    expect(drawer.queryByRole("button", { name: "Close this shift" })).toBeNull();
  });

  it("closes a shift for somebody who left", async () => {
    const user = open();
    await user.click((await screen.findAllByText("other"))[0]);
    await user.click(await screen.findByRole("button", { name: "Close this shift" }));
    await user.type(await screen.findByLabelText("Counted in the drawer"), "1810");
    await user.click(screen.getByRole("button", { name: "Close the shift" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Close with 1,810.00 baht?" })).getByRole("button", { name: "Close the shift" }));
    await waitFor(() => expect(api.call).toHaveBeenCalledWith("POST counter-shifts/5/close", { counted_cash: "1810.00" }));
  });

  it("changes how much a cashier takes off alone, at most everything", async () => {
    const user = open();
    await user.click(screen.getByRole("button", { name: "Discount limit" }));
    const field = await screen.findByLabelText("Percent of the bill");
    expect(field).toHaveValue("5");
    await user.clear(field);
    await user.type(field, "101");
    expect(screen.getByRole("button", { name: "Save the limit" })).toBeDisabled();
    await user.clear(field);
    await user.type(field, "7.5{Enter}");
    await waitFor(() => expect(api.call).toHaveBeenCalledWith("PUT counter-sales/settings", { cashier_discount_percent: "7.50" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("is for admins", () => {
    api.role = "WAREHOUSE";
    open();
    expect(screen.getByText("Only admins see everybody's shifts.")).toBeInTheDocument();
    expect(api.call).not.toHaveBeenCalled();
  });
});
