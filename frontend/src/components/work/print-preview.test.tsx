import { beforeEach, describe, expect, it, vi } from "vitest";
import { render as rtlRender, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/*
 * What goes on the packing slip and the shipping label, and printing them.
 * Asserts the DATA shown, not its layout.
 */

let slip: { data?: unknown; isLoading: boolean; isError: boolean; error?: unknown };
let label: { data?: unknown; isLoading: boolean; isError: boolean; error?: unknown };
const refetch = vi.fn();
vi.mock("@/lib/query/sales", () => ({
  usePackingSlipData: () => ({ ...slip, refetch }),
  useShippingLabelData: () => ({ ...label, refetch }),
}));

const printPdf = vi.fn();
vi.mock("@/lib/pdf/print", () => ({ usePrintPdf: () => printPdf }));
const bffBinary = vi.fn();
vi.mock("@/lib/api/binary", () => ({ bffBinary: (path: string) => bffBinary(path) }));

import { PrintPreview } from "./print-preview";

const render = (ui: React.ReactElement) => rtlRender(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

const SLIP = {
  so_number: "SO-000007",
  status: "READY_TO_SHIP",
  created_at: "2026-10-01T03:00:00Z",
  shipment_number: null,
  customer: { id: 3, name: "Acme Foods", address: "1 Market Rd", phone: "0812345678" },
  items: [{ product_id: 5, quantity: "2.5", batch_allocations: [], fulfillment_allocations: [] }],
};
const LABEL = {
  so_number: "SO-000007",
  shipment_number: "SHIP-000007",
  status: "SHIPPED",
  shipped_at: "2026-10-03T03:00:00Z",
  ship_to: { name: "Acme Foods", address: "1 Market Rd", phone: "0812345678" },
  total_quantity: "2.5",
  order_barcode: "SO-000007",
};

beforeEach(() => {
  slip = { data: SLIP, isLoading: false, isError: false };
  label = { data: LABEL, isLoading: false, isError: false };
  printPdf.mockReset();
  bffBinary.mockReset();
});

describe("PrintPreview — characterization (R5.0)", () => {
  it("shows the backend's slip and label data: order, shipment, customer and address", () => {
    render(<PrintPreview orderId={7} />);
    expect(screen.getAllByText(/SO-000007/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/SHIP-000007/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Acme Foods/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/1 Market Rd/).length).toBeGreaterThan(0);
  });

  it("loading and failure states are honest, with a retry", () => {
    slip = { isLoading: true, isError: false };
    const { unmount } = render(<PrintPreview orderId={7} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    unmount();
    slip = { isLoading: false, isError: true, error: new Error("boom") };
    render(<PrintPreview orderId={7} />);
    expect(screen.getByRole("button", { name: /retry|try again/i })).toBeInTheDocument();
  });

  it("renders nothing when not enabled", () => {
    const { container } = render(<PrintPreview orderId={7} enabled={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("prints the paper that was asked for, and nothing by itself", async () => {
    render(<PrintPreview orderId={7} />);
    expect(bffBinary).not.toHaveBeenCalled();
    const papers = [["Print packing slip", "packing-slip"], ["Print shipping label", "shipping-label"]];
    for (const [name, paper] of papers) {
      const blob = new Blob([paper]);
      bffBinary.mockResolvedValueOnce({ blob });
      await userEvent.click(screen.getByRole("button", { name }));
      await waitFor(() => expect(printPdf).toHaveBeenLastCalledWith(blob));
      expect(bffBinary).toHaveBeenLastCalledWith(`/api/bff/sales-orders/7/${paper}/pdf`);
    }
    expect(printPdf).toHaveBeenCalledTimes(2);
  });

  it("a paper that can't be made prints nothing", async () => {
    bffBinary.mockRejectedValueOnce(new Error("boom"));
    render(<PrintPreview orderId={7} />);
    await userEvent.click(screen.getByRole("button", { name: "Print shipping label" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Print shipping label" })).toBeEnabled());
    expect(printPdf).not.toHaveBeenCalled();
  });
});

describe("PrintPreview — structured documents (R5, D-R5-8)", () => {
  it("renders a packing slip and a shipping label as labelled documents, with 3-dp quantities", () => {
    render(<PrintPreview orderId={7} productName={(id) => (id === 5 ? "Jasmine Rice 5kg" : `#${id}`)} />);
    const slipDoc = screen.getByRole("article", { name: "Packing slip" });
    const labelDoc = screen.getByRole("article", { name: "Shipping label" });
    expect(slipDoc).toHaveTextContent("Jasmine Rice 5kg");
    expect(slipDoc).toHaveTextContent("2.500");
    expect(labelDoc).toHaveTextContent("Ship to");
    expect(labelDoc).toHaveTextContent("SHIP-000007");
    expect(labelDoc).toHaveTextContent("2.500");
  });

  it("a field the backend does not return reads as a dash — nothing is invented", () => {
    render(<PrintPreview orderId={7} />);
    const slipDoc = screen.getByRole("article", { name: "Packing slip" });
    // shipment_number is null on the slip
    expect(slipDoc).toHaveTextContent(/Shipment number\s*—/);
    // without a name resolver the line names the product id only
    expect(slipDoc).toHaveTextContent("Product #5");
  });

});

describe("PrintPreview — our company as the sender (UI pack 3c)", () => {
  const OURS = { name: "บริษัท อัคคี จำกัด", address: "1 ถนนนิมมานเหมินท์ เชียงใหม่ 50200", phone: "053000000" };

  it("the slip and the label both name the sender, from the company profile", () => {
    slip = { data: { ...SLIP, sender: OURS }, isLoading: false, isError: false };
    label = { data: { ...LABEL, ship_from: OURS }, isLoading: false, isError: false };
    render(<PrintPreview orderId={7} />);
    const slipDoc = screen.getByRole("article", { name: "Packing slip" });
    expect(slipDoc).toHaveTextContent(/From\s*บริษัท อัคคี จำกัด1 ถนนนิมมานเหมินท์ เชียงใหม่ 50200053000000/);
    const labelDoc = screen.getByRole("article", { name: "Shipping label" });
    const from = labelDoc.querySelector('[data-party="from"]');
    const to = labelDoc.querySelector('[data-party="to"]');
    expect(from).toHaveTextContent("Fromบริษัท อัคคี จำกัด");
    expect(to).toHaveTextContent("Ship toAcme Foods");
    // the sender comes first on the label
    expect(from!.compareDocumentPosition(to!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("an empty company profile says so instead of leaving the sender blank", () => {
    slip = { data: { ...SLIP, sender: { name: null, address: null, phone: null } }, isLoading: false, isError: false };
    label = { data: LABEL, isLoading: false, isError: false }; // an older API without ship_from
    render(<PrintPreview orderId={7} />);
    expect(screen.getAllByText("No company details yet (Settings › Company profile)")).toHaveLength(2);
  });
});
