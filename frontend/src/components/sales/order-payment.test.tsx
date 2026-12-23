import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mark = { mutateAsync: vi.fn(), isPending: false };
const clear = { mutate: vi.fn(), isPending: false, isError: false };
const attach = { mutateAsync: vi.fn(), isPending: false };
const readSlip = vi.fn();
vi.mock("@/lib/query/sales", () => ({ useMarkOrderPaid: () => mark, useClearOrderPaid: () => clear, useUpdateDelivery: vi.fn(), useUpdateOrderDetails: vi.fn(), useCustomerSearch: vi.fn() }));
vi.mock("@/lib/query/attachments", async (actual) => ({ ...(await actual<object>()), useAttachFiles: () => attach, readSlip: (...args: unknown[]) => readSlip(...args) }));
vi.mock("@/components/documents/attachments", () => ({ AttachmentsSection: ({ type, id }: { type: string; id: number }) => <div data-testid="files">{`${type} ${id}`}</div> }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { salesOrderDetailSchema } from "@/lib/api/schemas/sales";
import { businessToday } from "@/lib/business-date";
import { PaidChip, PaymentSection } from "./order-payment";

const PAID = { amount: "700.00", paid_on: "2026-12-20", method: "TRANSFER", marked_by: "nok", marked_at: "2026-12-20T03:00:00Z" };
const order = (payment: object, status = "CONFIRMED") =>
  salesOrderDetailSchema.parse({
    id: 7, so_number: "SO-000007", customer_id: 3, status, total_amount: 761.26, items: [],
    picked_at: null, picked_by_user_id: null, packed_at: null, packed_by_user_id: null, shipped_at: null, shipped_by_user_id: null, shipment_number: null,
    payment: { state: null, amount_due: "814.55", paid: null, receipts: [], ...payment },
  });
const show = (payment: object, { status, role = "ADMIN" }: { status?: string; role?: "ADMIN" | "WAREHOUSE" } = {}) =>
  render(<PaymentSection order={order(payment, status)} role={role} />);

beforeEach(() => {
  mark.mutateAsync.mockReset().mockResolvedValue({});
  clear.mutate.mockReset();
  attach.mutateAsync.mockReset().mockResolvedValue({ added: [], refused: [] });
  readSlip.mockReset();
});

describe("PaymentSection", () => {
  it("marks an order as paid, starting from what is due, and keeps the slip with it", async () => {
    readSlip.mockResolvedValue({
      slip: { bank: "004", reference: "REF1" },
      also_on: [{ document_type: "SALES_ORDER", id: 3, number: "SO-000003" }],
    });
    show({});
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Mark as paid" }));
    const dialog = await screen.findByRole("dialog", { name: "The customer has paid" });
    const amount = within(dialog).getByLabelText("Amount paid");
    expect(amount).toHaveValue("814.55");
    const slip = new File(["x"], "slip.png", { type: "image/png" });
    fireEvent.change(dialog.querySelector('input[type="file"][multiple]')!, { target: { files: [slip] } });
    // the other orders are looked at too: one slip shown for two orders
    expect(await within(dialog).findByRole("link", { name: "SO-000003" })).toHaveAttribute("href", "/sales?search=SO-000003");
    expect(readSlip).toHaveBeenCalledWith(slip, 7);
    fireEvent.change(amount, { target: { value: "800" } });
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(attach.mutateAsync).toHaveBeenCalledWith({ type: "SALES_ORDER", id: 7, files: [slip] }));
    expect(mark.mutateAsync).toHaveBeenCalledWith({ id: 7, paid: { amount: "800", paid_on: businessToday(), method: "TRANSFER" } });
  });

  it("does not send an amount that is not one", async () => {
    show({});
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Mark as paid" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Amount paid"), { target: { value: "0" } });
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Enter an amount above 0");
    expect(mark.mutateAsync).not.toHaveBeenCalled();
  });

  it("says what is missing and that the books know nothing of it", async () => {
    show({ state: "PART", paid: PAID });
    expect(screen.getByText("Partly paid")).toBeInTheDocument();
    expect(screen.getByText("฿114.55 short")).toBeInTheDocument();
    expect(screen.getByText(/not in the books yet/i)).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Remove the mark" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove the mark" }));
    expect(clear.mutate).toHaveBeenCalledWith(7, expect.any(Object));
  });

  it("once the invoice is settled there is nothing left to mark", () => {
    show({ state: "RECORDED", receipts: [{ id: 9, receipt_number: "RC-2026-0009" }] }, { status: "SHIPPED" });
    expect(screen.getByRole("link", { name: "RC-2026-0009" })).toHaveAttribute("href", "/payment-receipts?open=9");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("warehouse staff see that it is paid, not the slip and no buttons", () => {
    show({ state: "MARKED", paid: PAID }, { role: "WAREHOUSE" });
    expect(screen.getByText("฿700.00")).toBeInTheDocument();
    expect(screen.queryByTestId("files")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a cancelled order that was paid says the money has to go back", () => {
    show({ state: "MARKED", paid: PAID }, { status: "CANCELLED" });
    expect(screen.getByText(/once the money has been returned/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    expect(screen.getByRole("button", { name: "Remove the mark" })).toBeInTheDocument();
  });

  it("the list tells paid in the books from marked as paid", () => {
    const { rerender, container } = render(<PaidChip state="RECORDED" />);
    expect(screen.getByText("Paid")).toBeInTheDocument();
    rerender(<PaidChip state="MARKED" />);
    expect(screen.getByText("Paid, not in the books")).toBeInTheDocument();
    rerender(<PaidChip state="PART" />);
    expect(screen.getByText("Partly paid")).toBeInTheDocument();
    rerender(<PaidChip state={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
