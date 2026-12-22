import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";

/* One worker per order: what the holder, another worker and an admin see and can do. */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@tanstack/react-query", () => ({ useQueries: () => [] }));
let user = { id: 1, username: "me", role: "WAREHOUSE" };
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user }) }));
vi.mock("./camera-barcode-scanner", () => ({
  CameraBarcodeScanner: ({ onDecode }: { onDecode: (v: string) => void }) => (
    <button type="button" onClick={() => onDecode("885000000009")}>
      fake camera decode
    </button>
  ),
}));

const scanMutate = vi.fn();
const undoMutate = vi.fn();
const completeMutate = vi.fn();
const release = vi.fn();
const takeOver = vi.fn();
const refetch = vi.fn();
let detail: ReturnType<typeof order>;
let poll: ((o: unknown) => number | false) | undefined;

const NOK = { user_id: 2, username: "nok", since: "2026-12-22T03:15:00Z" };
const ME = { user_id: 1, username: "me", since: "2026-12-22T03:15:00Z" };

function order(holder: typeof NOK | null, picked = "1.000") {
  return {
    id: 7, so_number: "SO-000007", customer_id: 1, status: "PICKING", total_amount: "1280", created_at: "2026-09-08T13:02:11",
    items: [
      {
        id: 9, sales_order_id: 7, product_id: 3, quantity: "2.000", unit_price: "640.00", total_price: "1280.00", batch_allocations: [],
        fulfillment_allocations: [
          { id: 8, batch_id: null, stock_balance_id: 4, quantity: "2.000", picked_quantity: picked, packed_quantity: "0.000" },
        ],
      },
    ],
    picked_at: null, picked_by_user_id: null, packed_at: null, packed_by_user_id: null, shipped_at: null, shipped_by_user_id: null,
    shipment_number: null,
    fulfillment_holder: holder,
  };
}

vi.mock("@/lib/query/sales", () => ({
  useSalesOrder: (_id: number, pollMs: typeof poll) => {
    poll = pollMs;
    return { data: detail, isLoading: false, isError: false, refetch };
  },
  useSalesOrders: () => ({ data: { items: [{ id: 7, attention_reason: null }] } }),
  useProductLookup: () => ({
    data: { 3: { id: 3, sku: "WH-SUGAR-25KG", product_name: "Refined Sugar Sack 25kg", barcode: "885000000009", track_batch: false } },
  }),
  resolveBarcode: vi.fn(async () => null),
  useStartPicking: () => ({ mutate: vi.fn(), isPending: false }),
  useScanPick: () => ({ mutate: scanMutate, isPending: false }),
  useScanPack: () => ({ mutate: vi.fn(), isPending: false }),
  useCompletePicking: () => ({ mutate: completeMutate, isPending: false }),
  useCompletePacking: () => ({ mutate: vi.fn(), isPending: false }),
  useUndoPick: () => ({ mutate: undoMutate, isPending: false }),
  useUndoPack: () => ({ mutate: vi.fn(), isPending: false }),
  useReleaseFulfillment: () => ({ mutate: release, isPending: false }),
  useTakeOverFulfillment: () => ({ mutate: takeOver, isPending: false }),
  usePackingSlipData: () => ({ isLoading: true }),
  useShippingLabelData: () => ({ isLoading: true }),
}));

import { FulfillmentConsole } from "./fulfillment-console";

const show = () => render(<FulfillmentConsole orderId={7} mode="pick" />);
const scanInput = () => screen.getByLabelText("Barcode scan input");
const HELD = "FULFILLMENT_HELD_BY_OTHER";

beforeEach(() => {
  [scanMutate, undoMutate, completeMutate, release, takeOver, refetch, toast.success, toast.error].forEach((m) => m.mockReset());
  refetch.mockResolvedValue({ isSuccess: true });
  user = { id: 1, username: "me", role: "WAREHOUSE" };
  detail = order(null);
});

describe("an order someone else is working on", () => {
  it("shows who and since when, and sends nothing", async () => {
    const u = userEvent.setup();
    detail = order(NOK, "2.000"); // fully picked: Complete would be enabled
    show();
    expect(screen.getByText("nok is picking this order")).toBeInTheDocument();
    expect(screen.getByText(/^Since .*10:15/)).toBeInTheDocument(); // Bangkok time
    expect(scanInput()).toBeDisabled();
    expect(screen.queryByText(/hardware scanner ready/)).not.toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "fake camera decode" })); // bypasses the field
    await u.click(screen.getByRole("button", { name: /undo one/i }));
    await u.click(screen.getByRole("button", { name: "Complete picking" }));
    for (const m of [scanMutate, undoMutate, completeMutate]) expect(m).not.toHaveBeenCalled();
    // a worker waits; only an admin can step in
    expect(screen.queryByRole("button", { name: "Take over" })).not.toBeInTheDocument();
  });

  it("looks again every 10 seconds, only while someone else holds it", () => {
    show();
    expect(poll?.(order(NOK))).toBe(10_000);
    expect(poll?.(order(ME))).toBe(false);
    expect(poll?.(order(null))).toBe(false);
    expect(poll?.(undefined)).toBe(false);
  });

  it("an admin takes over after confirming, and the counts are read again", async () => {
    const u = userEvent.setup();
    user = { id: 1, username: "me", role: "ADMIN" };
    detail = order(NOK);
    takeOver.mockImplementation((_id, o) => {
      o.onSuccess();
      o.onSettled();
    });
    show();
    await u.click(screen.getByRole("button", { name: "Take over" }));
    expect(takeOver).not.toHaveBeenCalled();
    expect(await screen.findByText(/nok can't scan this order any more/)).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Take over" })); // in the dialog; the page behind is hidden
    expect(takeOver).toHaveBeenCalledWith(7, expect.any(Object));
    expect(toast.success).toHaveBeenCalledWith("This order is yours now");
    await waitFor(() => expect(refetch).toHaveBeenCalled());
  });

  it("an admin can also free it, and a refusal says why", async () => {
    const u = userEvent.setup();
    user = { id: 1, username: "me", role: "ADMIN" };
    detail = order(NOK);
    release.mockImplementation((_id, o) => {
      o.onError(new ApiError({ status: 409, message: HELD }));
      o.onSettled();
    });
    show();
    await u.click(screen.getByRole("button", { name: "Free it for the next person" }));
    await u.click(await screen.findByRole("button", { name: "Free it for the next person" }));
    expect(toast.error).toHaveBeenCalledWith("Couldn't change who works on this order", {
      description: "Someone else is working on this order. Nothing was changed.",
    });
  });
});

describe("my own order", () => {
  it("says it is mine, keeps scanning possible and lets me release it in one press", async () => {
    const u = userEvent.setup();
    detail = order(ME);
    show();
    expect(screen.getByText("You are working on this order")).toBeInTheDocument();
    expect(scanInput()).toBeEnabled();
    await u.click(screen.getByRole("button", { name: "Release it" }));
    expect(release).toHaveBeenCalledWith(7, expect.any(Object));
  });

  it("a free order shows nothing about a holder", () => {
    show();
    expect(screen.queryByText(/working on this order/)).not.toBeInTheDocument();
    expect(scanInput()).toBeEnabled();
  });
});

describe("the order was taken while this page was open", () => {
  it("what this page counted gives way to the server's counts", async () => {
    const u = userEvent.setup();
    scanMutate.mockImplementation((_a, o) =>
      o.onSuccess({ sales_order_id: 7, allocation_id: 8, quantity: "2.000", picked_quantity: "2.000", packed_quantity: "0.000" }),
    );
    const { rerender } = show();
    await u.type(scanInput(), "885000000009{Enter}");
    expect(screen.getByRole("button", { name: "Complete picking" })).toBeEnabled();
    detail = order(NOK, "1.000"); // an admin took it over and undid one
    rerender(<FulfillmentConsole orderId={7} mode="pick" />);
    detail = order(null, "1.000"); // and released it
    rerender(<FulfillmentConsole orderId={7} mode="pick" />);
    expect(scanInput()).toBeEnabled();
    expect(screen.getByRole("button", { name: "Complete picking" })).toBeDisabled(); // 1.000 / 2.000
  });

  it("a refused scan says so and reads the order again", async () => {
    const u = userEvent.setup();
    scanMutate.mockImplementation((_a, o) => o.onError(new ApiError({ status: 409, message: HELD, requestId: "req-h" })));
    show();
    await u.type(scanInput(), "885000000009{Enter}");
    expect(await screen.findByText(/Someone else is working on this order\. Nothing was changed\./)).toBeInTheDocument();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("so does a refused complete", async () => {
    const u = userEvent.setup();
    detail = order(null, "2.000");
    completeMutate.mockImplementation((_a, o) => o.onError(new ApiError({ status: 409, message: HELD })));
    show();
    await u.click(screen.getByRole("button", { name: "Complete picking" }));
    expect(toast.error).toHaveBeenCalledWith("Complete picking failed", {
      description: "Someone else is working on this order. Nothing was changed.",
    });
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
