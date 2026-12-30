import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/* A document's paper in a box in the centre. pdf.js and the BFF are stubbed. */

const binary = vi.fn();
vi.mock("@/lib/api/binary", () => ({ bffBinary: (path: string) => binary(path) }));

const getDocument = vi.fn();
const destroy = vi.fn();
const render_ = vi.fn();
vi.mock("@/lib/pdf/pdfjs", () => ({ loadPdfjs: async () => ({ getDocument: (...a: unknown[]) => getDocument(...a) }) }));

import { DocPreview, previewLabel, relatedInvoices, type PreviewDoc } from "./doc-preview";
import { LanguageProvider } from "@/lib/i18n/client";
import { translate } from "@/lib/i18n/translate";
import { th } from "@/lib/i18n/dictionaries/th";

const DOCS: PreviewDoc[] = [
  { key: "inv-12", label: "Invoice INV-2569-0004", path: "/api/bff/invoices/12/pdf", version: "ISSUED|1" },
  { key: "qt-3", label: "Quotation QT-2569-0007", path: "/api/bff/quotations/3/pdf" },
];

function pdfOf(pages: number) {
  return {
    numPages: pages,
    getPage: async () => ({
      getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }),
      render: (params: unknown) => (render_(params), { promise: Promise.resolve(), cancel: vi.fn() }),
    }),
  };
}

const paper = () => screen.queryByRole("dialog", { name: "Document preview" });

let client: QueryClient;
function tree(docs: PreviewDoc[]) {
  return (
    <QueryClientProvider client={client}>
      <LanguageProvider initialLocale="en">
        <DocPreview docs={docs} />
      </LanguageProvider>
    </QueryClientProvider>
  );
}

function show(docs = DOCS) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(tree(docs));
}

/** Show, then press "View document": the document never opens by itself. */
async function showOpen(docs = DOCS) {
  const view = show(docs);
  await userEvent.click(screen.getByRole("button", { name: "View document" }));
  return view;
}

beforeEach(() => {
  binary.mockReset().mockImplementation(async (path: string) => ({
    blob: new Blob([`%PDF ${path}`], { type: "application/pdf" }),
    filename: path.includes("invoices") ? "INV-2569-0004.pdf" : "QT-2569-0007.pdf",
    contentType: "application/pdf",
  }));
  getDocument.mockReset().mockImplementation(() => ({ promise: Promise.resolve(pdfOf(2)), destroy }));
  destroy.mockReset();
  render_.mockReset();
  // jsdom lays nothing out: give the scroll box a width
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(848);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("DocPreview", () => {
  it("never opens by itself: the button shows every page in a box, and the X puts it away", async () => {
    show();
    expect(paper()).toBeNull();
    expect(binary).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "View document" }));
    const box = within(paper()!);
    expect(await box.findByRole("img", { name: "Invoice INV-2569-0004 page 1 of 2" })).toBeInTheDocument();
    expect(box.getByRole("img", { name: "Invoice INV-2569-0004 page 2 of 2" })).toBeInTheDocument();
    expect(binary).toHaveBeenCalledWith("/api/bff/invoices/12/pdf");

    await userEvent.click(box.getByRole("button", { name: "Close" }));
    expect(paper()).toBeNull();
    // back where the reader was
    expect(screen.getByRole("button", { name: "View document" })).toHaveFocus();
  });

  it("stands in the centre over the dimmed page (Owner: nothing slides in at the right), and Esc closes it", async () => {
    await showOpen();
    expect(paper()).toHaveClass("wc-box");
    expect(paper()).toHaveAttribute("data-size", "paper");
    expect(document.querySelector(".wc-overlay[data-state='open']")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(paper()).toBeNull();
  });

  it("tabs switch between related documents, by click or arrow key", async () => {
    await showOpen();
    const tabs = within(screen.getByRole("tablist", { name: "Related documents" })).getAllByRole("tab");
    expect(tabs.map((t) => [t.textContent, t.getAttribute("aria-selected")])).toEqual([
      ["Invoice INV-2569-0004", "true"],
      ["Quotation QT-2569-0007", "false"],
    ]);
    await userEvent.click(tabs[1]);
    expect(await screen.findByRole("img", { name: "Quotation QT-2569-0007 page 1 of 2" })).toBeInTheDocument();
    expect(binary).toHaveBeenLastCalledWith("/api/bff/quotations/3/pdf");
    fireEvent.keyDown(tabs[1], { key: "ArrowRight" });
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(tabs[0]).toHaveFocus();
  });

  it("zoom steps from 50% to 200% and redraws the pages bigger", async () => {
    await showOpen([DOCS[0]]);
    await screen.findByRole("img", { name: /page 1 of 2/ });
    await waitFor(() => expect(render_).toHaveBeenCalled());
    const widthAt = () => (render_.mock.lastCall?.[0] as { viewport: { width: number } }).viewport.width;
    const at100 = widthAt();
    // 848px box − 48px gutter = 800px; a 595pt page at real size is 793px, so 100% = real size
    expect(Math.round(at100)).toBe(793);
    await userEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByText("110%")).toBeInTheDocument();
    await waitFor(() => expect(Math.round(widthAt())).toBe(Math.round(at100 * 1.1)));
    for (let i = 0; i < 6; i++) await userEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(screen.getByText("50%")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeDisabled();
  });

  it("download saves the PDF under the server's file name", async () => {
    const created = vi.fn(() => "blob:pdf-1");
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe("INV-2569-0004.pdf");
      expect(this.href).toBe("blob:pdf-1");
    });
    await showOpen([DOCS[0]]);
    const download = await screen.findByRole("button", { name: "Download" });
    await waitFor(() => expect(download).toBeEnabled());
    await userEvent.click(download);
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(created).toHaveBeenCalledTimes(1);
  });

  it("a failed fetch shows the error with a retry; a PDF pdf.js cannot read says so", async () => {
    binary.mockRejectedValueOnce(Object.assign(new Error("gone"), { kind: "not_found" })); // not retried by itself
    await showOpen([DOCS[0]]);
    expect(await screen.findByRole("button", { name: /try again/i })).toBeInTheDocument();

    getDocument.mockImplementation(() => ({ promise: Promise.reject(new Error("bad pdf")), destroy }));
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByText("The document could not be shown")).toBeInTheDocument();
  });

  it("no documents: nothing at all", () => {
    const { container } = show([]);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("preview labels", () => {
  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate(th, key, vars);

  it("names the document, or says draft before it has a number", () => {
    expect(previewLabel(t, "invoice", "INV-2569-0004")).toBe("ใบแจ้งหนี้ INV-2569-0004");
    expect(previewLabel(t, "purchaseOrder", null)).toBe("ใบสั่งซื้อ ร่าง");
  });

  it("related invoices: each once, at most five", () => {
    const rows = [1, 1, 2, 3, 4, 5, 6].map((id) => ({ invoice_id: id, invoice_number: `INV-${id}` }));
    expect(relatedInvoices(t, rows).map((d) => d.path)).toEqual([1, 2, 3, 4, 5].map((id) => `/api/bff/invoices/${id}/pdf`));
  });
});
