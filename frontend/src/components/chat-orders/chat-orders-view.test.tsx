import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api/errors";
import { chatOrderDetailSchema, type ChatOrderDetail } from "@/lib/api/schemas/chat-orders";

const line = vi.hoisted(() => ({ news: null as unknown, send: vi.fn(), result: { isPending: false, isError: false, error: null as unknown } }));
vi.mock("@/lib/query/line-orders", () => ({
  useShortNews: () => ({ data: line.news, error: null, refetch: vi.fn() }),
  useSendShort: () => ({ mutate: line.send, ...line.result }),
}));
const state = vi.hoisted(() => ({
  role: "ADMIN", push: vi.fn(), target: vi.fn(), save: vi.fn(), aside: vi.fn(), addCustomer: vi.fn(), query: vi.fn(), chat: null as unknown,
}));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role: state.role } }) }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/chat-orders", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: state.push, replace: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/query/chat-orders", async (original) => ({
  ...(await original<typeof import("@/lib/query/chat-orders")>()),
  useChatOrders: (query: unknown) => {
    state.query(query);
    const items = state.chat ? [state.chat] : [];
    return { data: { items, pagination: { page: 1, page_size: 20, total_items: items.length, total_pages: 1 } }, error: null, refetch: vi.fn() };
  },
  useSetChatOrderAside: () => ({ mutateAsync: state.aside, isPending: false }),
}));
vi.mock("@/lib/query/sales", () => ({
  useSaveSalesOrder: (target: unknown) => (state.target(target), { mutate: state.save, isPending: false, isError: false }),
  useCustomerSearch: () => ({ data: [], isFetching: false }),
  useSellableStock: () => ({ data: {} }),
}));
vi.mock("@/lib/query/master-data", () => ({ useCreateCustomer: () => ({ mutateAsync: state.addCustomer, isPending: false }) }));
vi.mock("@/lib/query/hooks", () => ({ useGlobalSearch: () => ({ data: { results: [] }, isFetching: false }) }));
vi.mock("@/lib/api/browser", () => ({
  bffJson: async (path: string) => ({
    data: path.startsWith("/api/bff/chat-orders/")
      ? state.chat
      : { price: "10.00", unit_name: "bottle", units: [{ unit_id: 2, unit_name: "carton", factor: "12.000", sale_price: "100.00", barcode: null }] },
  }),
}));

import { toast } from "sonner";
import { ChatOrdersView } from "./chat-orders-view";

const guess = (extra: Partial<ChatOrderDetail["guesses"][number]>): ChatOrderDetail["guesses"][number] => ({
  written: "?", product_id: null, product_name: null, sku: null, unit_id: null, unit_factor: "1.000", quantity: null, unit_price: null, ...extra,
});
const WATER = guess({ written: "น้ำดื่ม 2 ลัง", product_id: 5, product_name: "Drinking water", sku: "WATER", unit_id: 2, unit_factor: "12.000", quantity: "2", unit_price: "100.00" });
const chat = (extra: Partial<ChatOrderDetail> = {}) =>
  chatOrderDetailSchema.parse({
    id: 12, channel: "LINE", source: "n8n", sender_name: "Khun Mae", phone: "0811111111", address: "1 Rama IV", message: "น้ำดื่ม 2 ลัง\nส่งบ้าน", lines: [],
    status: "NEW", received_at: "2026-12-23T03:00:00Z", handled_at: null, handled_by: null, sales_order_id: null, so_number: null, sales_order_status: null,
    customer: { id: 3, customer_name: "Mae Shop", why: "PHONE" }, guesses: [WATER], ...extra,
  });

async function open(extra: Partial<ChatOrderDetail> = {}) {
  state.chat = chat(extra);
  render(<QueryClientProvider client={new QueryClient()}><ChatOrdersView /></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(screen.getByRole("row", { name: /Khun Mae/ }));
  return { user, drawer: within(await screen.findByRole("dialog", { name: "Chat order #12" })) };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.role = "ADMIN";
  state.chat = null;
  state.aside.mockResolvedValue({});
});

describe("not enough stock for a chat order", () => {
  const lines = [{ text: "น้ำดื่ม", quantity: "2", unit: "ลัง" }, { text: "น้ำตาล", quantity: "1", unit: "กก." }, { text: "เกลือ", quantity: "3", unit: null }];
  const reach = { recipient: "LINKED", mode: "live", ready: true, sent: [] };
  const ask = async () => {
    const { user, drawer } = await open({ lines });
    await user.click(drawer.getByRole("button", { name: "Tell the customer there is not enough" }));
    return { user, dialog: within(await screen.findByRole("dialog", { name: /in LINE there is not enough/ })) };
  };

  it("asks the customer about the chosen lines, with how many are left when that is known", async () => {
    line.news = reach;
    const { user, dialog } = await ask();
    expect(dialog.getByRole("button", { name: "Send in LINE" })).toBeDisabled();
    await user.click(dialog.getByRole("checkbox", { name: /น้ำดื่ม/ }));
    const left = dialog.getByRole("textbox", { name: "How many are left of น้ำดื่ม" });
    await user.type(left, "1,5");
    expect(dialog.getByRole("button", { name: "Send in LINE" })).toBeDisabled();
    await user.clear(left);
    await user.type(left, "0");
    await user.click(dialog.getByRole("checkbox", { name: /น้ำตาล/ }));
    await user.click(dialog.getByRole("checkbox", { name: /เกลือ/ }));
    await user.click(dialog.getByRole("checkbox", { name: /น้ำตาล/ }));
    await user.click(dialog.getByRole("button", { name: "Send in LINE" }));
    expect(line.send.mock.calls[0][0]).toEqual([{ position: 0, left: "0" }, { position: 2 }]);
  });

  it("shows what was asked before, and why the customer can't be asked", async () => {
    line.news = { ...reach, recipient: "NONE", sent: [{ id: 1, text: "• น้ำดื่ม หมด", status: "SENT", last_error: null, created_at: "2026-12-27T03:00:00Z", sent_at: null }] };
    const { dialog } = await ask();
    expect(dialog.getByText(/no LINE account to write to/)).toBeInTheDocument();
    expect(dialog.getByText("• น้ำดื่ม หมด")).toBeInTheDocument();
    expect(dialog.queryByRole("checkbox")).toBeNull();
  });

  it("is not there for a typed message, another chat, or an order already handled", async () => {
    for (const extra of [{ lines: [] }, { lines, channel: "FACEBOOK" as const }, { lines, status: "ORDERED" as const }]) {
      const { drawer } = await open(extra);
      expect(drawer.queryByRole("button", { name: "Tell the customer there is not enough" })).toBeNull();
      cleanup();
    }
  });
});

describe("ChatOrdersView", () => {
  it("starts with the ones that wait and says where to connect a chat", () => {
    render(<ChatOrdersView />);
    expect(state.query).toHaveBeenLastCalledWith({ page: 1, page_size: 20, search: undefined, status: "NEW" });
    expect(screen.getByRole("link", { name: "Go to Integrations" })).toHaveAttribute("href", "/integrations");
  });

  it("is for admins", () => {
    state.role = "WAREHOUSE";
    render(<ChatOrdersView />);
    expect(screen.getByText("Only admins can create sales orders.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("fills the sales order with what is certain, and opens the draft it becomes", async () => {
    const { user, drawer } = await open();
    expect(drawer.getByText(/ส่งบ้าน/)).toBeInTheDocument();
    expect(drawer.getByText("Matched by phone number")).toBeInTheDocument();
    expect(drawer.getByText("The customer wrote: น้ำดื่ม 2 ลัง")).toBeInTheDocument();
    expect(state.target).toHaveBeenLastCalledWith({ chatOrder: 12 });
    await user.click(drawer.getByRole("button", { name: "Create draft order" }));
    await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
    expect(state.save.mock.calls[0][0]).toEqual({
      customer_id: 3,
      items: [{ product_id: 5, quantity: "24", unit_price: "100.00", unit_id: 2, unit_factor: "12.000" }],
      sales_channel: "LINE",
      ship_to: { name: "Khun Mae", phone: "0811111111", address_parts: expect.objectContaining({ line: "1 Rama IV" }), note: null },
    });
    state.save.mock.calls[0][1].onSuccess({ sales_order_id: 40, so_number: "SO-000040", status: "DRAFT" });
    expect(state.push).toHaveBeenLastCalledWith("/sales/40");
  });

  it("puts an address written in one go into its fields, for the order and for a new customer", async () => {
    const { user, drawer } = await open({ customer: null, address: "123 หมู่ 4 ต.หินตั้ง อ.บ้านไผ่ จ.ขอนแก่น 40110" });
    const address_parts = expect.objectContaining({
      house_no: "123", moo: "4", subdistrict: "หินตั้ง", district: "บ้านไผ่", province: "ขอนแก่น", postal_code: "40110", line: null,
    });
    await user.click(drawer.getByRole("button", { name: "Add a new customer (person)" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Add a new customer (person)" }));
    state.addCustomer.mockResolvedValueOnce({ id: 9, customer_name: "Khun Mae" });
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(state.addCustomer).toHaveBeenCalledWith(expect.objectContaining({ address_parts })));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add a new customer (person)" })).not.toBeInTheDocument());
    await user.click(drawer.getByRole("button", { name: "Create draft order" }));
    await waitFor(() => expect(state.save.mock.calls[0][0].ship_to).toEqual({ name: "Khun Mae", phone: "0811111111", address_parts, note: null }));
  });

  it("sends the customer's note along with the address, and keeps it for us when there is none", async () => {
    const first = await open({ note: "leave it with the guard" });
    expect(first.drawer.getByText("Customer's note")).toBeInTheDocument();
    await first.user.click(first.drawer.getByRole("button", { name: "Create draft order" }));
    await waitFor(() => expect(state.save.mock.calls[0][0]).toMatchObject({ ship_to: { address_parts: { line: "1 Rama IV" }, note: "leave it with the guard" } }));
    expect(state.save.mock.calls[0][0]).not.toHaveProperty("notes");
    cleanup();

    // no address: the order goes to the customer's own one, which must not be replaced by an empty one
    const second = await open({ address: null, note: "leave it with the guard" });
    await second.user.click(second.drawer.getByRole("button", { name: "Create draft order" }));
    await waitFor(() => expect(state.save.mock.calls[1][0]).toMatchObject({ notes: "leave it with the guard" }));
    expect(state.save.mock.calls[1][0]).not.toHaveProperty("ship_to");
  });

  it("leaves what is not certain empty, and does not save it that way", async () => {
    const { user, drawer } = await open({ customer: null, guesses: [WATER, guess({ written: "สบู่ 3 พาเลท" })] });
    await user.click(drawer.getByRole("button", { name: "Create draft order" }));
    expect(await drawer.findByText("Choose a customer")).toBeInTheDocument();
    expect(drawer.getByText("Choose a product")).toBeInTheDocument();
    expect(state.save).not.toHaveBeenCalled();
    // removing the first line keeps the second one's own words beside it
    await user.click(drawer.getByRole("button", { name: "Remove line 1" }));
    expect(drawer.queryByText(/น้ำดื่ม 2 ลัง$/)).not.toBeInTheDocument();
    expect(drawer.getByText("The customer wrote: สบู่ 3 พาเลท")).toBeInTheDocument();
  });

  it("adds the person as a customer without sending the order", async () => {
    const { user, drawer } = await open({ customer: null });
    state.addCustomer.mockRejectedValueOnce(new ApiError({ status: 409, kind: "conflict", message: "Customer already exists" }));
    await user.click(drawer.getByRole("button", { name: "Add a new customer (person)" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Add a new customer (person)" }));
    expect([dialog.getByLabelText("Phone"), dialog.getByLabelText("Address")].map((i) => (i as HTMLInputElement).value)).toEqual(["0811111111", "1 Rama IV"]);
    await user.click(dialog.getByRole("button", { name: "Save" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(/already/i);

    await user.type(dialog.getByLabelText("Customer name"), " 2");
    state.addCustomer.mockResolvedValueOnce({ id: 9, customer_name: "Khun Mae 2" });
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add a new customer (person)" })).not.toBeInTheDocument());
    expect(state.addCustomer.mock.lastCall![0]).toMatchObject({ customer_name: "Khun Mae 2", customer_type: "INDIVIDUAL", phone: "0811111111" });
    expect(state.save).not.toHaveBeenCalled();
    await user.click(drawer.getByRole("button", { name: "Create draft order" }));
    await waitFor(() => expect(state.save.mock.calls[0][0].customer_id).toBe(9));
  });

  it("sets a message aside, and says so when someone was faster", async () => {
    const { user, drawer } = await open({ guesses: [] });
    expect(drawer.getByText(/No product could be read/)).toBeInTheDocument();
    state.aside.mockRejectedValueOnce(new ApiError({ status: 409, kind: "conflict", message: "Someone has already handled this chat order" }));
    await user.click(drawer.getByRole("button", { name: "Not an order" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Someone has already checked this one"));
    await user.click(drawer.getByRole("button", { name: "Not an order" }));
    expect(state.aside).toHaveBeenLastCalledWith({ id: 12, to: "dismiss" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("shows what became of one that is done", async () => {
    const { user, drawer } = await open({ status: "ORDERED", sales_order_id: 40, so_number: "SO-000040", sales_order_status: "CONFIRMED", handled_by: "owner", handled_at: "2026-12-23T04:00:00Z", customer: null, guesses: [] });
    expect(drawer.queryByRole("button", { name: "Create draft order" })).not.toBeInTheDocument();
    expect(drawer.getByText(/owner/)).toBeInTheDocument();
    await user.click(drawer.getByRole("button", { name: "SO-000040" }));
    expect(state.push).toHaveBeenLastCalledWith("/sales/40");
  });
});
