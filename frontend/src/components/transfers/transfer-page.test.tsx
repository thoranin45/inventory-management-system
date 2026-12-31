import * as React from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/errors";
import type { HistoryEvent } from "@/lib/api/schemas/document-trail";
import type { TransferDetail } from "@/lib/api/schemas/transfers";
import { resetTrail } from "@/lib/doc-trail";
import { LanguageProvider } from "@/lib/i18n/client";

const push = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: React.ComponentProps<"a">) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { id: 2, username: "somchai", role: "WAREHOUSE" } }) }));

let transfer: TransferDetail | undefined;
let lots: Record<number, unknown> = {};
const run = vi.hoisted(() => ({ dispatch: vi.fn(), cancel: vi.fn() }));
vi.mock("@/lib/query/transfers", () => ({
  useTransfer: () => ({ data: transfer, isError: false, error: undefined, refetch: vi.fn() }),
  useWarehouseNames: () => ({ data: { 1: "Main Warehouse", 2: "Shop" } }),
  useBatchExpiryMap: () => ({ map: lots, isLoading: false }),
  useDispatchTransfer: () => ({ mutateAsync: run.dispatch }),
  useCancelTransfer: () => ({ mutateAsync: run.cancel }),
}));
vi.mock("@/lib/query/sales", () => ({
  useProductLookup: () => ({
    data: {
      5: { id: 5, sku: "WH-CF", product_name: "Arabica 1kg", unit_name: "bag" },
      6: { id: 6, sku: "WH-SG", product_name: "Sugar", unit_name: "kg" },
    },
  }),
}));
let history: HistoryEvent[] = [];
vi.mock("@/lib/query/document-trail", () => ({
  useDocumentTrail: () => ({ data: { links: [], history }, isLoading: false, isError: false }),
  useAddNote: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { TransferPage } from "./transfer-page";

const item = (over: Partial<TransferDetail["items"][number]>): TransferDetail["items"][number] => ({
  id: 1, transfer_id: 9, product_id: 5, batch_id: null, from_location_id: 1, to_location_id: 2, quantity: "10.000",
  dispatched_quantity: null, received_quantity: null, outstanding_quantity: null, source_stock_balance_id: null, transit_stock_balance_id: null, ...over,
});
const TRANSFER: TransferDetail = {
  id: 9, transfer_number: "TR-9", status: "DRAFT", source_warehouse_id: 1, destination_warehouse_id: 2, requested_by_user_id: 2,
  dispatched_by_user_id: null, completed_by_user_id: null, legacy_completed: false, remark: null, dispatched_at: null, completed_at: null,
  items: [item({})],
};
const event = (over: Partial<HistoryEvent>): HistoryEvent => ({
  id: 1, at: "2026-12-18T02:11:00Z", username: "mae", action: "CREATE_TRANSFER", document: null, from_status: null, to_status: null, detail: "", receipt_number: null, goods: [], ...over,
});
const show = (over: Partial<TransferDetail> = {}) => {
  transfer = { ...TRANSFER, ...over };
  return render(<TransferPage id={9} />);
};
const button = (name: string | RegExp) => screen.queryByRole("button", { name });
const receiving = () => screen.queryByRole("link", { name: "Receive goods" });
const more = async (user: ReturnType<typeof userEvent.setup>) => {
  if (!button("More")) return [];
  await user.click(button("More")!);
  return screen.getAllByRole("menuitem").map((m) => m.textContent);
};
const steps = () => within(screen.getByRole("list", { name: "Status of the document" })).getAllByRole("listitem");
const ON_THE_WAY = { dispatched_at: "2026-12-19T03:00:00Z", items: [item({ dispatched_quantity: "10.000", received_quantity: "0.000" })] };

beforeEach(() => {
  vi.clearAllMocks();
  run.dispatch.mockResolvedValue(TRANSFER);
  run.cancel.mockResolvedValue(TRANSFER);
  lots = {};
  history = [];
  resetTrail();
  window.sessionStorage.clear();
});

describe("TransferPage: what can be done, and never 'Complete'", () => {
  it("a draft is dispatched next, or cancelled; there is nothing to receive", async () => {
    show();
    expect(button("Dispatch")).toBeInTheDocument();
    expect(receiving()).toBeNull();
    expect(button(/complete/i)).toBeNull();
    expect(await more(userEvent.setup())).toEqual(["Cancel transfer"]);
  });

  it("on its way it is received next; it can't be dispatched or cancelled any more", async () => {
    show({ status: "IN_TRANSIT", ...ON_THE_WAY });
    expect(receiving()).toHaveAttribute("href", "/transfers/9/receive");
    expect(screen.getByText("The goods are on their way. Receive them when they reach Shop.")).toBeInTheDocument();
    expect(button("Dispatch")).toBeNull();
    expect(await more(userEvent.setup())).toEqual(["Stock movements"]);
  });

  it("partly received: the rest is received, still without 'Complete'", () => {
    show({ status: "PARTIALLY_RECEIVED", items: [item({ dispatched_quantity: "10.000", received_quantity: "4.000" })] });
    expect(receiving()).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Receiving40% received" })).toHaveAttribute("href", "/transfers/9/receive");
    expect(button(/complete/i)).toBeNull();
  });

  it("once complete there is nothing left but to look at its movements", async () => {
    const user = userEvent.setup();
    show({ status: "COMPLETED", items: [item({ dispatched_quantity: "10.000", received_quantity: "10.000" })] });
    expect(receiving()).toBeNull();
    expect(button("Dispatch")).toBeNull();
    expect(await more(user)).toEqual(["Stock movements"]);
    await user.click(screen.getByRole("menuitem"));
    expect(push).toHaveBeenCalledWith("/inventory/ledger?reference_number=TR-9");
  });

  it("one from before transit was tracked has no steps and nothing to do", async () => {
    show({ status: "COMPLETED", legacy_completed: true });
    expect(screen.getByText("Legacy completed")).toBeInTheDocument();
    expect(screen.getByText(/Completed before transit-lifecycle tracking/)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Status of the document" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Received" })).toBeNull(); // what was received is not known
    expect(receiving()).toBeNull();
    expect(await more(userEvent.setup())).toEqual(["Stock movements"]);
  });
});

describe("TransferPage: dispatch and cancel", () => {
  const ask = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(button("Dispatch")!);
    const dialog = screen.getByRole("dialog", { name: "Dispatch TR-9?" });
    return { dialog, all: within(dialog).getByRole("button", { name: "Dispatch all lines" }) };
  };

  it("asks first, says that it is all or nothing, then dispatches", async () => {
    const user = userEvent.setup();
    show();
    const { dialog, all } = await ask(user);
    expect(within(dialog).getByText(/all-or-nothing/i)).toBeInTheDocument();
    expect(run.dispatch).not.toHaveBeenCalled();
    await user.click(all);
    expect(run.dispatch).toHaveBeenCalledExactlyOnceWith(9);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("TR-9 dispatched"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a transfer that was dispatched already: the question stays open and says so, with the request number", async () => {
    const user = userEvent.setup();
    run.dispatch.mockRejectedValue(new ApiError({ status: 409, message: "Transfer state conflict: IN_TRANSIT", requestId: "req-dd" }));
    show();
    const { dialog, all } = await ask(user);
    await user.click(all);
    expect(await within(dialog).findByText(/already been dispatched/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/req-dd/)).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith("Could not dispatch this transfer", { description: "This transfer has already been dispatched." });
  });

  it("an expired lot: it says to pick another", async () => {
    const user = userEvent.setup();
    run.dispatch.mockRejectedValue(new ApiError({ status: 409, message: "Cannot dispatch expired batch: 7", requestId: "req-x" }));
    show();
    const { dialog, all } = await ask(user);
    await user.click(all);
    expect(await within(dialog).findByText(/expired batch.*in-date batch/i)).toBeInTheDocument();
  });

  it("cancels a draft after asking", async () => {
    const user = userEvent.setup();
    show();
    await more(user);
    await user.click(screen.getByRole("menuitem", { name: "Cancel transfer" }));
    const dialog = await screen.findByRole("dialog", { name: "Cancel TR-9?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel transfer" }));
    expect(run.cancel).toHaveBeenCalledExactlyOnceWith(9);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("TR-9 cancelled"));
  });
});

describe("TransferPage: where it stands", () => {
  it("done, now and ahead, in words and not by colour alone", () => {
    history = [
      event({ id: 3, username: "nok", action: "RECEIVE_TRANSFER", from_status: "IN_TRANSIT", to_status: "PARTIALLY_RECEIVED" }),
      event({ id: 2, username: "nok", action: "DISPATCH_TRANSFER", from_status: "DRAFT", to_status: "IN_TRANSIT" }),
      event({}),
    ];
    show({ status: "PARTIALLY_RECEIVED", items: [item({ dispatched_quantity: "10.000", received_quantity: "4.000" })] });
    expect(steps().map((s) => s.textContent)).toEqual([
      expect.stringMatching(/^Draft Done mae · /),
      expect.stringMatching(/^In transit Done nok · /),
      expect.stringMatching(/^Partially received nok · /),
      "Completed",
    ]);
    expect(steps()[2]).toHaveAttribute("aria-current", "step");
  });

  it("a cancelled one says who cancelled it instead of the steps", () => {
    history = [event({ id: 2, username: "nok", action: "CANCEL_TRANSFER", from_status: "DRAFT", to_status: "CANCELLED" }), event({})];
    show({ status: "CANCELLED" });
    expect(screen.queryByRole("list", { name: "Status of the document" })).toBeNull();
    const status = screen.getByRole("region", { name: "Status of the document" });
    expect(within(status).getByText("Cancelled")).toBeInTheDocument();
    expect(within(status).getByText(/^nok · /)).toBeInTheDocument();
    expect(within(status).getByText(/never dispatched/)).toBeInTheDocument();
  });
});

describe("TransferPage: the goods", () => {
  const row = (name: RegExp) => screen.getByRole("row", { name });

  it("from where to where, and each line with its lot and unit; no prices", () => {
    lots = { 7: { lot_no: "LOT-7", expiry_date: "2027-01-20", days_to_expiry: 31, is_expired: false } };
    show({ remark: "for the fair", items: [item({ batch_id: 7 }), item({ id: 2, product_id: 6, quantity: "1.125" })] });
    expect(screen.getByText("Main Warehouse → Shop")).toBeInTheDocument();
    expect(row(/Arabica 1kg/)).toHaveTextContent(/WH-CF.*LOT-7.*31d left.*10 bag/);
    expect(row(/Sugar/)).toHaveTextContent(/WH-SG.*1\.125 kg/);
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Goods", "To move"]);
    expect(within(screen.getByRole("region", { name: "Remark" })).getByText("for the fair")).toBeInTheDocument();
  });

  it("says what has come and what is still on its way", () => {
    show({
      status: "PARTIALLY_RECEIVED",
      items: [
        item({ dispatched_quantity: "10.000", received_quantity: "4.000" }),
        item({ id: 2, product_id: 6, quantity: "2.000", dispatched_quantity: "2.000", received_quantity: "2.000" }),
      ],
    });
    expect(row(/Arabica 1kg/)).toHaveTextContent(/10 bag4 bagin transit 6 bag$/);
    expect(row(/Sugar/)).toHaveTextContent(/2 kg2 kg$/);
    expect(screen.getByRole("article")).toHaveTextContent(/Received6 \/ 12/);
  });

  it("warns about a lot that expired on the way, only while it is still to be received", () => {
    lots = { 7: { lot_no: "LOT-7", expiry_date: "2026-12-01", days_to_expiry: -5, is_expired: true } };
    const line = [item({ batch_id: 7, dispatched_quantity: "10.000", received_quantity: "0.000" })];
    const { unmount } = show({ status: "IN_TRANSIT", items: line });
    expect(screen.getByText(/expired in transit/)).toBeInTheDocument();
    unmount();
    show({ status: "COMPLETED", items: [{ ...line[0], received_quantity: "10.000" }] });
    expect(screen.queryByText(/expired in transit/)).toBeNull();
  });

  it("is in Thai", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    try {
      transfer = { ...TRANSFER, status: "IN_TRANSIT", ...ON_THE_WAY };
      render(
        <LanguageProvider initialLocale="th">
          <TransferPage id={9} />
        </LanguageProvider>,
      );
      expect(screen.getByText("ใบโอนย้าย")).toBeInTheDocument();
      expect(screen.getByText("ของอยู่ระหว่างทาง พอถึง Shop แล้วกดรับของ")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "รับของเข้าคลัง" })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
