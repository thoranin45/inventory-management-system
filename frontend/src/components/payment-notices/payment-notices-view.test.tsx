import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api/errors";
import { noticeDetailSchema, type PaymentNoticeDetail } from "@/lib/api/schemas/payment-notices";

const state = vi.hoisted(() => ({ role: "ADMIN", notice: null as unknown, list: vi.fn(), post: vi.fn() }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role: state.role } }) }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/payment-notices", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/api/browser", () => ({
  bffJson: async (path: string, _schema: unknown, init: { method?: string; json?: unknown; query?: unknown } = {}) => {
    if (init.method === "POST") return { data: await state.post(path, init.json) };
    if (path === "/api/bff/payment-notices") {
      state.list(init.query);
      return { data: { items: [state.notice], pagination: { page: 1, page_size: 20, total_items: 1, total_pages: 1 } } };
    }
    if (path.startsWith("/api/bff/payment-notices/")) return { data: state.notice };
    if (path.startsWith("/api/bff/invoices")) return { data: { items: [INVOICE], pagination: { page: 1, page_size: 100, total_items: 1, total_pages: 1 } } };
    throw new Error(`not expected: ${path}`);
  },
}));

import { toast } from "sonner";
import { PaymentNoticesView } from "./payment-notices-view";

const INVOICE = { id: 12, invoice_number: "INV-2026-0012", customer_id: 3, balance: "250.00", due_date: "2026-12-31", paid_total: "0.00", order_paid: null, status: "ISSUED" };
const MONEY = { id: 90, bank_account_name: "Main account", day: "2026-12-27", clock: "10:15", amount: "250.00", description: "Transfer from X1234" };
const notice = (extra: Partial<PaymentNoticeDetail> = {}) =>
  noticeDetailSchema.parse({
    id: 7, status: "WAITING", amount: "250.00", paid_on: "2026-12-27", created_at: "2026-12-27T03:20:00Z", refuse_reason: null, handled_at: null, handled_by: null,
    customer_id: 3, customer_name: "Sample Cafe", sales_order: null, invoices: [{ id: 12, number: "INV-2026-0012" }], receipt: null,
    slip: { bank: "014", reference: "0153561000001BPP0" }, money_in_count: 1, file_name: "slip.jpg", content_type: "image/jpeg",
    makes: "RECEIPT", left: "250.00", order_cancelled: false, bills: [{ id: 12, number: "INV-2026-0012", status: "ISSUED", due_date: "2026-12-31", balance: "250.00" }],
    money_in: [MONEY], receipts: [], also_on: [], recipient: "LINKED", ...extra,
  });
const ORDER = { invoices: [], bills: [], sales_order: { id: 5, number: "SO-000231" }, makes: "PAID_MARK" as const };

async function open(extra: Partial<PaymentNoticeDetail> = {}) {
  state.notice = notice(extra);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PaymentNoticesView /></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("row", { name: /Sample Cafe/ }));
  const drawer = within(await screen.findByRole("dialog", { name: "Payment notice #7" }));
  await drawer.findByRole("region", { name: "What the customer told us" });
  return { user, drawer };
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  state.role = "ADMIN";
  state.post.mockReset().mockImplementation(async () => state.notice);
});

describe("payment notices", () => {
  it("shows the waiting ones first, and whether the money is in the bank", async () => {
    await open();
    expect(state.list).toHaveBeenCalledWith(expect.objectContaining({ status: "WAITING", page: 1 }));
    expect(screen.getByRole("row", { name: /Sample Cafe.*INV-2026-0012.*250\.00.*To check.*Same amount came in/, hidden: true })).toBeInTheDocument();
  });

  it("is for admins", () => {
    state.role = "WAREHOUSE";
    render(<QueryClientProvider client={new QueryClient()}><PaymentNoticesView /></QueryClientProvider>);
    expect(screen.getByText(/only an admin can open them/)).toBeInTheDocument();
    expect(state.list).not.toHaveBeenCalled();
  });

  it("makes a receipt from the money in the bank, with the slip's number and without attaching it again", async () => {
    state.post.mockResolvedValue({ id: 55, receipt_number: "RC-2026-0055" });
    const { user, drawer } = await open();
    expect(drawer.getByRole("img", { name: "Transfer slip from the customer" })).toHaveAttribute("src", "/api/bff/payment-notices/7/slip");
    await user.click(drawer.getByRole("button", { name: "Make the receipt" }));
    const box = within(await screen.findByRole("dialog", { name: "Record payment" }));
    expect(await box.findByLabelText(/Reference/)).toHaveValue("0153561000001BPP0");
    expect(box.getByText("The customer's slip is kept with this receipt.")).toBeInTheDocument();
    await user.click(box.getByRole("button", { name: "Record and issue receipt" }));
    await waitFor(() => expect(state.post).toHaveBeenCalledTimes(1));
    expect(state.post.mock.calls[0]).toEqual(["/api/bff/payment-receipts", expect.objectContaining({
      customer_id: 3, received_date: "2026-12-27", method: "TRANSFER", bank_transaction_id: 90, payment_notice_id: 7,
      allocations: [expect.objectContaining({ invoice_id: 12, amount: "250.00" })],
    })]);
  });

  it("offers no receipt while no money is found, only one recorded before", async () => {
    const { user, drawer } = await open({ money_in: [], money_in_count: 0, receipts: [{ id: 50, number: "RC-2026-0050", amount: "250.00", received_date: "2026-12-27" }] });
    expect(drawer.getByText(/No money of ฿250.00 without a document/)).toBeInTheDocument();
    expect(drawer.getByRole("link", { name: "Go to the Bank page" })).toHaveAttribute("href", "/bank");
    expect(drawer.queryByRole("button", { name: "Make the receipt" })).toBeNull();
    await user.click(drawer.getByRole("button", { name: "This slip is receipt RC-2026-0050" }));
    expect(state.post).toHaveBeenCalledWith("/api/bff/payment-notices/7/receipt", { payment_receipt_id: 50 });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Slip matched with the receipt"));
  });

  it("marks an order without an invoice as paid only for someone who saw the money", async () => {
    const { user, drawer } = await open({ ...ORDER, left: "300.00", money_in: [{ ...MONEY, day: "2026-12-26" }] });
    expect(drawer.getByText("Not the same as the amount transferred")).toBeInTheDocument();
    expect(drawer.queryByRole("button", { name: "Make the receipt" })).toBeNull();
    const mark = drawer.getByRole("button", { name: "Mark the order as paid" });
    expect(mark).toBeDisabled();
    await user.click(drawer.getByRole("checkbox", { name: /I have seen this money/ }));
    await user.clear(drawer.getByLabelText("Amount that came in"));
    expect(mark).toBeDisabled();
    await user.type(drawer.getByLabelText("Amount that came in"), "240.5");
    await user.click(mark);
    expect(state.post).toHaveBeenCalledWith("/api/bff/payment-notices/7/paid", { amount: "240.5", paid_on: "2026-12-26" });
  });

  it("tells the customer why a slip can't be confirmed, and says so when someone was faster", async () => {
    state.post.mockRejectedValueOnce(new ApiError({ status: 409, message: "Someone has already handled this payment notice" }));
    const { user, drawer } = await open({ money_in: [] });
    expect(drawer.getByText("The customer gets the answer in LINE.")).toBeInTheDocument();
    await user.click(drawer.getByRole("button", { name: "Can't confirm it" }));
    const box = within(await screen.findByRole("dialog", { name: "Tell the customer why" }));
    expect(box.getByRole("button", { name: "Can't confirm it" })).toBeDisabled();
    await user.click(box.getByRole("button", { name: "The money has not come in yet" }));
    await user.type(box.getByLabelText("Reason"), ". Please check");
    await user.click(box.getByRole("button", { name: "Can't confirm it" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Someone has already handled this slip"));
    await user.click(box.getByRole("button", { name: "Can't confirm it" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Tell the customer why" })).toBeNull());
    expect(state.post).toHaveBeenLastCalledWith("/api/bff/payment-notices/7/refuse", { reason: "The money has not come in yet. Please check" });
  });

  it("takes no money for a cancelled order", async () => {
    const { drawer } = await open({ ...ORDER, order_cancelled: true, recipient: "NONE" });
    expect(drawer.getByRole("status")).toHaveTextContent("This order is cancelled");
    expect(drawer.queryByRole("button", { name: "Mark the order as paid" })).toBeNull();
    expect(drawer.getByText(/can't be reached in LINE/)).toBeInTheDocument();
  });

  it("shows what came of a handled one, and nothing more to do", async () => {
    const { drawer } = await open({ status: "DONE", receipt: { id: 55, number: "RC-2026-0055" }, handled_by: "admin", handled_at: "2026-12-27T04:00:00Z", content_type: "application/pdf", slip: null });
    expect(drawer.getByRole("link", { name: "RC-2026-0055" })).toBeInTheDocument();
    expect(drawer.queryByRole("img", { name: /slip/ })).toBeNull();
    expect(drawer.getByText(/No QR could be read/)).toBeInTheDocument();
    expect(drawer.queryByRole("button", { name: "Can't confirm it" })).toBeNull();
  });
});
