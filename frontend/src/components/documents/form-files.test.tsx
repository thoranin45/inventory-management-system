import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/* GL4 step 2: a slip chosen in a form is read before the document exists. The BFF is stubbed at the transport. */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const upload = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/binary", () => ({ bffUpload: (path: string, form: FormData) => upload(path, form) }));
const record = vi.hoisted(() => vi.fn());
vi.mock("@/lib/query/payments", () => ({ useRecordPayment: () => ({ mutate: record, isPending: false }) }));
vi.mock("@/lib/query/payables", () => ({
  useRecordVoucher: () => ({ mutate: record, isPending: false }),
  useBills: () => ({ data: { items: [{ id: 4, bill_number: "BL-2026-0001", supplier_invoice_no: null, balance: "535.00", due_date: null }] } }),
}));
vi.mock("@/lib/query/purchase-orders", () => ({ useSupplierSearch: () => ({ data: [] }) }));
vi.mock("@/lib/query/sales", () => ({ useCustomerSearch: () => ({ data: [] }) }));
vi.mock("@/lib/query/invoices", () => ({
  useInvoices: () => ({ data: { items: [{ id: 5, invoice_number: "INV-2026-0001", balance: "700.00", due_date: "2026-12-31" }] } }),
}));

import { ReceiptFormDrawer } from "@/components/payments/receipt-form";
import { VoucherFormDrawer } from "@/components/payables/voucher-form";
import { ApiError } from "@/lib/api/errors";
import { FormFiles, useFormFiles } from "./form-files";

const SLIP = { bank: "004", reference: "015356123456BPP01234" };
const photo = (name: string) => new File(["x"], name, { type: "image/jpeg" });
const show = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
const slips = () => screen.getByRole("group", { name: "Transfer slip (optional)" });
const choose = (user: ReturnType<typeof userEvent.setup>, ...files: File[]) => user.upload(within(slips()).getByLabelText(/Drop files here/), files);
const calls = (path: string) => upload.mock.calls.filter(([p]) => p === path);

beforeEach(() => {
  vi.resetAllMocks();
  upload.mockImplementation(async (path: string) => ({ data: path.endsWith("/slip") ? { slip: SLIP, also_on: [] } : { id: 1 } }));
});

function ReceiptForm({ onSaved = vi.fn() }: { onSaved?: () => void }) {
  return <ReceiptFormDrawer open onOpenChange={vi.fn()} preset={{ customerId: 3, customerName: "Shop", invoiceId: 5 }} onSaved={onSaved} />;
}

describe("a slip in the receipt form", () => {
  it("fills in the reference, then goes with the receipt", async () => {
    const onSaved = vi.fn();
    const user = userEvent.setup();
    show(<ReceiptForm onSaved={onSaved} />);
    const slip = photo("slip.jpg");
    await choose(user, slip);
    expect(await within(slips()).findByText("Transfer slip, KBank ·")).toHaveTextContent(SLIP.reference);
    expect(within(slips()).getByText(/does not confirm that the money arrived/)).toBeInTheDocument();
    expect(screen.getByLabelText("Reference")).toHaveValue(SLIP.reference);
    expect(calls("/api/bff/attachments")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Record and issue receipt" }));
    await waitFor(() => expect(record).toHaveBeenCalled());
    expect(record.mock.calls[0][0]).toMatchObject({ reference: SLIP.reference });
    await record.mock.calls[0][1].onSuccess({ id: 12, receipt_number: "RC-2026-0012" });
    const form = calls("/api/bff/attachments")[0][1] as FormData;
    expect([form.get("document_type"), form.get("document_id"), (form.get("file") as File).name]).toEqual(["PAYMENT_RECEIPT", "12", "slip.jpg"]);
    expect(onSaved).toHaveBeenCalled();
  });

  it("keeps a reference that was typed, and warns about a slip that is used already", async () => {
    upload.mockResolvedValue({ data: { slip: SLIP, also_on: [{ document_type: "PAYMENT_RECEIPT", id: 7, number: "RC-2026-0007" }] } });
    const user = userEvent.setup();
    show(<ReceiptForm />);
    await user.type(screen.getByLabelText("Reference"), "MINE");
    await choose(user, photo("slip.jpg"));
    const link = await within(slips()).findByRole("link", { name: "RC-2026-0007" });
    expect(link).toHaveAttribute("href", "/payment-receipts?open=7");
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByLabelText("Reference")).toHaveValue("MINE");
    // a warning, not a block: one transfer can pay for two things
    expect(screen.getByRole("button", { name: "Record and issue receipt" })).toBeEnabled();
  });

  it("says when a photo shows no slip, and goes on without it when reading fails", async () => {
    upload.mockResolvedValueOnce({ data: { slip: null, also_on: [] } }).mockRejectedValueOnce(new ApiError({ status: 500, message: "x" }));
    const user = userEvent.setup();
    show(<ReceiptForm />);
    await choose(user, photo("a.jpg"), photo("b.jpg"));
    expect(await within(slips()).findAllByText(/^No slip QR found/)).toHaveLength(2);
    await user.click(within(slips()).getByRole("button", { name: "Leave out a.jpg" }));
    expect(within(slips()).queryByText("a.jpg")).not.toBeInTheDocument();
    expect(within(slips()).getByText("b.jpg")).toBeInTheDocument();
  });

  it("the receipt stands when its slip is refused", async () => {
    const onSaved = vi.fn();
    const user = userEvent.setup();
    show(<ReceiptForm onSaved={onSaved} />);
    await choose(user, photo("slip.jpg"));
    await user.click(screen.getByRole("button", { name: "Record and issue receipt" }));
    await waitFor(() => expect(record).toHaveBeenCalled());
    upload.mockRejectedValue(new ApiError({ status: 422, message: "The photo has too many pixels" }));
    await record.mock.calls[0][1].onSuccess({ id: 12, receipt_number: "RC-2026-0012" });
    expect(toast.error).toHaveBeenCalledWith("Saved, but a file was not attached", expect.objectContaining({ description: expect.stringMatching(/^slip.jpg: /) }));
    expect(onSaved).toHaveBeenCalled();
  });
});

it("a slip in the voucher form goes with the voucher", async () => {
  const user = userEvent.setup();
  show(<VoucherFormDrawer open onOpenChange={vi.fn()} preset={{ supplierId: 2, supplierName: "Mill", billId: 4 }} onSaved={vi.fn()} />);
  await choose(user, photo("slip.jpg"));
  await within(slips()).findByText("Transfer slip, KBank ·");
  await user.click(screen.getByRole("button", { name: "Record and issue voucher" }));
  await waitFor(() => expect(record).toHaveBeenCalled());
  expect(record.mock.calls[0][0]).toMatchObject({ reference: SLIP.reference });
  await record.mock.calls[0][1].onSuccess({ id: 21, voucher_number: "PV-2026-0021" });
  expect((calls("/api/bff/attachments")[0][1] as FormData).get("document_type")).toBe("PAYMENT_VOUCHER");
});

it("never sends a PDF or a file that is too large to be read", async () => {
  function Host() {
    return <FormFiles label="Files" files={useFormFiles()} disabled={false} />;
  }
  const user = userEvent.setup();
  show(<Host />);
  const large = photo("large.jpg");
  Object.defineProperty(large, "size", { value: 11 * 1024 * 1024 });
  await user.upload(screen.getByLabelText(/Drop files here/), [new File(["x"], "bill.pdf", { type: "application/pdf" }), large]);
  await waitFor(() => expect(screen.queryByText("Reading the QR on the slip…")).not.toBeInTheDocument());
  expect(screen.getByText("bill.pdf")).toBeInTheDocument();
  expect(upload).not.toHaveBeenCalled();
  expect(screen.queryByText(/^No slip QR found/)).not.toBeInTheDocument();
});
