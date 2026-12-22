import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/* GL4 (board 23): files kept with a document, in its drawer. The BFF is stubbed at the transport. */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const api = vi.hoisted(() => ({ json: vi.fn(), upload: vi.fn(), binary: vi.fn() }));
vi.mock("@/lib/api/browser", () => ({ bffJson: (path: string, _schema: unknown, init?: { method?: string }) => api.json(path, init?.method ?? "GET") }));
vi.mock("@/lib/api/binary", () => ({
  bffUpload: (path: string, form: FormData) => api.upload(path, form),
  bffBinary: (path: string) => api.binary(path),
}));

import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { ApiError } from "@/lib/api/errors";
import type { Attachment, AttachmentList } from "@/lib/api/schemas/attachments";
import { LanguageProvider } from "@/lib/i18n/client";
import { AttachmentsSection, FileCount } from "./attachments";
import { DocPreview } from "./doc-preview";

const file = (id: number, extra: Partial<Attachment> = {}): Attachment => ({
  id, document_type: "SUPPLIER_BILL", document_id: 7, file_name: `bill-${id}.pdf`, content_type: "application/pdf",
  byte_size: 421_888, original_size: 421_888, created_at: "2026-12-21T18:30:00Z", created_by: "wc_admin", slip: null, also_on: [], ...extra,
});
const PHOTO = file(2, { file_name: "slip.jpg", content_type: "image/jpeg", byte_size: 300_000, original_size: 3_984_589 });
let list: AttachmentList;

function show(status = "ISSUED", extra: React.ReactNode = null, inside: (section: React.ReactNode) => React.ReactNode = (section) => section) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LanguageProvider initialLocale="en">
        {extra}
        {inside(<AttachmentsSection type="SUPPLIER_BILL" id={7} status={status} />)}
      </LanguageProvider>
    </QueryClientProvider>,
  );
}
const pick = () => screen.getByLabelText(/Drop files here/);
const pdf = (name: string, bytes = 10) => new File([new Uint8Array(bytes)], name, { type: "application/pdf" });

beforeEach(() => {
  vi.clearAllMocks();
  list = { items: [file(1), PHOTO], can_add: true, can_remove: true, max_files: 10 };
  api.json.mockImplementation(async (path: string, method: string) => {
    if (method === "DELETE") return { data: { id: 1, deleted: true } };
    expect(path).toBe("/api/bff/attachments?document_type=SUPPLIER_BILL&document_id=7");
    return { data: list };
  });
  api.upload.mockImplementation(async (_path: string, form: FormData) => ({ data: file(9, { file_name: (form.get("file") as File).name }) }));
  api.binary.mockResolvedValue({ blob: new Blob(["jpeg"], { type: "image/jpeg" }), filename: "slip.jpg", contentType: "image/jpeg" });
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:photo"), revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(848);
});
afterEach(() => vi.restoreAllMocks());

describe("AttachmentsSection", () => {
  it("lists each file with its size, who attached it and when, and says when a photo was made smaller", async () => {
    show();
    const rows = await screen.findAllByRole("listitem");
    expect(screen.getByRole("heading", { name: "Attached files (2)" })).toBeInTheDocument();
    // 18:30 UTC is already the next day in Bangkok
    expect(rows[0]).toHaveTextContent("bill-1.pdf412 KB · wc_admin · 22/12/2026");
    expect(rows[0]).not.toHaveTextContent("made smaller");
    expect(rows[1]).toHaveTextContent("made smaller, from 3.8 MB");
  });

  it("opens a photo beside the drawer, sizes it to the pane, and puts it away with the same button", async () => {
    show();
    const open = await screen.findByRole("button", { name: "Open slip.jpg" });
    await userEvent.click(open);
    expect(api.binary).toHaveBeenCalledWith("/api/bff/attachments/2/file");
    const pane = screen.getByRole("region", { name: "Document preview" });
    const image = await within(pane).findByAltText("slip.jpg");
    Object.defineProperty(image, "naturalWidth", { value: 2200 });
    fireEvent.load(image);
    expect(image).toHaveStyle({ width: "800px" }); // 848px box less the 48px gutter
    await userEvent.click(within(pane).getByRole("button", { name: "Zoom in" }));
    expect(image).toHaveStyle({ width: "880px" });
    expect(within(pane).getByRole("tab", { name: "slip.jpg" })).toHaveAttribute("aria-selected", "true");

    await userEvent.click(screen.getByRole("button", { name: "Hide slip.jpg" }));
    expect(screen.queryByRole("region", { name: "Document preview" })).toBeNull();
  });

  it("shows one document at a time: opening a file puts the document's own PDF away, and the other way round", async () => {
    show("ISSUED", <DocPreview docs={[{ key: "pv-1", label: "Voucher", path: "/api/bff/payment-vouchers/1/pdf" }]} />);
    await userEvent.click(screen.getByRole("button", { name: "View document" }));
    await userEvent.click(await screen.findByRole("button", { name: "Open slip.jpg" }));
    expect(screen.getAllByRole("region", { name: "Document preview" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "View document" })).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(screen.getByRole("button", { name: "View document" }));
    expect(screen.getAllByRole("region", { name: "Document preview" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Open slip.jpg" })).toBeInTheDocument();
  });

  it("attaches several files, and names the ones that were refused without stopping", async () => {
    api.upload.mockRejectedValueOnce(new ApiError({ status: 409, message: "This file is already attached to this document" }));
    show();
    await screen.findAllByRole("listitem");
    await userEvent.upload(pick(), [pdf("same.pdf"), pdf("new.pdf"), pdf("huge.pdf", 10 * 1024 * 1024 + 1)]);
    const refused = await screen.findByRole("alert");
    expect(within(refused).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "same.pdf: Already attached to this document.",
      "huge.pdf: Larger than 10 MB.",
    ]);
    expect(api.upload).toHaveBeenCalledTimes(2); // the huge one is not even sent
    const sent = api.upload.mock.calls[1][1] as FormData;
    expect([sent.get("document_type"), sent.get("document_id"), (sent.get("file") as File).name]).toEqual(["SUPPLIER_BILL", "7", "new.pdf"]);
    expect(toast.success).toHaveBeenCalledWith("Files attached: 1");
    // the list is read again
    await waitFor(() => expect(api.json).toHaveBeenCalledTimes(2));
  });

  it("takes dropped files, and refuses another kind of file before sending it", async () => {
    show();
    await screen.findAllByRole("listitem");
    const area = pick().closest("label")!;
    fireEvent.dragOver(area);
    fireEvent.drop(area, { dataTransfer: { files: [new File(["x"], "clip.mp4", { type: "video/mp4" })] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("clip.mp4: Only PDF, JPG, PNG or WebP files that can be opened.");
    expect(api.upload).not.toHaveBeenCalled();
  });

  it("warns when the same file is on another document, with a link that keeps this one open", async () => {
    list.items = [file(1, { also_on: [{ document_type: "SUPPLIER_BILL", id: 3, number: "BL-2026-0003" }, { document_type: "SUPPLIER_BILL", id: 4, number: null }] })];
    show();
    const link = await screen.findByRole("link", { name: "BL-2026-0003" });
    expect(link).toHaveAttribute("href", "/supplier-bills?open=3");
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByText(/Possibly entered twice/)).toHaveTextContent("BL-2026-0003, Draft #4");
  });

  it("shows what the QR of a slip says and where else that transfer is recorded", async () => {
    list.items = [
      file(1, { slip: { bank: "014", reference: "00111222233344ABCD12" }, also_on: [{ document_type: "JOURNAL_ENTRY", id: 8, number: "JV-2026-0008" }, { document_type: "PAYMENT_RECEIPT", id: 9, number: "RC-2026-0009" }] }),
      file(2, { slip: { bank: "088", reference: "NEWBANK1" } }),
    ];
    show();
    const rows = await screen.findAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Transfer slip, SCB · 00111222233344ABCD12");
    expect(rows[0]).toHaveTextContent("Possibly entered twice. This slip is also on JV-2026-0008, RC-2026-0009");
    expect(within(rows[0]).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/journal?open=8", "/payment-receipts?open=9"]);
    expect(rows[1]).toHaveTextContent("Transfer slip, bank code 088 · NEWBANK1");
    expect(within(rows[1]).queryByRole("link")).not.toBeInTheDocument();
  });

  it("an admin removes a file after confirming", async () => {
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Remove bill-1.pdf" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove bill-1.pdf?" });
    expect(api.json).not.toHaveBeenCalledWith("/api/bff/attachments/1", "DELETE");
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("File removed"));
    expect(api.json).toHaveBeenCalledWith("/api/bff/attachments/1", "DELETE");
  });

  it("the drawer is out of reach while the confirm dialog is open over it", async () => {
    show("ISSUED", null, (section) => (
      <Drawer open>
        <DrawerContent title="Supplier bill">{section}</DrawerContent>
      </Drawer>
    ));
    await userEvent.click(await screen.findByRole("button", { name: "Remove bill-1.pdf" }));
    await screen.findByRole("dialog", { name: "Remove bill-1.pdf?" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("someone who can't remove files is told so before attaching", async () => {
    list.can_remove = false;
    show();
    expect(await screen.findByText("Only an admin can remove a file once it is attached.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
  });

  it("a void document keeps its files and takes no more; with none it shows nothing", async () => {
    list.can_add = false;
    const { unmount } = show("VOID");
    expect(await screen.findAllByRole("listitem")).toHaveLength(2);
    expect(screen.queryByLabelText(/Drop files here/)).toBeNull();
    unmount();
    list.items = [];
    show("VOID");
    await waitFor(() => expect(api.json).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("Attached files")).toBeNull();
  });

  it("says when the document is full, and when the list could not be read", async () => {
    list.max_files = 2;
    const { unmount } = show();
    expect(await screen.findByText("A document holds up to 2 files.")).toBeInTheDocument();
    expect(screen.queryByLabelText(/Drop files here/)).toBeNull();
    unmount();
    api.json.mockRejectedValue(new ApiError({ status: 404, message: "Supplier bill not found" }));
    show();
    expect(await screen.findByText("The attached files could not be loaded.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("FileCount", () => {
  it("shows a paperclip only when there are files", () => {
    const { container, rerender } = render(<FileCount n={undefined} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<FileCount n={0} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<FileCount n={3} />);
    expect(screen.getByTitle("Attached files: 3")).toHaveTextContent("3");
  });
});
